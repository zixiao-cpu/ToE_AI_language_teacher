import type { Ref } from 'preact'
import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { productName } from '../../package.json'
import { ArrowLeftRight, ArrowUpRight, CircleAlert, ScanLine, Square, Undo2, X } from 'lucide-preact'
import { closePanel, conversionSource, isNative, openWorkbench, type Recognition, type Settings, type ShowEvent } from '../bridge'
import { ariaShortcut, defaults, eventBinding, shortcutLabel } from '../shortcuts'
import { SaveButton } from '../vault/SaveButton'
import { Remember } from '../actions/Memory'
import { sourceLimit } from '../ask/conversation'
import { changes } from '../actions/diff'
import { alreadyStructured, convert, formats, markdown, spreadsheet, type Conversion } from '../actions/conversion'
import { ConversionEditor, ConversionHeading } from '../actions/ConversionEditor'
import { tones, type MicroAction } from '../actions/types'
import { useAction } from '../actions/useAction'
import { useEscape, useTask } from './hooks'
import { Dialog } from './Dialog'
import { Choice, CopyButton, IconButton, LanguageMenu, ModelButton, Spinner, TextSize, type OpenModels, type Target, type WorkItem } from './common'

type Entry = WorkItem & { historyID?: number; image?: string }
type Draft = Omit<Entry, 'name'> & { name?: string }
export type WorkbenchHandle = { open: (item: Entry) => boolean | Promise<boolean> }
type Props = {
  active: boolean; settings: Settings; recognition: Recognition; actions: MicroAction[]; panel?: ShowEvent
  openPreferences: OpenModels; openActions?: () => void; ask?: (text: string, id: string) => void
  handle?: Ref<WorkbenchHandle>; remember?: (item: WorkItem) => number; revise?: (id: number, value: Conversion) => void
}
const opposite = (language: Target): Target => language === 'zh' ? 'en' : 'zh'
const pausedHint = `识别已关闭，请在菜单栏的「${productName}」中开启识别。`

export default function Workbench({ active, settings, recognition, handle, actions, openPreferences, openActions, remember, revise, ask, panel }: Props) {
  const shortcut = settings.shortcuts?.run ?? defaults.run
  const [draft, setDraft] = useState<Draft>({
    actionID: panel?.actionID ?? 'translate', text: panel?.text ?? '', result: '',
    source: 'auto', target: settings.target, tone: 'concise', image: panel?.image,
  })
  const { actionID: selected, text, source, target, tone, format = 'auto', revision } = draft
  const [display, setDisplay] = useState<'diff' | 'result' | 'original'>('diff')
  const [useOriginal, setOriginal] = useState(true)
  const [pending, setPending] = useState<{ item: Entry; resolve: (accepted: boolean) => void }>()
  const defaultSize = settings.fontPercent ?? 100
  const [fontPercent, setFontPercent] = useState(defaultSize)
  const input = useRef<HTMLTextAreaElement>(null)
  const preview = useRef<HTMLImageElement>(null)
  const action = useAction(settings, active, { actions })
  const capture = useTask()
  const busy = action.busy || capture.busy
  const error = action.error || capture.error
  const result = busy ? action.partial : draft.result
  useEscape(panel && active ? closePanel : undefined)
  const available = actions.filter(a => (panel || a.id !== 'ask') && a.enabled && a.triggers.includes(panel?.trigger ?? 'workbench'))
  const id = !panel && !result && !available.some(a => a.id === selected)
    ? available.find(a => a.outputMode !== 'chat')?.id ?? selected : selected
  const recipe = available.find(a => a.id === id)
  const translation = id === 'translate'
  const conversion = id === 'ocr'
  const image = conversion && settings.provider === 'local' ? draft.image : undefined
  const original = useOriginal && image
  const diff = recipe?.outputMode === 'diff'
  const overLimit = !original && text.length > sourceLimit
  const ready = !!result && !busy && !error
  const converted = useMemo(() => conversion && ready ? revision ?? convert(result, format) : undefined,
    [conversion, ready, revision, result, format])
  const output = converted ? markdown(converted) : display === 'original' ? text : result
  const copy = converted?.kind === 'table' ? spreadsheet(converted.rows) : converted?.text ?? output
  const parts = useMemo(() => diff && ready && display === 'diff' ? changes(text, result) : null,
    [diff, ready, display, text, result])

  // Editing any input invalidates the old result, unless restoring a complete history entry.
  function edit(values: Partial<Draft> = {}) {
    action.stop()
    capture.stop()
    setDisplay('diff')
    setDraft(current => ({ ...current, result: '', revision: undefined, historyID: undefined, ...values }))
  }
  function updateConversion(value: Conversion) {
    setDraft(current => ({ ...current, revision: value }))
    if (draft.historyID) revise?.(draft.historyID, value)
  }
  function openItem(item: Entry) {
    // Only the live editor retains the original image.
    const { image, ...snapshot } = item
    const historyID = item.historyID ?? (item.result ? remember?.(snapshot) : undefined)
    action.stop()
    capture.stop()
    setDisplay('diff')
    setOriginal(true)
    setDraft({ ...snapshot, historyID, image })
  }
  function settle(accepted: boolean) {
    if (!pending) return
    if (accepted) openItem(pending.item)
    setPending(undefined)
    pending.resolve(accepted)
  }
  useLayoutEffect(() => {
    if (!pending) return
    const cancel = () => settle(false)
    window.addEventListener('cancelhandoff', cancel)
    return () => window.removeEventListener('cancelhandoff', cancel)
  }, [pending])
  useImperativeHandle(handle ?? null, () => ({
    open(item: Entry) {
      if (pending) return false
      if (busy || ((text || draft.image || draft.result) && (!item.historyID || !draft.result))) {
        return new Promise<boolean>(resolve => setPending({ item, resolve }))
      }
      openItem(item)
      return true
    },
  }))
  useLayoutEffect(() => {
    if (!panel && active) (original ? preview : input).current?.focus()
  }, [active, panel, original, conversion])
  useLayoutEffect(() => setFontPercent(defaultSize), [settings, actions])
  useLayoutEffect(() => {
    const defaults = { target: settings.target, source: 'auto' as const }
    if (translation) edit(defaults)
    else setDraft(current => ({ ...current, ...defaults }))
  }, [settings.target])
  useLayoutEffect(() => { if (panel) run() }, [])

  function swap() {
    edit({ source: target, target: opposite(target), ...(ready && { text: result, result: text }) })
  }
  function loadImage(file?: File) {
    if (recognition.paused) {
      capture.setError(pausedHint)
      return
    }
    action.stop()
    void capture.run(signal => conversionSource(signal, file), source => {
      setOriginal(true)
      edit({ text: source.text, image: source.image })
    })
  }
  function run(values: Partial<Pick<Draft, 'tone' | 'source' | 'target' | 'format'>> = {}) {
    const request = { text, source, target, tone, ...(conversion && { format }), ...values }
    edit({ ...request, actionID: id })
    if (!recipe || overLimit || (!original && !text.trim())) return
    const done = (result: string) => {
      const historyID = remember?.({ ...request, result, actionID: id, name: recipe.name })
      setDraft(current => ({ ...current, result, historyID }))
    }
    if (conversion && !original && alreadyStructured(text, request.format)) return done(text)
    void action.run({ id, ...request, ...(original && { image: original }) }, done)
  }

  const controls = id === 'rewrite' ? <Choice aria-label="语气" class="action-select" options={tones} value={tone}
    onChange={tone => panel || ready ? run({ tone }) : edit({ tone })} />
    : <strong>{recipe?.name ?? '未启用'}</strong>
  const language = <LanguageMenu value={target} onChange={next => {
    if (next === 'auto') return
    const change = { source: source === next ? opposite(next) : source, target: next }
    if (panel) run(change)
    else edit(change)
  }} />
  const submit = busy
    ? <button class="toe-primary" onClick={() => edit()}><Square size={12} fill="currentColor" />停止</button>
    : <button class="toe-primary" aria-keyshortcuts={ariaShortcut(shortcut)} disabled={!recipe || (!original && !text.trim()) || overLimit}
      onClick={() => run()}>{conversion ? '转换' : recipe?.name ?? '请选择动作'}{!panel && shortcut && <kbd>{shortcutLabel(shortcut)}</kbd>}</button>

  return <section class="toe-translator" hidden={!active} aria-label="工作台">
    {!panel && <div class="action-bar">
      <div role="group" aria-label="选择动作">
        {available.map(a => <button key={a.id} class="toe-text-button" aria-pressed={a.id === id}
          onClick={() => {
            if (a.outputMode === 'chat') { ask?.(text, a.id); return }
            if (id !== a.id) edit({ actionID: a.id, image: undefined })
            input.current?.focus()
          }}>{a.name}</button>)}
        {!available.length && <button class="toe-link" onClick={openActions}>在「设置 → 微动作」中启用工作台动作</button>}
      </div>
      <ModelButton settings={settings} open={openPreferences} />
    </div>}
    <div class="toe-editors" data-conversion={conversion} style={{ '--text-scale': fontPercent / 100 }}>
      <article class="toe-editor toe-input"
        onPaste={e => {
          const file = e.clipboardData?.files[0]
          if (conversion && !panel && file?.type.startsWith('image/')) { e.preventDefault(); loadImage(file) }
        }}
        onKeyDown={event => {
          if (event.isComposing || event.keyCode === 229) return
          if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.altKey
            && (event.target instanceof HTMLButtonElement || event.target instanceof HTMLSelectElement)) return
          if (shortcut && eventBinding(event) === shortcut) {
            event.preventDefault(); if (!busy && !event.repeat) run()
          } else if (event.key === 'Escape' && busy) edit()
        }}>
        {(!panel || conversion) && <header class="toe-editor-head">
          {conversion ? <Choice aria-label="转换格式" class="action-select" options={formats} value={format}
            onChange={format => panel || ready ? run({ format }) : edit({ format })} />
            : translation ? <LanguageMenu source value={source}
              onChange={next => edit({ source: next, target: next === target ? opposite(target) : target })} /> : controls}
          {image && <div class="diff-control" role="group" aria-label="转换来源">
            <button class="toe-text-button" aria-pressed={useOriginal} onClick={() => { setOriginal(true); action.stop() }}>原图</button>
            <button class="toe-text-button" aria-pressed={!useOriginal} onClick={() => { setOriginal(false); action.stop() }}>识别文字</button>
          </div>}
          {!panel && <IconButton label="清空原文" icon={X} disabled={!text && !image}
            onClick={() => { edit({ text: '', image: undefined }); input.current?.focus() }} />}
        </header>}
        {original && <img ref={preview} src={original} alt="待转写的原图" tabindex={0} class="conversion-image" />}
        <textarea ref={input} hidden={!!original} value={text} aria-label="原文" aria-invalid={overLimit} dir="auto"
          lang={translation && source !== 'auto' ? source : undefined}
          placeholder={translation ? '输入要翻译的文字…' : conversion && !panel && !recognition.paused ? '粘贴图片或文字，或点击下方“截图”框选区域…' : '粘贴或输入原文…'} spellcheck={false}
          autocapitalize="off" autocorrect="off" autocomplete="off"
          onInput={e => edit({ text: e.currentTarget.value })} />
        {!panel && <footer>
          {conversion && <button class="toe-text-button" disabled={!isNative || busy || recognition.paused}
            title={recognition.paused ? pausedHint : undefined} onClick={() => loadImage()}>
            <ScanLine size={16} />截图</button>}
          <span class={overLimit ? 'toe-count toe-danger' : 'toe-count'}>{original ? '本机读图' : text.length.toLocaleString() + ' / 8,000'}</span>
          {submit}
        </footer>}
      </article>
      {translation && !panel && <IconButton class="toe-icon toe-swap" label="交换语言" icon={ArrowLeftRight} onClick={swap} />}
      <article class="toe-editor toe-output" aria-label="处理结果" aria-busy={busy}>
        <header class="toe-editor-head">
          {converted ? <ConversionHeading value={converted} /> : translation ? language : panel && !conversion ? controls : <strong>结果</strong>}
          {diff && ready && <div class="diff-control">
            <button class="toe-text-button" aria-pressed={display === 'diff'}
              onClick={() => setDisplay(display === 'diff' ? 'result' : 'diff')}>改动对比</button>
            <button class="toe-text-button" onClick={() => { setDisplay(display === 'original' ? 'result' : 'original') }}>
              <Undo2 size={14} />{display === 'original' ? '恢复改写' : '还原原文'}</button>
          </div>}
        </header>
        {error || overLimit || (!recipe && !result) ? <div class="toe-result-message" role="alert">
          <CircleAlert size={22} /><p>{overLimit ? '原文超过 8,000 字符，请分段处理。' : error || '请重新选择已启用的动作。'}</p>
          {original && action.error && <p>请使用支持图片的本机模型，或切换到“识别文字”后再转换。</p>}
          {action.error && <button class="toe-link" onClick={() => openPreferences()}>查看模型设置</button>}
        </div> : converted ? <ConversionEditor value={converted} change={updateConversion} />
          : result ? <div class="toe-result" dir="auto" lang={translation ? target : undefined} tabindex={0}>
          {parts ? parts.map(({ kind, text }, i) => kind === 'add' ? <ins key={i}>{text}</ins>
            : kind === 'remove' ? <del key={i}>{text}</del> : text) : output}
        </div> : busy ? <div class="toe-result-message" role="status"><Spinner />正在处理…</div>
          : <div class="toe-placeholder">{conversion ? '公式可复制为 LaTeX，表格可粘贴到 Excel，图文混排可复制为 Markdown。'
            : translation ? '译文将在这里显示' : '结果将在这里显示'}</div>}
        <footer>
          {panel ? <><IconButton label="在工作台打开" icon={ArrowUpRight} disabled={busy}
            onClick={() => openWorkbench({ text, result, target, actionID: id, tone,
              ...(conversion && { format }), ...(revision && { revision }), ...(original && { image: original }) })} />
            {submit}</> : <TextSize value={fontPercent} onChange={setFontPercent} resetTo={defaultSize} />}
          {busy && result && <span class="toe-streaming" role="status"><Spinner /></span>}
          {ready && diff && <Remember example={output} scope={id === 'rewrite' && tone === 'email' ? 'email' : recipe.memoryScope} compact={!!panel} />}
          {ready && copy && <SaveButton clip={{ action: recipe?.name || draft.name || '摘录', source: text, result: output }} compact={!!panel} />}
          <CopyButton text={ready ? copy : ''} label={converted?.kind === 'formula' ? '复制 LaTeX'
            : converted?.kind === 'table' ? '复制表格' : converted?.kind === 'markdown' ? '复制 Markdown' : '复制'} />
        </footer>
      </article>
    </div>
    {action.dialog}
    {pending && <Dialog title="替换工作台内容？" close={() => settle(false)} confirm={() => settle(true)} submit="替换内容" destructive>
      <p>{busy ? '当前任务会停止。' : ''}打开{pending.item.historyID ? '这条记录' : '浮窗内容'}会替换工作台中的原文和结果。</p>
      <p>取消可保留当前内容{pending.item.historyID ? '。' : '，并返回浮窗。'}</p>
    </Dialog>}
  </section>
}
