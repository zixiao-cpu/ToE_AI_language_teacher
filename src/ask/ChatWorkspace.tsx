import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { History, PanelLeftClose, PanelLeftOpen, PencilLine, Search, SquarePen, Trash2 } from 'lucide-preact'
import type { MicroAction } from '../actions/types'
import type { Settings } from '../bridge'
import { Dialog } from '../ui/Dialog'
import { IconButton, Spinner, type OpenModels } from '../ui/common'
import Questions, { type ChatSummary } from './Questions'

export type ChatEntry = { source: string; actionID: string; localOnly: boolean }
type Thread = ChatEntry & ChatSummary & { id: number; name?: string }
type Props = {
  entry?: ChatEntry; active: boolean; settings: Settings; localSettings?: Settings
  actions: MicroAction[]; openModels: OpenModels
}
const narrowWindow = '(max-width: 720px)'

function createThread(id: number, entry?: ChatEntry): Thread {
  return { id, source: '', actionID: 'ask', localOnly: false, preview: '', busy: false, started: false, ...entry }
}
const title = (thread: Thread) => thread.name || thread.preview || '新对话'
const empty = (thread: Thread) => !thread.name && !thread.preview && !thread.busy && !thread.localOnly && thread.actionID === 'ask'

// Each keyed conversation owns its draft, history and cancellable request.
// Only the selected one renders its transcript. Nothing is written to disk.
export default function ChatWorkspace({ active, entry, settings, localSettings, actions, openModels }: Props) {
  const counter = useRef(0)
  const [threads, setThreads] = useState<Thread[]>([createThread(0)])
  const [selected, select] = useState(0)
  const [narrow, setNarrow] = useState(() => matchMedia(narrowWindow).matches)
  const [folded, fold] = useState(false)
  const [browsing, browse] = useState(false)
  const collapsed = narrow ? !browsing : folded
  const showChat = !narrow || !browsing
  const collapse = (next: boolean) => narrow ? browse(!next) : fold(next)
  const [query, setQuery] = useState('')
  const [modal, setModal] = useState<'rename' | 'delete'>()
  const [name, setName] = useState('')
  const current = threads.find(thread => thread.id === selected)!
  const enabled = actions.some(a => a.id === 'ask' && a.enabled && a.triggers.includes('workbench'))
  const recent = threads.filter(t => !empty(t) && title(t).toLowerCase().includes(query.trim().toLowerCase()))

  function open(next?: ChatEntry) {
    setQuery('')
    setModal(undefined)
    browse(false)
    const blank = !next && threads.find(empty)
    if (blank) {
      if (blank.id === selected) document.querySelector<HTMLTextAreaElement>('.qa-workspace .qa-composer textarea')?.focus()
      select(blank.id)
      return
    }
    const thread = createThread(++counter.current, next)
    setThreads(list => [thread, ...list])
    select(thread.id)
  }
  useLayoutEffect(() => { if (entry) open(entry) }, [entry])
  useLayoutEffect(() => {
    const media = matchMedia(narrowWindow)
    const resize = () => { setNarrow(media.matches); browse(false) }
    media.addEventListener('change', resize)
    return () => media.removeEventListener('change', resize)
  }, [])

  function update(id: number, change: Partial<Thread>) {
    setThreads(list => {
      const before = list.find(thread => thread.id === id)
      if (!before) return list
      const next = { ...before, ...change }
      if (change.busy && !before.busy) return [next, ...list.filter(thread => thread !== before)]
      return list.map(thread => thread === before ? next : thread)
    })
  }
  function confirm() {
    if (modal === 'rename') {
      update(selected, { name: name.trim() })
    } else {
      const remaining = threads.filter(thread => thread.id !== selected)
      if (!remaining.length) remaining.push(createThread(++counter.current))
      select(remaining[0].id)
      setThreads(remaining)
    }
    setQuery('')
    setModal(undefined)
  }

  return <section class="qa-workspace" hidden={!active} aria-label="会话工作区" data-collapsed={collapsed}>
    {!collapsed && <aside aria-label="会话列表" class="qa-sidebar">
      <header>
        <button class="qa-new" onClick={() => open()}><SquarePen size={16} />新对话</button>
        <IconButton label="收起侧栏" data-mobile-back={narrow ? '' : undefined} icon={PanelLeftClose} onClick={() => collapse(true)} />
      </header>
      <label class="qa-search"><Search size={14} />
        <input type="search" placeholder="搜索对话标题" aria-label="搜索对话" value={query} onInput={e => setQuery(e.currentTarget.value)} />
      </label>
      <h2>最近对话</h2>
      <div class="qa-threads">
        {recent.map(thread => <button key={thread.id} aria-current={thread.id === selected ? 'page' : undefined}
          title={title(thread)} onClick={() => { select(thread.id); browse(false) }}>
          <span>{title(thread)}</span>
          {thread.busy ? <Spinner /> : !thread.started && <small>草稿</small>}
        </button>)}
        {!recent.length && <p>{query.trim() ? '没有匹配的对话' : '暂无对话'}</p>}
      </div>
      <footer><History size={14} />退出应用后清除对话</footer>
    </aside>}
    <div class="qa-main" hidden={!showChat}>
      <header class="qa-thread-head">
        {collapsed && <>
          <IconButton label="展开侧栏" icon={PanelLeftOpen} onClick={() => collapse(false)} />
          <IconButton label="新对话" icon={SquarePen} onClick={() => open()} />
        </>}
        {!empty(current) && <>
          <strong>{current.name || (current.started ? title(current) : '草稿')}</strong>
          <IconButton icon={PencilLine} label="重命名对话" size={15} onClick={() => {
            setName(title(current).slice(0, 60))
            setModal('rename')
          }} />
          <IconButton icon={Trash2} label="删除对话" size={15} onClick={() => setModal('delete')} />
        </>}
      </header>
      {threads.map(thread => <Questions key={thread.id} selected={selected === thread.id}
        active={active && showChat && selected === thread.id} initialSource={thread.source} localOnly={thread.localOnly}
        actions={actions}
        settings={thread.localOnly ? localSettings! : settings} openModels={openModels}
        actionID={thread.actionID === 'ask' && !enabled ? 'directQuestion' : thread.actionID}
        onSummary={summary => update(thread.id, summary)} />)}
    </div>
    {modal && <Dialog title={modal === 'rename' ? '重命名对话' : '删除对话'}
      close={() => setModal(undefined)} confirm={confirm} destructive={modal === 'delete'}
      submit={modal === 'rename' ? '保存' : '删除'} disabled={modal === 'rename' && !name.trim()}>
      {modal === 'rename' ? <label>对话名称<input maxlength={60} value={name} onInput={e => setName(e.currentTarget.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 && name.trim()) { e.preventDefault(); confirm() }
        }} /></label>
        : <p>删除“{title(current)}”及其中的所有消息？{current.busy && '正在生成的回答会停止。'}删除后无法恢复。</p>}
    </Dialog>}
  </section>
}
