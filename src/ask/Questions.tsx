import { memo } from 'preact/compat'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { ArrowDown, ArrowUp, ArrowUpRight, ChevronDown, MessageCirclePlus, PencilLine, Quote, RotateCw, Square, X } from 'lucide-preact'
import { closePanel, isToolPanel, type Settings } from '../bridge'
import { Remember } from '../actions/Memory'
import { SaveButton } from '../vault/SaveButton'
import Markdown from '../vault/Markdown'
import { responseModel, useAction, WaitingReply, type ResponseModel } from '../actions/useAction'
import type { MicroAction } from '../actions/types'
import { CopyButton, IconButton, ModelButton, Spinner, type OpenModels } from '../ui/common'
import { useEscape } from '../ui/hooks'
import { questionInput, questionLimit, type Passage, type Turn } from './conversation'
import { passageKey, Passages, usePassages } from './Passages'
import './questions.css'

const prompts = [
  ['解释句意', '用大白话讲，这段话是什么意思？'],
  ['拆解长难句', '句子主干是什么？各部分如何修饰它？'],
  ['解释概念', '这里的核心概念怎么理解？'],
  ['提炼结论', '请概括主要结论和依据。'],
]

type ExchangeProps = Turn & { source?: string; busy?: boolean; waitingSince?: number; model?: string; regenerate?: () => void }
const Exchange = memo(function Exchange({ question, answer, busy, waitingSince, model, source, regenerate }: ExchangeProps) {
  return <article class="qa-turn">
    <p class="qa-question" dir="auto">{question}</p>
    {model && <small class="previous-model" title={model}>{busy ? '本次请求' : '回答来自'} · {model}</small>}
    {answer && <div class="qa-answer" dir="auto"><Markdown text={answer} /></div>}
    {busy ? <span role="status"><Spinner />{answer ? '正在回复' : <WaitingReply since={waitingSince} initial="正在思考…" />}</span>
      : <div class="qa-tools">
        <CopyButton text={answer} answer label="" title="复制回答" />
        {regenerate && <IconButton label="重新生成" icon={RotateCw} size={14} onClick={regenerate} />}
        <Remember example={answer} scope="general" compact />
        <SaveButton compact clip={{ action: '问答', source: source || '', result: '提问\n\n' + question + '\n\n回答\n\n' + answer }} />
      </div>}
  </article>
})

export type ChatSummary = { preview: string; busy: boolean; started: boolean }
type Props = {
  active: boolean; selected?: boolean; settings: Settings; initialSource?: string; actionID?: string
  localOnly?: boolean; actions?: MicroAction[]; openModels: OpenModels; onSummary?: (summary: ChatSummary) => void
}
type Answer = Turn & { generatedBy: ResponseModel }
type Attempt = { question: string; replace: boolean; stopped?: string; model: ResponseModel }
type Transcript = { turns: Answer[]; draft: string; attempt?: Attempt; error: string }

function fitInput(node: HTMLTextAreaElement) {
  node.style.height = 'auto'
  node.style.height = node.scrollHeight + 'px'
}

export default function Questions({ active, selected = true, settings, initialSource = '', actionID = 'ask',
  localOnly, actions, openModels, onSummary }: Props) {
  const [full, setSource] = useState(initialSource)
  const passages = usePassages(full)
  const source = passages.text
  const archives = useRef(new Map<string, Transcript>())
  const [withSource, setWithSource] = useState(!!initialSource)
  const [expanded, setExpanded] = useState(false)
  const [draft, setDraft] = useState('')
  const [turns, setTurns] = useState<Answer[]>([])
  const [attempt, setAttempt] = useState<Attempt>()
  const { run, stop, busy, partial, error, setError, dialog, waitingSince } = useAction(settings, active, { localOnly, actions })
  const log = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const original = useRef<HTMLTextAreaElement>(null)
  const [follow, setFollow] = useState(true)
  const scrollTop = useRef(0)
  const cloud = settings.provider === 'cloud'
  const chosen = responseModel(settings)
  const stopped = attempt?.stopped !== undefined
  const started = busy || turns.length > 0 || stopped
  const archived = Array.from(archives.current.values())
  const first = archived.find(record => record.turns.length || record.attempt?.stopped !== undefined)
  const anyStarted = started || !!first
  const locked = anyStarted || archived.some(record => !!record.draft)
  const validSource = !withSource || !!source.trim()
  const canSend = (text: string) => validSource && !busy && text.length <= questionLimit && !!text.trim()
  const preview = (turns[0]?.question || attempt?.question || first?.turns[0]?.question || first?.attempt?.question || draft ||
    archived.find(record => !!record.draft)?.draft || source).trim().replace(/\s+/g, ' ').slice(0, 80)

  useLayoutEffect(() => { onSummary?.({ preview, busy, started: anyStarted }) }, [preview, busy, anyStarted])
  useLayoutEffect(() => {
    if (!active) return
    if (isToolPanel || !matchMedia('(pointer: coarse)').matches) input.current?.focus()
    if (log.current && !follow) log.current.scrollTop = scrollTop.current
  }, [active])
  useLayoutEffect(() => {
    if (active && input.current) fitInput(input.current)
  }, [active, busy, started, draft, settings.fontPercent])
  useLayoutEffect(() => {
    const node = input.current
    if (!node || !active) return
    let width = node.clientWidth
    const observer = new ResizeObserver(() => {
      if (width === node.clientWidth) return
      width = node.clientWidth
      fitInput(node)
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [active])
  useEscape(active && busy ? interrupt : active && isToolPanel ? closePanel : undefined)
  useLayoutEffect(() => {
    const node = log.current
    if (node && active && follow) node.scrollTop = node.scrollHeight
  }, [active, partial, turns, busy, error, follow])
  useLayoutEffect(() => {
    const node = log.current
    if (!node || !active || !follow) return
    const observer = new ResizeObserver(() => { node.scrollTop = node.scrollHeight })
    observer.observe(node)
    return () => observer.disconnect()
  }, [active, started, follow])

  function submit(text = draft, replace = false) {
    if (!active || !canSend(text)) return
    // A regeneration replaces the final pair only after the new answer succeeds.
    const history = replace ? turns.slice(0, -1) : turns
    const question = questionInput(source, history, text)
    setAttempt({ question: question.question, replace, model: chosen })
    if (!replace) setDraft(question.question)
    setFollow(true)
    setExpanded(false)
    if (!matchMedia('(pointer: coarse)').matches) input.current?.focus()
    void run({ id: actionID, question }, answer => {
      setTurns([...history, { question: question.question, answer, generatedBy: chosen }])
      setAttempt(undefined)
      if (!replace) setDraft('')
    })
  }
  function interrupt() {
    if (!busy || !attempt) return
    setAttempt({ ...attempt, stopped: partial })
    stop()
    input.current?.focus()
  }
  function resetAttempt() {
    setAttempt(undefined)
    setError('')
  }
  function changePassage(range: Passage, edited: string) {
    if (busy || (locked && edited !== full)) return
    // Conversations, stopped streams and retries belong to a single range.
    // In particular, no previous range goes into this one's cloud history.
    if (edited !== full) {
      archives.current.clear()
      setSource(edited)
      resetAttempt()
    } else {
      if (started || draft || error) archives.current.set(passageKey(passages.range), { turns, draft, attempt, error })
      const saved = archives.current.get(passageKey(range))
      archives.current.delete(passageKey(range))
      setTurns(saved?.turns || [])
      setDraft(saved?.draft || '')
      setAttempt(saved?.attempt)
      setError(saved?.error || '')
    }
    passages.choose(range, edited)
    setFollow(true)
    setExpanded(false)
    if (original.current) original.current.scrollTop = 0
  }
  function restartPanel() {
    archives.current.clear()
    setTurns([])
    setDraft('')
    resetAttempt()
    input.current?.focus()
  }

  if (!selected) return null
  const visible = busy && attempt?.replace ? turns.slice(0, -1) : turns
  const model = <ModelButton settings={settings} open={openModels} compact localOnly={localOnly} />
  return <section class="qa" aria-label="问答" hidden={!active} data-started={started}
    style={{ '--qa-scale': (settings.fontPercent ?? 100) / 100 }}>
    <div class="qa-page">
      {!started && !withSource && <h1>今天想做什么？</h1>}
      {(withSource || isToolPanel && started) && <header class="qa-head">
        {withSource ? <button class="qa-label" aria-expanded={!started || expanded}
          disabled={!started} onClick={() => setExpanded(value => !value)}>
          <Quote size={16} />原文
          {started && <ChevronDown size={14} />}
        </button> : <strong>问答</strong>}
        {locked ? isToolPanel && <button class="toe-text-button" onClick={restartPanel} disabled={busy}>
          <MessageCirclePlus size={15} />新对话
        </button> : <>
          {isToolPanel ? !passages.long && <button class="toe-text-button" onClick={() => original.current?.focus()}>
            <PencilLine size={14} />修改原文</button> : <IconButton label="移除原文" icon={X}
            onClick={() => {
              setWithSource(false); setSource(''); passages.choose(); archives.current.clear()
              resetAttempt(); input.current?.focus()
            }} />}
        </>}
      </header>}
      {withSource && passages.long && <Passages source={passages} busy={busy} locked={locked} change={changePassage}
        hasDraft={p => !!(passageKey(passages.range) === passageKey(p) ? !busy && draft : archives.current.get(passageKey(p))?.draft)}
        hasResult={p => !!(passageKey(passages.range) === passageKey(p) ? turns : archives.current.get(passageKey(p))?.turns)?.length} />}
      {withSource && (started
        ? <div class="qa-source" data-expanded={expanded} tabindex={0} dir="auto">{source}</div>
        : <textarea class="qa-source" ref={original} aria-label="问答原文" value={source} readOnly={passages.long}
          placeholder="粘贴句子、段落或概念…" spellcheck={false} autocorrect="off" dir="auto"
          onInput={event => {
            if (event.currentTarget.readOnly) return
            // A previous "使用全文" on a short replacement is not a custom
            // range to reuse when the next paste needs multiple passages.
            passages.choose()
            setSource(event.currentTarget.value)
            resetAttempt()
          }} />)}
      {!started && withSource && <div class="qa-prompts" data-detailed={source.length < 100 && !error}>
        {prompts.map(([label, question]) => <button key={label} class="toe-outlined" title={question}
          disabled={!validSource} onClick={() => submit(question)}>
          {label}<span>{question}</span><ArrowUpRight size={14} />
        </button>)}
      </div>}
      {started && <div class="qa-log" role="log" aria-label="对话内容" aria-busy={busy} ref={log}
        onScroll={event => {
          const node = event.currentTarget
          scrollTop.current = node.scrollTop
          setFollow(node.scrollHeight - node.clientHeight - node.scrollTop < 36)
        }}>
        {visible.map((turn, index) => <Exchange source={source} key={index} {...turn}
          model={chosen.key !== turn.generatedBy.key ? turn.generatedBy.label : undefined}
          regenerate={!busy && !error && !stopped && index === turns.length - 1 ? () => submit(turn.question, true) : undefined} />)}
        {busy && attempt && <Exchange question={attempt.question} answer={partial} waitingSince={waitingSince}
          model={chosen.key !== attempt.model.key ? attempt.model.label : undefined} busy />}
        {stopped && !attempt.replace && <div class="qa-turn qa-stopped">
          <p class="qa-question" dir="auto">{attempt.question}</p>
          {attempt.stopped && <div class="qa-answer" dir="auto"><Markdown text={attempt.stopped} /></div>}
        </div>}
      </div>}
      {(error || stopped) && <div class={error ? 'qa-error' : 'qa-interrupted'} role={error ? 'alert' : 'status'}>
        <p>{error || (attempt?.replace ? '已停止重新生成，保留了原回答' : '已停止生成')}</p>
        {attempt && attempt.model.key !== chosen.key && <p>重试将使用 {chosen.label}</p>}
        {attempt && <button class="toe-link" onClick={() => submit(attempt.question, attempt.replace)}><RotateCw size={13} />重试</button>}
        {error && <button class="toe-link" onClick={() => openModels()}>模型设置</button>}
      </div>}
      <div class="qa-composer">
        {started && !follow && <IconButton class="toe-icon qa-latest" label="回到最新消息" icon={ArrowDown} onClick={() => setFollow(true)} />}
        <textarea ref={input} aria-label="问题" value={busy ? '' : draft} readOnly={busy}
          placeholder={busy ? '正在回复…' : started ? '继续追问…' : withSource ? '针对原文提问…' : '描述任务，或直接提问…'}
          rows={started ? 1 : 2} spellcheck={false} autocorrect="off" aria-invalid={draft.length > questionLimit}
          onInput={event => { setDraft(event.currentTarget.value); resetAttempt() }} />
        <footer>
          {!isToolPanel && <div class="qa-meta">
            {model}
            {cloud && <span>发送前确认</span>}
          </div>}
          {draft.length > questionLimit && <span role="alert" class="toe-danger">问题超过 2,000 字符</span>}
          {busy ? <button class="toe-primary qa-submit" aria-label="停止回答" title="停止回答  Esc" onClick={interrupt}>
            <Square size={13} fill="currentColor" /></button>
            : <button class="toe-primary qa-submit" aria-label="发送问题" title="发送问题"
              disabled={!canSend(draft)} onClick={() => submit()}><ArrowUp size={19} /></button>}
        </footer>
      </div>
      {isToolPanel && <div class="qa-meta">{model}<span>{cloud ? '发送前可预览' : '关窗后清除对话'}</span></div>}
    </div>
    {dialog}
  </section>
}
