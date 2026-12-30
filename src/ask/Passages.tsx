import { useMemo, useState } from 'preact/hooks'
import { ChevronLeft, ChevronRight, TextSelect } from 'lucide-preact'
import { Dialog } from '../ui/Dialog'
import { IconButton } from '../ui/common'
import { sourceLimit, splitSource, validPassage, type Passage } from './conversation'
import './passages.css'

export const passageKey = (range: Passage) => range.start + '-' + range.end
const bounds = (p: Passage) => (p.start + 1).toLocaleString() + '–' + p.end.toLocaleString()

export function usePassages(full: string) {
  const parts = useMemo(() => splitSource(full), [full])
  const [selection, setSelection] = useState<Passage>()
  const [custom, setCustom] = useState<Passage[]>([])
  const long = parts.length > 1
  const range = long && selection && validPassage(full, selection) ? selection : parts[0]
  function choose(next?: Passage, edited = full) {
    setSelection(next)
    if (!next || edited !== full) setCustom([])
    const pages = edited !== full ? splitSource(edited) : parts
    if (next && !pages.some(p => passageKey(p) === passageKey(next))) {
      setCustom(list => list.some(p => passageKey(p) === passageKey(next)) ? list : [...list, next])
    }
  }
  return { full, long, parts, custom, range, text: full.slice(range.start, range.end), choose }
}

type Props = {
  source: ReturnType<typeof usePassages>
  busy: boolean
  locked?: boolean
  change: (range: Passage, edited: string) => void
  hasResult?: (range: Passage) => boolean
  hasDraft?: (range: Passage) => boolean
}

export function Passages({ source, busy, locked, change, hasResult, hasDraft }: Props) {
  const [editing, edit] = useState(false)
  const { long, full, parts, custom, range } = source
  if (!long) return null
  const options = [...parts, ...custom]
  const index = options.findIndex(p => passageKey(p) === passageKey(range))
  const before = parts.findIndex(p => p.start >= range.start)
  const previous = parts[(before < 0 ? parts.length : before) - 1]
  const next = parts.find(p => p.start > range.start)
  return <div class="passages">
    <div>
      <IconButton label="上一段" icon={ChevronLeft} disabled={busy || !previous}
        onClick={() => previous && change(previous, full)} />
      <select aria-label="选择段落" disabled={busy} value={index}
        onChange={e => change(options[Number(e.currentTarget.value)], full)}>
        {options.map((part, i) => <option key={i} value={i}>
          {i < parts.length ? `第 ${i + 1} / ${parts.length} 段` : '自选 ' + bounds(part)}
          {hasDraft?.(part) ? ' · 草稿' : hasResult?.(part) ? ' ✓' : ''}
        </option>)}
      </select>
      <IconButton label="下一段" icon={ChevronRight} disabled={busy || !next}
        onClick={() => next && change(next, full)} />
      <button class="toe-text-button" disabled={busy} onClick={() => edit(true)}><TextSelect size={14} />全文选段</button>
    </div>
    <small role="status">仅处理本段 · {bounds(range)} / {full.length.toLocaleString()}</small>
    {editing && <RangeDialog full={full} range={range} locked={locked} close={() => edit(false)}
      confirm={(part, text) => { edit(false); change(part, text) }} />}
  </div>
}

// Textareas normalize CRLF. Map the visual selection back to the original
// offsets so reading a Windows Markdown file does not shift or rewrite a range.
function rawOffset(text: string, offset: number) {
  let raw = offset
  for (let i = text.indexOf('\r\n'); i >= 0 && i < raw; i = text.indexOf('\r\n', i + 2)) raw++
  return raw
}

function RangeDialog({ full, range, locked, close, confirm }: {
  full: string; range: Passage; locked?: boolean; close: () => void; confirm: Props['change']
}) {
  const [text, setText] = useState(full)
  const [discard, setDiscard] = useState(false)
  const [{ start, end }, select] = useState(range)
  const long = text.length > sourceLimit
  const part = long ? { start, end } : { start: 0, end: text.length }
  const valid = validPassage(text, part) && !!text.slice(part.start, part.end).trim()
  const sample = valid ? Array.from(text.slice(part.start, part.end).trim()) : []
  return <Dialog title="全文选段" wide close={() => text === full ? close() : setDiscard(true)} disabled={!valid} submit={long ? '使用本段' : '使用全文'}
    confirm={() => confirm(part, text)}>
    <p>{locked ? '已保留各段对话与草稿，原文已锁定。' : '可以编辑全文，修改后将重新分段。'}在下方选中文字或填写起止位置，单段最多 8,000 个字符。</p>
    <textarea aria-label="完整原文" class="passage-full" readOnly={locked} value={text} spellcheck={false} dir="auto"
      onInput={e => {
        const value = e.currentTarget.value
        setText(value)
        select(splitSource(value.slice(0, sourceLimit + 2))[0])
      }}
      onSelect={e => {
        const { selectionStart: a, selectionEnd: b } = e.currentTarget
        if (a !== b) select({ start: rawOffset(text, a), end: rawOffset(text, b) })
      }} />
    {long && <div class="passage-offsets">
      <label>从第 <input type="number" min={1} max={text.length} value={start + 1 || ''}
        onInput={e => {
          const start = e.currentTarget.valueAsNumber - 1
          select(current => ({ ...current, start }))
        }} /> 个字符</label>
      <label>到第 <input type="number" min={1} max={text.length} value={end || ''}
        onInput={e => {
          const end = e.currentTarget.valueAsNumber
          select(current => ({ ...current, end }))
        }} /> 个字符</label>
    </div>}
    {valid ? <p class="passage-sample" dir="auto">{sample.length > 96
      ? sample.slice(0, 48).join('') + ' … ' + sample.slice(-48).join('') : sample.join('')}</p>
      : <p role="alert" class="toe-danger">{end - start > sourceLimit
        ? '选段超过 8,000 个字符，请缩小范围。' : '请选取一段非空的完整文字，检查起止位置。'}</p>}
    {discard && <Dialog title="放弃全文修改？" destructive close={() => setDiscard(false)} submit="放弃修改" confirm={close}>
      <p>修改还没有应用。取消可继续编辑，放弃后会保留先前的原文和分段。</p>
    </Dialog>}
  </Dialog>
}
