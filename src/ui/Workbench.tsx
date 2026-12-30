import type { Ref } from 'preact'
import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { productName } from '../../package.json'
import { ArrowLeftRight, ArrowUpRight, CircleAlert, ScanLine, Square, Undo2, X } from 'lucide-preact'
import { closePanel, conversionSource, isMac, openWorkbench, type Recognition, type Settings, type ShowEvent } from '../bridge'
import { ariaShortcut, defaults, eventBinding, shortcutLabel } from '../shortcuts'
import { SaveButton } from '../vault/SaveButton'
import { Remember } from '../actions/Memory'
import { validPassage, type Passage } from '../ask/conversation'
import { passageKey, Passages, usePassages } from '../ask/Passages'
import { changes } from '../actions/diff'
import { alreadyStructured, convert, formats, markdown, spreadsheet, type Conversion } from '../actions/conversion'
import { ConversionEditor, ConversionHeading } from '../actions/ConversionEditor'
import { tones, type MicroAction } from '../actions/types'
import { responseModel, useAction, WaitingReply, type ResponseModel } from '../actions/useAction'
import { useEscape, useTask } from './hooks'
import { Dialog } from './Dialog'
import { FirstRun } from './FirstRun'
import { Choice, CopyButton, IconButton, LanguageMenu, ModelButton, Spinner, TextSize, type OpenModels, type Target, type WorkItem } from './common'

type Entry = WorkItem & { historyID?: number; image?: string; generatedBy?: ResponseModel }
type Draft = Omit<Entry, 'name'> & { name?: string }
type PageResult = Pick<Draft, 'result' | 'historyID' | 'revision' | 'generatedBy'>
export type WorkbenchHandle = { open: (item: Entry, beforeOpen?: () => Promise<void>) => boolean | Promise<boolean> }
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
  const { actionID: selected, text: full, source, target, tone, format = 'auto', revision } = draft
  const passages = usePassages(full)
  const results = useRef(new Map<string, PageResult>())
  const [display, setDisplay] = useState<'diff' | 'result' | 'original'>('diff')
  const [useOriginal, setOriginal] = useState(true)
  const [pending, setPending] = useState<{ item: Entry; resolve: (accepted: boolean) => void }>()
  const opening = useRef(false)
  const [replacing, setReplacing] = useState<{ file?: File; clear?: boolean }>()
  const defaultSize = settings.fontPercent ?? 100
  const [fontPercent, setFontPercent] = useState(defaultSize)
  const input = useRef<HTMLTextAreaElement>(null)
  const preview = useRef<HTMLImageElement>(null)
  const action = useAction(settings, active, { actions })
  const capture = useTask()
  const busy = action.busy || capture.busy
  const error = action.error || capture.error
  const result = busy ? action.partial : draft.result
  const chosen = responseModel(settings)
  const previousModel = draft.generatedBy?.key !== chosen.key ? draft.generatedBy?.label : undefined
  useEscape(panel && active ? closePanel : undefined)
  const available = actions.filter(a => (panel || a.id !== 'ask') && a.enabled && a.triggers.includes(panel?.trigger ?? 'workbench'))
  const id = !panel && !result && !available.some(a => a.id === selected)
    ? available.find(a => a.outputMode !== 'chat')?.id ?? selected : selected
  const recipe = available.find(a => a.id === id)
  const translation = id === 'translate'
  const conversion = id === 'ocr'
  const image = conversion && settings.provider === 'local' ? draft.image : undefined
  const original = useOriginal && image
  const unavailableImage = conversion && !!draft.image && settings.provider === 'cloud' && !full.trim()
  const text = original ? full : passages.text
  const diff = recipe?.outputMode === 'diff'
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
    if (values.text !== undefined) passages.choose()
    if (values.text !== undefined || (values.actionID && values.actionID !== selected) ||
      (values.source && values.source !== source) || (values.target && values.target !== target) ||
      (values.format && values.format !== format) || (values.tone && values.tone !== tone)) results.current.clear()
    setDisplay('diff')
    setDraft(current => ({ ...current, result: '', revision: undefined, historyID: undefined, generatedBy: undefined, ...values }))
  }
  function changePassage(range: Passage, edited: string) {
    if (busy) return
    if (edited === full) {
      if (ready) results.current.set(passageKey(passages.range), {
        result, historyID: draft.historyID, revision, generatedBy: draft.generatedBy,
      })
      edit(results.current.get(passageKey(range)))
      results.current.delete(passageKey(range))
    } else edit({ text: edited })
    passages.choose(range, edited)
    if (input.current) input.current.scrollTop = 0
  }
  function updateConversion(value: Conversion) {
    setDraft(current => ({ ...current, revision: value }))
    if (draft.historyID) revise?.(draft.historyID, value)
  }
  function openItem(item: Entry) {
    // Only the live editor retains the original image.
    const { image, passage, ...snapshot } = item
    const selectedRange = passage && validPassage(item.text, passage) ? passage : undefined
    const entry = selectedRange ? { ...snapshot, passage: selectedRange } : snapshot
    const historyID = item.historyID ?? (item.result ? remember?.(entry) : undefined)
    results.current.clear()
    passages.choose(selectedRange, item.text)
    action.stop()
    capture.stop()
    setDisplay('diff')
    setOriginal(true)
    setDraft({ ...snapshot, historyID, image })
  }
  function settle(accepted: boolean) {
    if (!pending) return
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
    open(item: Entry, beforeOpen?: () => Promise<void>) {
      if (opening.current || pending || replacing) return false
      const replace = busy || passages.long || ((full || draft.image || draft.result) && (!item.historyID || !draft.result))
      if (!replace && !beforeOpen) { openItem(item); return true }

      // The local model selection writes preferences. Wait for consent first,
      // and keep the existing draft intact if that write fails.
      opening.current = true
      const decision = replace
        ? new Promise<boolean>(resolve => setPending({ item, resolve }))
        : Promise.resolve(true)
      return decision.then(async accepted => {
        if (!accepted) return false
        if (beforeOpen) await beforeOpen()
        openItem(item)
        return true
      }).finally(() => { opening.current = false })
    },
  }))
  useLayoutEffect(() => {
    if (panel || !active || pending || replacing || matchMedia('(pointer: coarse)').matches) return
    const editor = (original ? preview : input).current
    editor?.focus()
    // Handing off a selection can close two nested dialogs in successive
    // renders. Restore keyboard input only if no other control owns focus.
    if (document.activeElement !== editor) {
      const frame = requestAnimationFrame(() => {
        if (document.activeElement === document.body && !document.querySelector('dialog[open]')) editor?.focus()
      })
      return () => cancelAnimationFrame(frame)
    }
  }, [active, panel, original, conversion, pending, replacing])
  useLayoutEffect(() => setFontPercent(defaultSize), [settings, actions])
  useLayoutEffect(() => {
    const defaults = { target: settings.target, source: 'auto' as const }
    if (!translation) setDraft(current => ({ ...current, ...defaults }))
    else if (!busy) edit(defaults)
  }, [settings.target])
  useLayoutEffect(() => { if (panel && (!passages.long || original)) run() }, [])

  function swap() {
    edit({ source: target, target: opposite(target), ...(ready && !passages.long && { text: result, result: text }) })
  }
  function loadImage(file?: File, accepted = false) {
    if (recognition.paused) {
      capture.setError(pausedHint)
      return
    }
    if (passages.long && !accepted) { setReplacing({ file }); return }
    action.stop()
    void capture.run(signal => conversionSource(signal, file), source => {
      setOriginal(true)
      edit({ text: source.text, image: source.image })
    })
  }
  function run(values: Partial<Pick<Draft, 'tone' | 'source' | 'target' | 'format'>> = {}) {
    const parameters = { source, target, tone, ...(conversion && { format }), ...values }
    const request = { text: original && passages.long ? '' : text, ...parameters }
    if (!recipe || (!original && !text.trim())) return
    const structured = conversion && !original && alreadyStructured(text, request.format)
    const generatedBy = structured ? undefined : chosen
    edit({ ...parameters, actionID: id, generatedBy })
    const done = (result: string) => {
      const snapshot = { ...request, result, actionID: id, name: recipe.name, generatedBy }
      // Only the selected range is sent. Keep the complete source in local
      // session history so restoring one result does not discard its context.
      const historyID = remember?.(passages.long && !original ? { ...snapshot, text: full, passage: passages.range } : snapshot)
      setDraft(current => ({ ...current, result, historyID }))
    }
    if (structured) return done(text)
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
    : <button class="toe-primary" aria-keyshortcuts={ariaShortcut(shortcut)} disabled={!recipe || (!original && !text.trim())}
      onClick={() => run()}>{conversion ? '转换' : recipe?.name ?? '请选择动作'}{!panel && shortcut && <kbd>{shortcutLabel(shortcut)}</kbd>}</button>

  return <section class="toe-translator" hidden={!active} aria-label="工作台">
    {!panel && <div class="action-bar">
      <div role="group" aria-label="选择动作">
        {available.map(a => <button key={a.id} class="toe-text-button" aria-pressed={a.id === id}
          onClick={() => {
            if (a.outputMode === 'chat') { ask?.(full, a.id); return }
            if (id !== a.id) edit({ actionID: a.id, image: undefined })
            if (!matchMedia('(pointer: coarse)').matches) input.current?.focus()
          }}>{a.name}</button>)}
        {!available.length && <button class="toe-link" onClick={openActions}>在「设置 → 微动作」中启用工作台动作</button>}
      </div>
      <ModelButton settings={settings} open={openPreferences} />
    </div>}
    <div class="toe-editors" data-conversion={conversion} data-segmented={!original && passages.long}
      style={{ '--text-scale': fontPercent / 100 }}>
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
            <button class="toe-text-button" aria-pressed={!useOriginal} onClick={() => { setOriginal(false); action.stop() }}>{isMac ? '识别文字' : '输入文字'}</button>
          </div>}
          {!panel && <IconButton label="清空原文" icon={X} disabled={!full && !draft.image}
            onClick={() => {
              if (passages.long) return setReplacing({ clear: true })
              edit({ text: '', image: undefined }); input.current?.focus()
            }} />}
        </header>}
        {original && <img ref={preview} src={original} alt="待转写的原图" tabindex={0} class="conversion-image" />}
        {!original && passages.long && <Passages source={passages} busy={busy} change={changePassage}
          hasResult={p => passageKey(p) === passageKey(passages.range) ? ready : results.current.has(passageKey(p))} />}
        <textarea ref={input} hidden={!!original} value={text} aria-label="原文" readOnly={passages.long} dir="auto"
          lang={translation && source !== 'auto' ? source : undefined}
          placeholder={translation ? '输入要翻译的文字…' : conversion && !panel && !recognition.paused
            ? isMac ? '粘贴图片或文字，或点击下方“截图”框选区域…' : '粘贴或输入文字，也可选择图片交给本机模型…'
            : '粘贴或输入原文…'} spellcheck={false}
          autocapitalize="off" autocorrect="off" autocomplete="off"
          onInput={e => {
            // Chromium can deliver several input events for one multiline
            // insertion. After paging, the control holds just a preview.
            if (!e.currentTarget.readOnly) edit({ text: e.currentTarget.value })
          }} />
        {!panel && <footer>
          {conversion && <button class="toe-text-button" disabled={busy || recognition.paused}
            title={recognition.paused ? pausedHint : undefined} onClick={() => loadImage()}>
            <ScanLine size={16} />{isMac ? '截图' : '选择图片'}</button>}
          <span class="toe-count">{original ? '本机读图' : text.length.toLocaleString() + ' / 8,000'}</span>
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
        {previousModel && (action.busy || ready) && <small class="previous-model" title={previousModel}>
          {action.busy ? '本次请求' : '结果来自'} · {previousModel}
        </small>}
        {error || (unavailableImage && !result && !busy) || (!recipe && !result) ? <div class="toe-result-message" role="alert">
          <CircleAlert size={22} /><p>{error || (unavailableImage ? '原图仅供本机模型使用。请切换到本机视觉模型，或输入文字。' : '请重新选择已启用的动作。')}</p>
          {original && action.error && <p>请使用支持图片的本机模型，或切换到“{isMac ? '识别文字' : '输入文字'}”后再转换。</p>}
          {(action.error || unavailableImage) && <button class="toe-link" onClick={() => openPreferences()}>查看模型设置</button>}
        </div> : converted ? <ConversionEditor value={converted} change={updateConversion} />
          : result ? <div class="toe-result" dir="auto" lang={translation ? target : undefined} tabindex={0}>
          {parts ? parts.map(({ kind, text }, i) => kind === 'add' ? <ins key={i}>{text}</ins>
            : kind === 'remove' ? <del key={i}>{text}</del> : text) : output}
        </div> : busy ? <div class="toe-result-message" role="status">
          <Spinner /><WaitingReply since={action.waitingSince} initial="正在处理…" />
        </div>
          : translation && !panel && !text && !image ? <FirstRun settings={settings} openModels={openPreferences} />
          : <div class="toe-placeholder">{conversion ? '公式可复制为 LaTeX，表格可粘贴到 Excel，图文混排可复制为 Markdown。'
            : translation ? '译文将在这里显示' : '结果将在这里显示'}</div>}
        <footer>
          {panel ? <><IconButton label="在工作台打开" icon={ArrowUpRight} disabled={busy}
            onClick={() => openWorkbench({ text: full, result, target, actionID: id, tone,
              ...(passages.long && !original && { passage: passages.range }),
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
      <p>{busy ? '当前任务会停止。' : ''}打开{pending.item.historyID ? '这条记录' : isMac ? '浮窗内容' : '分享的内容'}会替换工作台中的{passages.long ? '全部原文和各段结果' : '原文和结果'}。</p>
      <p>取消可保留当前内容{pending.item.historyID || !isMac ? '。' : '，并返回浮窗。'}</p>
    </Dialog>}
    {replacing && <Dialog title={replacing.clear ? '清空全文？' : '替换全文？'} close={() => setReplacing(undefined)}
      confirm={() => {
        setReplacing(undefined)
        if (replacing.clear) edit({ text: '', image: undefined })
        else loadImage(replacing.file, true)
      }} submit={replacing.clear ? '清空全文' : '继续'} destructive>
      <p>这会替换全部 {full.length.toLocaleString()} 个字符和当前各段的处理结果。</p>
    </Dialog>}
  </section>
}
