import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { ChevronLeft, FileText, Folder as FolderIcon, FolderPlus, FolderOpen, MessageCircle, RefreshCw, Search, StickyNote, Trash2, Unlink } from 'lucide-preact'
import { isMac, setVaultDirty, vault, type VaultDoc } from '../bridge'
import { useNoteRecovery } from '../portable/useNoteRecovery'
import { discardDraft, type Recovery } from '../portable/storage'
import { VaultTools } from '../portable/VaultTools'
import { Dialog } from '../ui/Dialog'
import { IconButton } from '../ui/common'
import { device } from '../portable/device'
import { ariaShortcut, eventBinding, type Shortcuts } from '../shortcuts'
import { messageFor, useList, useTask } from '../ui/hooks'
import Markdown from './Markdown'
import './vault.css'

type Modal = 'disconnect' | 'move' | 'copy' | 'delete' | 'discard' | 'leave'
type Props = { recovery?: Recovery; active: boolean; shortcuts?: Shortcuts; onAsk: (text: string) => Promise<void> }
const saveBinding = isMac || (device === 'web' && /Mac/.test(navigator.platform)) ? 'Meta+KeyS' : 'Control+KeyS'

export default function Vault({ active, onAsk, recovery, shortcuts }: Props) {
  const { items: folders, error: loadError, refresh } = useList(vault.folders, 'vaultchange', active)
  const [id, setID] = useState(recovery?.doc.folder ?? '')
  const [query, setQuery] = useState('')
  const [files, setFiles] = useState<string[]>([])
  const [doc, setDoc] = useState<VaultDoc | undefined>(recovery?.doc)
  const [body, setBody] = useState(recovery?.body ?? recovery?.doc.body ?? '')
  const [editing, setEditing] = useState(!!recovery)
  const [layer, setLayer] = useState<'folders' | 'files' | 'reader'>(recovery ? 'reader' : 'folders')
  const [modal, setModal] = useState<Modal>()
  const [destination, setDestination] = useState('')
  const [name, setName] = useState('')
  const { busy, error, setError, run } = useTask()
  const editor = useRef<HTMLTextAreaElement>(null)
  const dirty = !!doc && doc.body !== body
  const canSaveByKey = ![shortcuts?.selection, shortcuts?.capture, shortcuts?.toggle].includes(saveBinding)
  const locked = dirty || busy
  const folder = folders.find(f => f.id === id)
  const canDisconnect = !locked && (isMac || (!query && !files.length))
  const changedDoc = dirty ? doc : undefined
  const previousDraft = useRef<VaultDoc>()
  useLayoutEffect(() => {
    // Never let a rejected first snapshot for a new note expose the contents
    // of a previously edited document in the Windows emergency export.
    if (device === 'windows' && previousDraft.current && changedDoc) setVaultDirty(false)
    setVaultDirty(!!changedDoc)
    previousDraft.current = changedDoc
  }, [changedDoc])
  // The host must see the dirty transition before the first draft arrives.
  const status = useNoteRecovery(doc, body, busy, !!recovery, active)
  useLayoutEffect(() => {
    if (active && editing && !matchMedia('(pointer: coarse)').matches) editor.current?.focus()
  }, [active, editing, doc])
  function show(next?: VaultDoc) {
    setDoc(next); setBody(next?.body ?? ''); setEditing(false); setError('')
    setLayer(next ? 'reader' : 'files')
  }
  function select(next: string) {
    // Re-entering the same folder does not change the search dependencies.
    // Keep its visible results until the explicit refresh returns.
    if (id === next && !query) refresh()
    else setFiles([])
    setID(next); setQuery(''); show()
    if (!next) setLayer('folders')
  }
  useEffect(() => {
    if (dirty) return
    setID(current => folders.some(f => f.id === current) ? current : folders[0]?.id ?? '')
  }, [folders, dirty])
  useEffect(() => {
    if (!active || !id) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const list = await vault.search(id, query.trim(), controller.signal)
        if (!controller.signal.aborted) setFiles(list)
      } catch (e) { if (!controller.signal.aborted) setError(messageFor(e)) }
    }, query ? 180 : 0)
    return () => { clearTimeout(timer); controller.abort() }
  }, [active, id, query, folders])

  function connect() {
    void run(vault.connect, next => {
      if (next) { select(next.id); refresh() }
    })
  }
  function chooseFile(mode: 'move' | 'copy') {
    if (!doc) return
    setError('')
    setDestination(id)
    setName(mode === 'copy' ? doc.file.slice(0, -3) + ' 副本.md' : doc.file)
    setModal(mode)
  }
  function save(keepEditing = false) {
    if (!doc || !dirty || busy) return
    void run(() => vault.update({ ...doc, body }), next => {
      if (keepEditing) setDoc(next)
      else show(next)
      refresh()
    })
  }
  function confirm() {
    void run(async signal => {
      if (modal === 'disconnect') {
        if (!isMac && (await vault.search(id, '', signal)).length) throw new Error('请先移走箱内的所有文件。')
        await vault.disconnect(id)
        select('')
      } else if (doc) {
        if (modal === 'move' || modal === 'copy') {
          const next = modal === 'copy' ? await vault.create(destination, filename, body, doc)
            : await vault.move(doc, destination, filename)
          select(destination); show(next)
        } else if (modal === 'delete') {
          await vault.delete(doc); show()
        } else if (modal === 'leave') {
          await vault.update({ ...doc, body })
          show()
        } else if (modal === 'discard') {
          if (!isMac) await discardDraft(doc)
          // A confirmed discard must also release the editor if the file is gone.
          try { show(await vault.read(doc.folder, doc.file)) }
          catch (e) { show(); setError(messageFor(e)) }
        }
      }
      refresh()
      setModal(undefined)
    })
  }
  const titles = { disconnect: isMac ? '解除关联' : '删除空箱子', move: '移动或重命名', copy: '另存副本', delete: '永久删除文件', discard: '放弃修改', leave: '保存并返回' }
  const choosingFile = modal === 'move' || modal === 'copy'
  const filename = /\.md$/i.test(name.trim()) ? name.trim() : name.trim() + '.md'
  const notice = (error || loadError) && <p role="alert" class="toe-danger">{error || loadError}</p>

  return <section class="vault" hidden={!active} aria-label="箱子" data-layer={layer}>
    <aside>
      <header><h2>{isMac ? '文件夹' : '我的箱子'}</h2>
        <IconButton label={isMac ? '关联文件夹' : '新建箱子'} disabled={locked} onClick={connect} icon={FolderPlus} size={17} />
      </header>
      {!modal && notice && <div class="vault-narrow">{notice}</div>}
      <div class="vault-list">{folders.map(f => <button key={f.id} aria-current={id === f.id} disabled={locked} onClick={() => select(f.id)}>
        {f.id === id ? <FolderOpen size={16} /> : <FolderIcon size={16} />}<span>{f.name}</span>
      </button>)}</div>
      {!isMac && !folders.length && <div class="vault-narrow vault-start">
        <p>在此设备上保存 Markdown 笔记。换设备前请先导出。</p>
        <button class="toe-primary" disabled={locked} onClick={connect}><FolderPlus size={16} />新建箱子</button>
      </div>}
      {folder && <button class="toe-text-button" disabled={!canDisconnect} onClick={() => setModal('disconnect')}>
        {isMac ? <Unlink size={14} /> : <Trash2 size={14} />}{titles.disconnect}</button>}
    </aside>
    <div class="vault-index">
      <div class="vault-narrow vault-trail">
        <button class="toe-text-button" data-mobile-back="" disabled={locked} onClick={() => { setQuery(''); setLayer('folders') }}>
          <ChevronLeft size={16} />全部箱子
        </button><strong>{folder?.name}</strong>
      </div>
      {!modal && notice && <div class="vault-narrow">{notice}</div>}
      <header><label><Search size={15} />
        <input type="search" value={query} aria-label="全文搜索" placeholder="搜索标题和正文" disabled={!id} onInput={e => setQuery(e.currentTarget.value)} />
      </label><IconButton label="刷新文件列表" onClick={refresh} icon={RefreshCw} size={15} /></header>
      {id && <VaultTools folder={id} locked={locked} refresh={refresh}
        open={next => { setQuery(''); show(next); setEditing(true) }} />}
      <div class="vault-list">{files.map(file =>
        <button key={file} title={file} aria-current={file === doc?.file} disabled={locked}
          onClick={() => run(async () => show(await vault.read(id, file)))}>
          <FileText size={15} /><span>{file.slice(0, -3)}</span>
        </button>)}
        {id && !files.length && <p>{query ? '没有匹配的条目' : '暂无 Markdown 文件'}</p>}
      </div>
      <small>{files.length} 个文件</small>
    </div>
    <article class="vault-reader" onKeyDown={event => {
      if (!active || !doc || !canSaveByKey || event.defaultPrevented || eventBinding(event) !== saveBinding) return
      event.preventDefault()
      if (!event.repeat && !modal) save(editing)
    }}>
      {!modal && notice}
      {doc ? <>
        <div class="vault-narrow vault-trail">
          <button class="toe-text-button" data-mobile-back={dirty ? 'draft' : ''} disabled={busy}
            onClick={() => dirty ? setModal('leave') : show()}>
            <ChevronLeft size={16} />文件列表
          </button><strong>{dirty ? '尚未保存' : folder?.name}</strong>
        </div>
        <header>
          <strong title={doc.file}>{doc.file}</strong>
          <button class="toe-text-button" disabled={busy} onClick={() => setEditing(!editing)}>{editing ? '预览' : '编辑'}</button>
          <button class="toe-text-button" disabled={locked} onClick={() => chooseFile('move')}>移动或重命名</button>
          <IconButton label="删除文件" disabled={locked} onClick={() => setModal('delete')} icon={Trash2} size={15} />
        </header>
        {status && <small class="note-draft" role="status">{status}</small>}
        {editing ? <textarea class="vault-editor" ref={editor} aria-label="Markdown 正文" spellcheck={false}
          readOnly={busy} value={body} onInput={e => setBody(e.currentTarget.value)} /> : <Markdown text={body} />}
        <footer>
          <VaultTools folder={id} locked={busy} refresh={refresh} doc={doc} body={body} />
          {dirty ? <>
            <button class="toe-text-button" disabled={busy} onClick={() => setModal('discard')}>放弃修改</button>
            <button class="toe-text-button" disabled={busy} onClick={() => chooseFile('copy')}>另存副本</button>
            <button class="toe-primary" disabled={busy} title={canSaveByKey ? (saveBinding === 'Meta+KeyS' ? '⌘ S' : 'Ctrl + S') : undefined}
              aria-keyshortcuts={canSaveByKey ? ariaShortcut(saveBinding) : undefined}
              onClick={() => save()}>保存修改</button>
          </> : <>
            <button class="toe-text-button" disabled={busy} onClick={() => {
              setEditing(true); setBody(body + '\n\n## 个人备注\n\n')
              requestAnimationFrame(() => {
                const node = editor.current
                if (node) { node.focus(); node.setSelectionRange(node.value.length, node.value.length); node.scrollTop = node.scrollHeight }
              })
            }}><StickyNote size={15} />添加备注</button>
            <button class="toe-text-button" disabled={busy || !body.trim()} onClick={() => run(() => onAsk(body))}>
              <MessageCircle size={15} />本机问答
            </button>
          </>}
        </footer>
      </> : <div class="vault-empty"><FolderOpen size={38} strokeWidth={1.35} />
        {id ? <><h2>选择一份 Markdown 文件</h2>
          <p>{isMac ? '在工作台或浮窗点“存到箱子”，即可在这里查看。' : '可新建笔记、导入 Markdown，或从工作台保存处理结果。'}</p></>
          : <><h2>{isMac ? '关联本机文件夹' : '创建第一个箱子'}</h2>
            <p>{isMac ? '每次收藏都会保存为独立的 Markdown 文件，随时可以在 Finder 中打开。' : '在此设备上保存 Markdown 笔记。换设备前请先导出。'}</p>
            <button class="toe-primary" disabled={busy} onClick={connect}><FolderPlus size={16} />{isMac ? '选择或新建文件夹' : '新建箱子'}</button></>}
      </div>}
    </article>
    {modal && <Dialog title={titles[modal]} close={() => setModal(undefined)} busy={busy} confirm={confirm}
      destructive={modal === 'delete' || (!isMac && modal === 'disconnect')} submit={modal === 'move' ? '确认' : titles[modal]}
      disabled={choosingFile && (!name.trim() || !destination || destination === doc?.folder && filename === doc.file)}>
      {choosingFile && <>
        <label>目标箱子<select disabled={busy} value={destination} onChange={e => setDestination(e.currentTarget.value)}>
          {folders.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select></label>
        <label>文件名<input disabled={busy} value={name} onInput={e => setName(e.currentTarget.value)} /></label>
        {modal === 'copy' && <p>将当前草稿原样存为新的 Markdown 文件，不会覆盖已有文件。</p>}
      </>}
      {modal === 'disconnect' && <p>{isMac ? `解除与“${folder?.name}”的关联？文件夹内的文件会保留。` : `从此设备删除空箱子“${folder?.name}”？`}</p>}
      {modal === 'delete' && <p>将从{isMac ? '磁盘' : '此设备'}直接删除“{doc?.file}”。此操作无法撤销。</p>}
      {modal === 'discard' && <p>放弃未保存的修改并重新读取文件？如果文件已移动或无法读取，将返回列表。</p>}
      {modal === 'leave' && <p>“{doc?.file}”有未保存的修改。保存后返回文件列表，或取消并继续编辑。</p>}
      {notice}
    </Dialog>}
  </section>
}
