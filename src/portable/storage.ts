import { productName } from '../../package.json'
import type { Clip, DocumentRef, Folder, Memory, VaultDoc } from '../bridge'
import { builtins, type MicroAction } from '../actions/types'
import { noteLimit } from './files'
import { device } from './device'

const encoder = new TextEncoder()
const unavailable = () => new Error(device === 'android'
  ? '无法打开手机上的本地数据。请检查可用空间，重启应用或更新 Android System WebView 后重试。请勿随意清除应用数据。'
  : device === 'windows' ? '无法打开本机数据。请检查可用空间，并关闭其他窗口后重试。'
    : '无法打开本地数据。请允许此站点使用存储空间，并关闭其他旧版窗口后重试。')
let connection: Promise<IDBDatabase> | undefined
function openDB() {
  if (!globalThis.isSecureContext || !crypto.randomUUID) throw new Error(`请通过 HTTPS 或本机 localhost 打开 ${productName}。`)
  if (connection) return connection
  connection = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('snug-workspace', 1)
    request.onupgradeneeded = () => {
      const db = request.result
      db.createObjectStore('prefs')
      db.createObjectStore('folders', { keyPath: 'id' }).add({ id: 'default', name: '我的收藏' })
      db.createObjectStore('notes', { keyPath: ['folder', 'file'] }).createIndex('byFolder', 'folder')
    }
    let blocked = false
    request.onsuccess = () => {
      const db = request.result
      if (blocked) return db.close()
      db.onversionchange = () => { db.close(); connection = undefined }
      db.onclose = () => { connection = undefined }
      resolve(db)
    }
    request.onblocked = request.onerror = () => { blocked = true; reject(unavailable()) }
  }).catch(() => { connection = undefined; throw unavailable() })
  return connection
}

function result<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

// Keep reads, revision checks and writes inside the same transaction. Never
// await network calls or a user prompt while an IndexedDB transaction is open.
async function transact<T>(stores: string[], write: boolean, work: (tx: IDBTransaction) => Promise<T>) {
  const db = await openDB()
  const tx = db.transaction(stores, write ? 'readwrite' : 'readonly')
  const completed = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error ?? unavailable())
  })
  try {
    const value = await work(tx)
    await completed
    return value
  } catch (error) {
    try { tx.abort() } catch { /* already closed */ }
    await completed.catch(() => {})
    if (error instanceof DOMException) {
      if (error.name === 'QuotaExceededError') throw new Error('本机存储空间不足，请先导出笔记，释放空间后重试。')
      if (error.name !== 'AbortError') throw new Error('无法读写本地数据，请检查站点存储权限。')
    }
    throw error
  }
}

export function readPref<T>(key: string, initial: T) {
  return transact(['prefs'], false, async tx => (await result(tx.objectStore('prefs').get(key)) as T | undefined) ?? initial)
}

export function editPref<T>(key: string, initial: T, edit: (value: T) => T) {
  return transact(['prefs'], true, async tx => {
    const prefs = tx.objectStore('prefs')
    const next = edit((await result(prefs.get(key)) as T | undefined) ?? initial)
    await result(prefs.put(next, key))
    return next
  })
}

export const getActions = () => readPref('actions', builtins)
export async function saveActions(actions: MicroAction[]) {
  if (actions.length > 100 || new Set(actions.map(a => a.id)).size !== actions.length ||
    builtins.some(seed => !actions.some(a => seed.id === a.id && seed.outputMode === a.outputMode))) {
    throw new Error('请保留内置动作和原有输出方式，动作总数不超过 100。')
  }
  if (actions.some(a => !a.name.trim() || a.name.length > 24 || !a.triggers.includes('workbench') ||
    a.prompt.length > 4000 || (a.outputMode !== 'chat' && !a.prompt.trim()))) throw new Error('请检查动作名称、入口和指令。')
  return editPref('actions', builtins, () => actions)
}

let temporary: Memory[] = []
export async function getMemories() {
  const persistent = await readPref<Memory[]>('memories', [])
  return [...temporary, ...persistent]
}
export async function changeMemory(before?: Memory, after?: Memory) {
  let session: Memory[] = []
  await editPref<Memory[]>('memories', [], stored => {
    const items = [...temporary, ...stored]
    if (before) {
      const index = items.findIndex(item => item.id === before.id && item.text === before.text &&
        item.scope === before.scope && item.enabled === before.enabled && item.kind === before.kind)
      if (index < 0 || (after && after.id !== before.id)) throw new Error('这条记忆已修改，请刷新后再试。')
      items.splice(index, 1)
    }
    if (after) {
      const text = after.text.trim()
      if (!text || text.length > 200 || items.length >= 300) throw new Error('每条记忆限 1 至 200 字符，最多保存 300 条。')
      if (items.some(m => m.id === after.id || m.scope === after.scope && m.kind === after.kind && m.text === text)) {
        throw new Error('这条记忆已存在。')
      }
      items.unshift({ ...after, text })
    }
    session = items.filter(m => m.kind === 'shortTerm')
    return items.filter(m => m.kind !== 'shortTerm')
  })
  temporary = session
}

function folderList(tx: IDBTransaction): Promise<Folder[]> {
  return result(tx.objectStore('folders').getAll())
}
export const folders = () => transact(['folders'], false, folderList)

export function createFolder(label: string) {
  const name = label.trim().normalize()
  if (!name || name.length > 48 || /[\x00-\x1f]/.test(name)) throw new Error('请输入 1 至 48 个字符的箱子名称。')
  return transact(['folders'], true, async tx => {
    if ((await folderList(tx)).some(f => f.name.toLowerCase() === name.toLowerCase())) throw new Error('已有同名箱子。')
    const folder = { id: crypto.randomUUID(), name }
    await result(tx.objectStore('folders').add(folder))
    return folder
  })
}
async function requireFolder(tx: IDBTransaction, id: string) {
  if (!await result(tx.objectStore('folders').get(id))) throw new Error('箱子已移除，请重新选择。')
}

const vaultStores = ['folders', 'notes']
export function removeFolder(id: string) {
  return transact(vaultStores, true, async tx => {
    await requireFolder(tx, id)
    if (await result(tx.objectStore('notes').index('byFolder').count(id))) throw new Error('请先移走箱内的所有文件。')
    await result(tx.objectStore('folders').delete(id))
  })
}

function fileName(name: string) {
  const stem = name.trim().normalize().replace(/\.md$/i, '').trim()
  if (!stem || /^[.]|[.]$|[<>:"/\\|?*\x00-\x1f]/.test(stem) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(stem) || encoder.encode(stem).length > 252) {
    throw new Error('文件名无效，请缩短名称并移除特殊字符。')
  }
  return stem + '.md'
}

function checkBody(body: string) {
  if (encoder.encode(body).length > noteLimit || body.includes('\0')) throw new Error('笔记需为 2 MB 以内的 UTF-8 纯文本。')
}

export function search(folder: string, query: string, signal: AbortSignal) {
  return transact(vaultStores, false, async tx => {
    await requireFolder(tx, folder)
    signal.throwIfAborted()
    const index = tx.objectStore('notes').index('byFolder')
    const match = query.toLowerCase()
    const list = await new Promise<string[]>((resolve, reject) => {
      // Empty searches read keys only. For full text keep at most one body in memory.
      const cursor = match ? index.openCursor(folder) : index.openKeyCursor(folder)
      const files: string[] = []
      cursor.onsuccess = () => {
        if (signal.aborted) return reject(signal.reason)
        const item = cursor.result
        if (!item) return resolve(files)
        const file = (item.primaryKey as string[])[1]
        if (!match || file.toLowerCase().includes(match) ||
          (item as IDBCursorWithValue).value.body.toLowerCase().includes(match)) files.push(file)
        item.continue()
      }
      cursor.onerror = () => reject(cursor.error)
    })
    return list.sort(new Intl.Collator('zh-CN', { numeric: true }).compare)
  })
}

async function current(tx: IDBTransaction, folder: string, file: string, version?: string): Promise<VaultDoc> {
  const doc = await result(tx.objectStore('notes').get([folder, file])) as VaultDoc | undefined
  if (!doc) throw new Error('文件已移动或删除，请刷新列表。')
  if (version !== undefined && version !== doc.version) throw new Error('文件已在其他窗口修改。请另存副本，或放弃修改后重新读取。')
  return doc
}

export const read = (folder: string, file: string) => transact(['notes'], false, tx => current(tx, folder, file))

async function insert(tx: IDBTransaction, folder: string, name: string, body: string, numberDuplicates = false) {
  await requireFolder(tx, folder)
  checkBody(body)
  const notes = tx.objectStore('notes')
  const keys = await result(notes.index('byFolder').getAllKeys(folder))
  const existing = new Set(keys.map(key => (key as string[])[1].toLowerCase()))
  let file = fileName(name)
  const stem = file.slice(0, -3)
  for (let n = 2; existing.has(file.toLowerCase()); n++) {
    if (!numberDuplicates) throw new Error('已有同名文件，请换一个名称。')
    file = fileName(stem + ' (' + n + ').md')
  }
  const doc: VaultDoc = { folder, file, body, version: crypto.randomUUID() }
  await result(notes.add(doc))
  return doc
}
// Android has a single activity. Keep a separate recovery copy of its one
// editable note. Never store workbench source, conversations or short memory.
const draftKey = 'android-note-draft'
export type Recovery = { doc: VaultDoc; body: string }
export async function recoverDraft(): Promise<Recovery | undefined> {
  if (device !== 'android') return
  return transact(['prefs', 'notes'], true, async tx => {
    const prefs = tx.objectStore('prefs')
    const backup = await result(prefs.get(draftKey)) as VaultDoc | undefined
    if (!backup) return
    const saved = await result(tx.objectStore('notes').get([backup.folder, backup.file])) as VaultDoc | undefined
    if (!saved || saved.body === backup.body) {
      await result(prefs.delete(draftKey))
      return
    }
    // Preserve the old version on conflict. Existing compare-and-save then
    // offers Save As instead of overwriting a newer document.
    return { doc: { ...saved, version: backup.version }, body: backup.body }
  })
}
export async function writeDraft(doc: VaultDoc, body: string) {
  if (device !== 'android') return
  checkBody(body)
  await transact(['prefs', 'notes'], true, async tx => {
    await current(tx, doc.folder, doc.file, doc.version)
    await result(tx.objectStore('prefs').put({ ...doc, body }, draftKey))
  })
}
async function discard(tx: IDBTransaction, doc: DocumentRef) {
  const prefs = tx.objectStore('prefs')
  const saved = await result(prefs.get(draftKey)) as VaultDoc | undefined
  if (saved?.folder === doc.folder && saved.file === doc.file && saved.version === doc.version) {
    await result(prefs.delete(draftKey))
  }
}
export async function discardDraft(doc: DocumentRef) {
  if (device === 'android') await transact(['prefs'], true, tx => discard(tx, doc))
}
export function create(folder: string, name: string, body: string, copiedFrom?: VaultDoc) {
  return transact(copiedFrom && device === 'android' ? [...vaultStores, 'prefs'] : vaultStores, true, async tx => {
    const doc = await insert(tx, folder, name, body)
    if (copiedFrom && device === 'android') await discard(tx, copiedFrom)
    return doc
  })
}
export function update(doc: VaultDoc) {
  return transact(device === 'android' ? [...vaultStores, 'prefs'] : vaultStores, true, async tx => {
    await current(tx, doc.folder, doc.file, doc.version)
    checkBody(doc.body)
    const next = { ...doc, version: crypto.randomUUID() }
    await result(tx.objectStore('notes').put(next))
    if (device === 'android') await discard(tx, doc)
    return next
  })
}
export function move(ref: DocumentRef, destination: string, name: string) {
  return transact(vaultStores, true, async tx => {
    const doc = await current(tx, ref.folder, ref.file, ref.version)
    await result(tx.objectStore('notes').delete([ref.folder, ref.file]))
    return insert(tx, destination, name, doc.body)
  })
}
export function deleteNote(ref: DocumentRef) {
  return transact(['notes'], true, async tx => {
    await current(tx, ref.folder, ref.file, ref.version)
    await result(tx.objectStore('notes').delete([ref.folder, ref.file]))
  })
}

export async function collect(folder: string, clip: Clip, title: string, tags: string[]) {
  if (!title.trim() || encoder.encode(title).length > 200 || !(clip.source || clip.result)) throw new Error('请填写标题和正文。')
  const fields = { title, created: new Date().toISOString(), action: clip.action, tags }
  let body = '---\n' + Object.entries(fields).map(([k, v]) => k + ': ' + JSON.stringify(v)).join('\n') + '\n---'
  if (clip.source) body += '\n\n## 原文\n\n' + clip.source
  if (clip.result) body += '\n\n## 结果\n\n' + clip.result
  const clean = title.replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').trim().replace(/^[. ]+|[. ]+$/g, '') || '收藏'
  const name = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(clean) ? '_' + clean : clean
  await transact(vaultStores, true, tx => insert(tx, folder, name + '.md', body + '\n', true))
  window.dispatchEvent(new Event('vaultchange'))
  return true
}
