import { useState } from 'preact/hooks'
import { Brain, Check } from 'lucide-preact'
import { productName } from '../../package.json'
import { isNative, memories, type Memory } from '../bridge'
import { Dialog } from '../ui/Dialog'
import { Choice, Spinner } from '../ui/common'
import { useFeedback, useTask } from '../ui/hooks'
import { memoryKinds, scopes, type MemoryKind } from './types'

type Scope = Memory['scope']
export const memoryHints = {
  shortTerm: `记录当前任务的临时要求，退出 ${productName} 后自动清除。`,
  personality: '记录语气、措辞和格式偏好，也可以在改写或问答结果旁点「记住偏好」。',
  longTerm: '在本机长期保存常用的事实、项目背景和术语。',
}
const examples = {
  shortTerm: '例如，这次汇报面向新同事，首次出现的缩写请写出全称。',
  personality: '例如，写邮件时先说结论，结尾不用客套。',
  longTerm: '例如，团队的每周例会在周三，会议纪要由我整理。',
}

export function ScopePicker({ value, onChange }: { value: Scope; onChange: (scope: Scope) => void }) {
  return <label>适用范围<Choice aria-label="适用范围" value={value} options={scopes} onChange={onChange} /></label>
}

export function MemoryEditor({ before, scope, initialKind = 'personality', example, close, saved = close }: {
  before?: Memory; scope: Scope; initialKind?: MemoryKind; example?: string; close: () => void; saved?: (kind: MemoryKind) => void
}) {
  const [kind, setKind] = useState(before?.kind ?? initialKind)
  const [category, setCategory] = useState(before?.scope ?? scope)
  const [text, setText] = useState(before?.text ?? '')
  const [feedback, setFeedback] = useState('')
  const [review, setReview] = useState(example === undefined)
  const { busy, error, setError, run } = useTask()

  function reviewRule(rule: string) {
    setText(rule)
    setReview(true)
    setError('')
  }
  function confirm() {
    if (!review) return run(signal => memories.suggest(feedback, signal), reviewRule)
    const rule = { id: before?.id ?? crypto.randomUUID(), kind, text: text.trim(), scope: category, enabled: before?.enabled ?? true }
    return run(() => memories.change(before, rule), () => saved(kind))
  }
  const title = before ? '编辑记忆' : example === undefined ? '新增记忆' : review ? '确认偏好' : '记住这个偏好'
  const field = kind === 'personality' ? '风格偏好' : '记忆内容'
  return <Dialog title={title} close={close}
    confirm={confirm} busy={busy && review} disabled={busy || !(review ? text : feedback).trim()}
    submit={review ? '确认保存' : <>{busy && <Spinner />}本机提炼</>}
    extra={!review && <button class="toe-link" disabled={busy} onClick={() => reviewRule(feedback.slice(0, 200))}>手动填写</button>}>
    {!review ? <>
      <p>只将下方文字交给本机模型提炼。下一步可以修改或取消。</p>
      <label>偏好说明或修改示例<textarea rows={4} maxlength={2000} value={feedback} disabled={busy}
        placeholder="例如，下次写邮件时直接说明目的，结尾不用客套。" onInput={e => setFeedback(e.currentTarget.value)} /></label>
      <button class="toe-link" disabled={busy} onClick={() => setFeedback(example?.slice(0, 2000) ?? '')}>填入本次结果作为示例</button>
    </> : <>
      <div class="memory-fields">
        <label>记忆类型<Choice aria-label="记忆类型" value={kind} options={memoryKinds} onChange={setKind} /></label>
        <ScopePicker value={category} onChange={setCategory} />
      </div>
      <label>{field} · {text.length} / 200<textarea aria-label={field} rows={4} value={text} maxlength={200}
        placeholder={examples[kind]} onInput={e => setText(e.currentTarget.value)} /></label>
      {kind === 'shortTerm'
        ? before && before.kind !== 'shortTerm'
          ? <p class="toe-danger">改为短期记忆后，本机保存的原记录会被移除，退出 {productName} 后这条记忆将自动清除。</p>
          : <p>仅本次运行有效，退出 {productName} 后自动清除。</p>
        : <p>{isNative ? '保存在本机，可随时停用或删除。' : '保存在此浏览器，清除站点数据会删除这条记忆。'}</p>}
    </>}
    {error && <p role="alert">{error}</p>}
  </Dialog>
}

export function Remember({ example, scope, compact }: { example: string; scope: Scope; compact?: boolean }) {
  const [open, setOpen] = useState(false)
  const [saved, setSaved] = useFeedback(2500)
  return <>
    <button class="toe-text-button remember" aria-label="记住这个偏好" title="记住这个偏好" onClick={() => setOpen(true)}>
      {saved ? <Check size={15} /> : <Brain size={15} />}{!compact && (saved || '记住偏好')}
    </button>
    {open && <MemoryEditor scope={scope} example={example} close={() => setOpen(false)} saved={() => { setOpen(false); setSaved('已记住') }} />}
  </>
}
