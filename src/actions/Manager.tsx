import { useState } from 'preact/hooks'
import type { ComponentChildren } from 'preact'
import { ArrowDown, ArrowUp, ArrowUpRight, BookOpen, Clock3, PencilLine, Plus, Search, Trash2, UserRound } from 'lucide-preact'
import { isMac, memories, saveActions, type Memory } from '../bridge'
import { Dialog } from '../ui/Dialog'
import { Choice, IconButton } from '../ui/common'
import { useList, useTask } from '../ui/hooks'
import { builtins, entries, memoryKinds, modes, scopes, type MemoryKind, type MicroAction, type Trigger } from './types'
import { MemoryEditor, memoryHints, ScopePicker } from './Memory'
import './actions.css'

const isBuiltin = (id: string) => builtins.some(a => a.id === id)
const triggers: Trigger[] = isMac ? Object.keys(entries) as Trigger[] : ['workbench']
const kindIDs = Object.keys(memoryKinds) as MemoryKind[]
const entryLabel = (id: string, t: Trigger) => id === 'ask' && t === 'workbench' ? '问答页' : entries[t]

function actionDetail(action: MicroAction) {
  const sources = action.triggers.filter(t => triggers.includes(t)).map(t => entryLabel(action.id, t)).join(' / ')
  const kinds = kindIDs.filter(kind => action.memoryKinds.includes(kind)).map(kind => memoryKinds[kind])
  return [modes[action.outputMode], sources, kinds.join('、')].filter(Boolean).join(' · ')
}

type Props = { actions: MicroAction[]; onChange: (list: MicroAction[]) => void }

export function ActionSettings({ actions, onChange }: Props) {
  const [draft, edit] = useState<MicroAction>()
  const [remove, setRemove] = useState<MicroAction>()
  const { busy, error, setError, run } = useTask()
  function close() { edit(undefined); setRemove(undefined); setError('') }
  function patch(values: Partial<MicroAction>) {
    edit(current => current && { ...current, ...values })
  }
  function save(list: MicroAction[]) {
    return run(async () => onChange(await saveActions(list)), close)
  }
  function update(action: MicroAction) {
    const item = { ...action, name: action.name.trim() }
    return save(actions.some(a => a.id === item.id) ? actions.map(a => a.id === item.id ? item : a) : [...actions, item])
  }
  function move(index: number, by: number) {
    const list = [...actions]
    list.splice(index + by, 0, ...list.splice(index, 1))
    void save(list)
  }
  const notice = error && <p role="alert" class="toe-danger">{error}</p>
  return <section class="manager">
    <header class="toe-page-heading">
      <div><h1>微动作</h1><p>{isMac ? '调整顺序、适用入口和指令，修改后立即生效。' : '调整工作台动作的顺序和指令，保存后立即生效。'}</p></div>
      <button type="button" class="toe-primary" disabled={busy} onClick={() => edit({
        id: crypto.randomUUID(), name: '', prompt: '', enabled: true, triggers, outputMode: 'stream',
        memoryScope: 'general', memoryKinds: [],
      })}><Plus size={15} />新增动作</button>
    </header>
    {!draft && !remove && notice}
    {actions.map((a, i) => <Row key={a.id} title={a.name} label={a.name} enabled={a.enabled} busy={busy}
      detail={actionDetail(a)}
      edit={() => edit(a)} remove={isBuiltin(a.id) ? undefined : () => setRemove(a)} toggle={() => update({ ...a, enabled: !a.enabled })}>
      <IconButton label={'上移' + a.name} disabled={busy || !i} icon={ArrowUp} onClick={() => move(i, -1)} />
      <IconButton label={'下移' + a.name} disabled={busy || i === actions.length - 1} icon={ArrowDown} onClick={() => move(i, 1)} />
    </Row>)}
    {draft && <Dialog title={actions.some(a => a.id === draft.id) ? '编辑动作' : '新增动作'} close={close} wide busy={busy} confirm={() => update(draft)} submit="保存动作"
      disabled={!draft.name.trim() || !draft.triggers.length || (!draft.prompt.trim() && draft.outputMode !== 'chat')}
      extra={isBuiltin(draft.id) && <button class="toe-link" onClick={() => edit(builtins.find(a => a.id === draft.id))}>恢复默认</button>}>
      <label>动作名称<input maxlength={24} value={draft.name} onInput={e => patch({ name: e.currentTarget.value })} /></label>
      {isMac && <div class="entry-options">{triggers.map(t =>
        <label key={t}><input type="checkbox" checked={draft.triggers.includes(t)}
          onChange={e => patch({ triggers: e.currentTarget.checked ? [...draft.triggers, t] : draft.triggers.filter(x => x !== t) })} />
          {entryLabel(draft.id, t)}</label>)}</div>}
      <label>输出方式<Choice value={draft.outputMode} options={modes} disabled={isBuiltin(draft.id)}
        onChange={outputMode => patch({ outputMode })} /></label>
      <label>系统指令<textarea rows={5} value={draft.prompt} maxlength={4000} placeholder="说明任务、语气和输出格式"
        onInput={e => patch({ prompt: e.currentTarget.value })} /></label>
      <fieldset class="action-memory">
        <legend>使用记忆<small>可多选，留空则不使用</small></legend>
        <div class="entry-options">{kindIDs.map(kind =>
          <label key={kind}><input type="checkbox" value={kind} checked={draft.memoryKinds.includes(kind)}
            onChange={e => patch({ memoryKinds: e.currentTarget.checked
              ? [...draft.memoryKinds, kind] : draft.memoryKinds.filter(k => k !== kind) })} />
            {memoryKinds[kind]}</label>)}</div>
      </fieldset>
      {!!draft.memoryKinds.length && <>
        <ScopePicker value={draft.memoryScope} onChange={memoryScope => patch({ memoryScope })} />
        <p>{draft.memoryScope === 'general' ? '使用通用记忆。' : `先用${scopes[draft.memoryScope]}记忆，再补充通用记忆。`}
          {draft.id === 'rewrite' && draft.memoryScope !== 'email' && '邮件礼貌版优先用邮件记忆。'}最多 800 字符。</p>
      </>}
      {notice}
    </Dialog>}
    {remove && <Dialog title="删除动作" close={close} busy={busy} destructive submit="删除"
      confirm={() => save(actions.filter(a => a.id !== remove.id))}>
      <p>确定删除“{remove.name}”吗？</p>{notice}
    </Dialog>}
  </section>
}

function Row({ title, label, detail, enabled, busy, edit, remove, toggle, children }: {
  title: string; label: string; detail: string; enabled: boolean; busy: boolean; children?: ComponentChildren
  edit: () => void; remove?: () => void; toggle: () => void
}) {
  return <article class="manager-row">
    <div><strong>{title}</strong><p>{detail}</p></div>
    {children}
    <IconButton label={'编辑' + label} disabled={busy} onClick={edit} icon={PencilLine} />
    {remove && <IconButton label={'删除' + label} disabled={busy} onClick={remove} icon={Trash2} />}
    <button type="button" role="switch" class="toggle" aria-checked={enabled} aria-label={'启用' + label} disabled={busy} onClick={toggle} />
  </article>
}

const kindIcons = { shortTerm: Clock3, personality: UserRound, longTerm: BookOpen }

export function MemoryPage({ active, actions, openActions }: { active: boolean; actions: MicroAction[]; openActions: () => void }) {
  const { items, error: loadError, refresh } = useList(memories.list, 'memorychange', active)
  const { busy, error, run, setError } = useTask()
  const [kind, setKind] = useState<MemoryKind>('shortTerm')
  const [query, setQuery] = useState('')
  const [draft, edit] = useState<Memory | 'new'>()
  const [remove, setRemove] = useState<Memory>()
  if (!active) return null

  function select(next: MemoryKind) {
    setKind(next)
    setQuery('')
    setError('')
  }
  const keyword = query.trim().toLowerCase()
  const matches = items.filter(m => m.kind === kind && (m.text.toLowerCase().includes(keyword) || scopes[m.scope].includes(keyword)))
  const Icon = keyword ? Search : kindIcons[kind]
  const enabled = actions.filter(a => a.enabled && a.memoryKinds.includes(kind))
  const summary = enabled.length > 2 ? `已有 ${enabled.length} 个微动作使用${memoryKinds[kind]}。`
    : enabled.length ? enabled.map(a => '「' + a.name + '」').join('和') + `会使用匹配的${memoryKinds[kind]}。`
      : `还没有微动作使用${memoryKinds[kind]}。`
  const notice = (error || loadError) && <p role="alert" class="toe-danger">{error || loadError}
    {loadError && <button class="toe-link" onClick={refresh}>重新加载</button>}
  </p>
  return <section class="toe-scroll" aria-label="记忆">
    <div class="manager memory-page">
      <header class="toe-page-heading">
        <div><h1>记忆</h1>
          <p>{summary}
            <button class="toe-link" onClick={openActions}>微动作设置<ArrowUpRight size={14} /></button>
          </p>
        </div>
        <button class="toe-primary" disabled={busy || !!loadError} onClick={() => edit('new')}><Plus size={15} />新增记忆</button>
      </header>
      <div class="memory-toolbar">
        <div role="group" aria-label="记忆类型" class="memory-kinds">
          {kindIDs.map(id => <button key={id} aria-pressed={kind === id} aria-label={memoryKinds[id]} onClick={() => select(id)}>
            {memoryKinds[id]}<span>{items.filter(m => m.kind === id).length}</span>
          </button>)}
        </div>
        <label class="memory-search"><Search size={15} />
          <input type="search" aria-label="搜索记忆" placeholder={'搜索' + memoryKinds[kind]} value={query}
            onInput={e => setQuery(e.currentTarget.value)} />
        </label>
      </div>
      {!remove && notice}
      {!!matches.length && <p class="memory-hint">{memoryHints[kind]}</p>}
      {!matches.length && !notice && <div class="memory-empty" role="status">
        <Icon size={40} strokeWidth={1.5} />
        <h2>{keyword ? '没有匹配的记忆' : '还没有' + memoryKinds[kind]}</h2>
        {keyword ? <button class="toe-link" onClick={() => setQuery('')}>清除搜索</button> : <p>{memoryHints[kind]}</p>}
      </div>}
      {matches.map(item => <Row key={item.id} title={item.text} label={'记忆「' + item.text.slice(0, 28) + '」'} enabled={item.enabled} busy={busy}
        detail={scopes[item.scope] + ' · ' + (item.enabled ? '已启用' : '已停用')}
        edit={() => { setError(''); edit(item) }} remove={() => { setError(''); setRemove(item) }}
        toggle={() => run(() => memories.change(item, { ...item, enabled: !item.enabled }))} />)}
    </div>
    {draft && <MemoryEditor before={draft === 'new' ? undefined : draft} initialKind={kind} scope="general"
      close={() => edit(undefined)} saved={next => { edit(undefined); select(next) }} />}
    {remove && <Dialog title={'删除' + memoryKinds[remove.kind]} close={() => { setRemove(undefined); setError('') }} busy={busy} destructive submit="删除"
      confirm={() => run(() => memories.change(remove), () => setRemove(undefined))}>
      <p>确定删除这条记忆吗？删除后无法恢复。</p><blockquote>{remove.text}</blockquote>{notice}
    </Dialog>}
  </section>
}
