import { useEffect, useRef, useState } from 'preact/hooks'
import { FileText, Folder as FolderIcon, FolderPlus, FolderOpen, MessageCircle, RefreshCw, Search, StickyNote, Trash2, Unlink } from 'lucide-preact'
import { vault, type VaultDoc } from '../bridge'
import { Dialog } from '../ui/Dialog'
import { IconButton } from '../ui/common'
import { messageFor, useList, useTask } from '../ui/hooks'
import Markdown from './Markdown'
import './vault.css'

type Modal = 'disconnect' | 'move' | 'copy' | 'delete' | 'discard'
type Props = { active: boolean; onAsk: (text: string) => Promise<void> }

export default function Vault({ active, onAsk }: Props) {
  const { items: folders, error: loadError, refresh } = useList(vault.folders, 'vaultchange', active)
  const [id, setID] = useState('')
  const [query, setQuery] = useState('')
  const [files, setFiles] = useState<string[]>([])
  const [doc, setDoc] = useState<VaultDoc>()
  const [body, setBody] = useState('')
  const [editing, setEditing] = useState(false)
  const [modal, setModal] = useState<Modal>()
  const [destination, setDestination] = useState('')
  const [name, setName] = useState('')
  const { busy, error, setError, run } = useTask()
  const editor = useRef<HTMLTextAreaElement>(null)
  const dirty = !!doc && doc.body !== body
  const locked = dirty || busy
  const folder = folders.find(f => f.id === id)
  function show(next?: VaultDoc) {
    setDoc(next); setBody(next?.body ?? ''); setEditing(false); setError('')
  }
  function select(next: string) {
    setID(next); setFiles([]); setQuery(''); show()
  }
  useEffect(() => {
    setID(current => folders.some(f => f.id === current) ? current : folders[0]?.id ?? '')
  }, [folders])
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
  function confirm() {
    void run(async () => {
      if (modal === 'disconnect') {
        await vault.disconnect(id)
        select('')
      } else if (doc) {
        if (modal === 'move' || modal === 'copy') {
          const next = modal === 'copy' ? await vault.create(destination, filename, body)
            : await vault.move(doc, destination, filename)
          select(destination); show(next)
        } else if (modal === 'delete') {
          await vault.delete(doc); show()
        } else if (modal === 'discard') {
          // A confirmed discard must also release the editor if the file is gone.
          try { show(await vault.read(doc.folder, doc.file)) }
          catch (e) { show(); setError(messageFor(e)) }
        }
      }
      refresh()
      setModal(undefined)
    })
  }
  const titles = { disconnect: '解除关联', move: '移动或重命名', copy: '另存副本', delete: '永久删除文件', discard: '放弃修改' }
  const choosingFile = modal === 'move' || modal === 'copy'
  const filename = /\.md$/i.test(name.trim()) ? name.trim() : name.trim() + '.md'
  const notice = (error || loadError) && <p role="alert" class="toe-danger">{error || loadError}</p>

  return <section class="vault" hidden={!active} aria-label="箱子">
    <aside>
      <header><h2>文件夹</h2>
        <IconButton label="关联文件夹" disabled={locked} onClick={connect} icon={FolderPlus} size={17} />
      </header>
      <div class="vault-list">{folders.map(f => <button key={f.id} aria-current={id === f.id} disabled={locked} onClick={() => select(f.id)}>
        {f.id === id ? <FolderOpen size={16} /> : <FolderIcon size={16} />}<span>{f.name}</span>
      </button>)}</div>
      {folder && <button class="toe-text-button" disabled={locked} onClick={() => setModal('disconnect')}><Unlink size={14} />解除关联</button>}
    </aside>
    <div class="vault-index">
      <header><label><Search size={15} />
        <input type="search" value={query} aria-label="全文搜索" placeholder="搜索标题和正文" disabled={!id} onInput={e => setQuery(e.currentTarget.value)} />
      </label><IconButton label="刷新文件列表" onClick={refresh} icon={RefreshCw} size={15} /></header>
      <div class="vault-list">{files.map(file =>
        <button key={file} title={file} aria-current={file === doc?.file} disabled={locked}
          onClick={() => run(async () => show(await vault.read(id, file)))}>
          <FileText size={15} /><span>{file.slice(0, -3)}</span>
        </button>)}
        {id && !files.length && <p>{query ? '没有匹配的条目' : '暂无 Markdown 文件'}</p>}
      </div>
      <small>{files.length} 个文件</small>
    </div>
    <article class="vault-reader">
      {!modal && notice}
      {doc ? <>
        <header>
          <strong title={doc.file}>{doc.file}</strong>
          <button class="toe-text-button" disabled={busy} onClick={() => setEditing(!editing)}>{editing ? '预览' : '编辑'}</button>
          <button class="toe-text-button" disabled={locked} onClick={() => chooseFile('move')}>移动或重命名</button>
          <IconButton label="删除文件" disabled={locked} onClick={() => setModal('delete')} icon={Trash2} size={15} />
        </header>
        {editing ? <textarea class="vault-editor" ref={editor} aria-label="Markdown 正文" spellcheck={false}
          disabled={busy} value={body} onInput={e => setBody(e.currentTarget.value)} /> : <Markdown text={body} />}
        <footer>
          {dirty ? <>
            <button class="toe-text-button" disabled={busy} onClick={() => setModal('discard')}>放弃修改</button>
            <button class="toe-text-button" disabled={busy} onClick={() => chooseFile('copy')}>另存副本</button>
            <button class="toe-primary" disabled={busy} onClick={() => run(async () => {
              show(await vault.update({ ...doc, body })); refresh()
            })}>保存修改</button>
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
        {id ? <><h2>选择一份 Markdown 文件</h2><p>在工作台或浮窗点“存到箱子”，即可在这里查看。</p></>
          : <><h2>关联本机文件夹</h2><p>每次收藏都会保存为独立的 Markdown 文件，随时可以在 Finder 中打开。</p>
            <button class="toe-primary" disabled={busy} onClick={connect}><FolderPlus size={16} />选择或新建文件夹</button></>}
      </div>}
    </article>
    {modal && <Dialog title={titles[modal]} close={() => setModal(undefined)} busy={busy} confirm={confirm}
      destructive={modal === 'delete'} submit={modal === 'move' ? '确认' : titles[modal]}
      disabled={choosingFile && (!name.trim() || !destination || destination === doc?.folder && filename === doc.file)}>
      {choosingFile && <>
        <label>目标箱子<select disabled={busy} value={destination} onChange={e => setDestination(e.currentTarget.value)}>
          {folders.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select></label>
        <label>文件名<input disabled={busy} value={name} onInput={e => setName(e.currentTarget.value)} /></label>
        {modal === 'copy' && <p>将当前草稿原样存为新的 Markdown 文件，不会覆盖已有文件。</p>}
      </>}
      {modal === 'disconnect' && <p>解除与“{folder?.name}”的关联？文件夹内的文件会保留。</p>}
      {modal === 'delete' && <p>将从磁盘直接删除“{doc?.file}”。此操作无法撤销。</p>}
      {modal === 'discard' && <p>放弃未保存的修改并重新读取文件？如果文件已移动或无法读取，将返回列表。</p>}
      {notice}
    </Dialog>}
  </section>
}
