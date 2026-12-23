import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowLeftRight, Check, CircleAlert, ClipboardPaste, Cloud, Copy, MousePointer2,
  ScanLine, ShieldCheck, Square, X,
} from 'lucide-react'
import {
  capture, copyText, isNative, pasteText, shortcuts, translate,
  type Language, type Permissions, type Settings,
} from '../bridge'
import {
  EmptyTranslation, LanguageMenu, messageFor, Spinner, type Target, type Translation,
} from './common'

type Props = {
  active: boolean
  settings: Settings
  permissions?: Permissions
  entry?: Translation
  openPreferences: () => void
  remember: (item: Translation) => void
}
type Task = 'paste' | 'capture' | 'translate'
const limit = 8000
const opposite = (language: Target): Target => language === 'zh' ? 'en' : 'zh'

export default function Translator({
  active, settings, permissions, entry, openPreferences, remember,
}: Props) {
  const [text, setText] = useState('')
  const [source, setSource] = useState<Language>('auto')
  const [target, setTarget] = useState<Target>(settings.target)
  const [result, setResult] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<Task | null>(null)
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle')
  const input = useRef<HTMLTextAreaElement>(null)
  const current = useRef<AbortController | null>(null)
  const defaultTarget = useRef(settings.target)
  const overLimit = text.length > limit
  const canTranslate = !overLimit && !!text.trim()
  const local = settings.provider === 'local'

  function stop() {
    current.current?.abort()
    current.current = null
    setBusy(null)
  }

  function clearOutput() {
    stop()
    setResult('')
    setError('')
    setCopyStatus('idle')
  }

  useEffect(() => () => current.current?.abort(), [])
  useEffect(() => {
    if (active) input.current?.focus()
  }, [active])
  useEffect(() => {
    if (current.current) clearOutput()
    setError('')
  }, [settings])
  useEffect(() => {
    if (settings.target === defaultTarget.current) return
    defaultTarget.current = settings.target
    clearOutput()
    setTarget(settings.target)
    setSource('auto')
  }, [settings.target])
  useLayoutEffect(() => {
    if (!entry) return
    clearOutput()
    setText(entry.text)
    setSource(entry.source)
    setTarget(entry.target)
    setResult(entry.result)
  }, [entry])

  function swap() {
    const translated = busy || error || overLimit ? '' : result
    clearOutput()
    setSource(target)
    setTarget(opposite(target))
    if (translated) {
      setText(translated)
      setResult(text)
    }
  }

  // Ignore stale OCR, paste and stream callbacks after a new selection or an edit.
  async function run(task: Task) {
    if (current.current) return
    const controller = new AbortController()
    const { signal } = controller
    current.current = controller
    setBusy(task)
    setError('')
    try {
      const next = task === 'capture' ? await capture() : task === 'paste' ? await pasteText() : text
      if (signal.aborted) return
      if (!next.trim()) {
        throw new Error(task === 'paste' ? '剪贴板里没有可粘贴的文字。' : '没有识别到文字，请重新框选。')
      }
      setText(next)
      setResult('')
      setCopyStatus('idle')
      if (task === 'paste' || next.length > limit) {
        input.current?.focus()
        return
      }
      setBusy('translate')
      const response = await translate(next, source, target, signal, partial => {
        if (!signal.aborted) setResult(partial)
      })
      if (signal.aborted) return
      if (!response.trim()) throw new Error('模型没有返回译文。请确认翻译服务及模型配置。')
      setResult(response)
      remember({ source, target, text: next, result: response })
    } catch (failure) {
      if (!signal.aborted && !(failure instanceof Error && failure.name === 'AbortError')) {
        setError(messageFor(failure))
      }
    } finally {
      if (current.current === controller) {
        current.current = null
        setBusy(null)
      }
    }
  }

  async function copy() {
    try {
      await copyText(result)
      setCopyStatus('copied')
    } catch {
      setCopyStatus('failed')
    }
  }

  useEffect(() => {
    if (copyStatus === 'idle') return
    const timer = window.setTimeout(() => setCopyStatus('idle'), 2200)
    return () => window.clearTimeout(timer)
  }, [copyStatus])

  return (
    <section className="toe-translator" hidden={!active} aria-label="文本翻译">
      <div className="toe-tools">
        <LanguageMenu source value={source} onChange={language => {
          clearOutput()
          if (language === target) setTarget(opposite(target))
          setSource(language)
        }} />
        <button className="toe-icon" title="交换语言" aria-label="交换语言" onClick={swap}>
          <ArrowLeftRight size={18} />
        </button>
        <LanguageMenu value={target} onChange={language => {
          if (language === 'auto') return
          clearOutput()
          if (source === language) setSource(opposite(language))
          setTarget(language)
        }} />
        <button
          className="toe-outlined toe-screenshot" disabled={!isNative || !!busy}
          title={!isNative ? '请在桌面应用中截图翻译' : '框选屏幕上的文字并翻译'}
          onClick={() => run('capture')}
        >
          {busy === 'capture' ? <Spinner /> : <ScanLine size={17} />}
          {busy === 'capture' ? '正在识别' : '截图翻译'}<kbd>{shortcuts.capture}</kbd>
        </button>
      </div>
      <div className="toe-editors">
        <article className="toe-editor toe-input">
          <div className="toe-text-wrap">
            <textarea
              ref={input} value={text} aria-label="原文" aria-invalid={overLimit}
              placeholder="输入或粘贴需要翻译的内容…" spellCheck={false}
              autoCapitalize="off" autoCorrect="off" autoComplete="off"
              onChange={event => { clearOutput(); setText(event.target.value) }}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return
                if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault()
                  if (canTranslate) void run('translate')
                } else if (event.key === 'Escape' && busy === 'translate') {
                  clearOutput()
                }
              }}
            />
            {text && (
              <button
                className="toe-icon toe-clear" title="清空原文" aria-label="清空原文"
                onClick={() => { clearOutput(); setText(''); input.current?.focus() }}
              >
                <X size={15} />
              </button>
            )}
          </div>
          <footer>
            <button
              className="toe-text-button" onClick={() => run('paste')} disabled={!!busy}
              title="将原文替换为剪贴板内容"
            >
              {busy === 'paste' ? <Spinner /> : <ClipboardPaste size={16} />}粘贴
            </button>
            <span className={overLimit ? 'toe-count toe-danger' : 'toe-count'}>
              {text.length.toLocaleString()} / 8,000
            </span>
            {busy === 'translate' ? (
              <button className="toe-primary" onClick={clearOutput}>
                <Square size={13} fill="currentColor" />停止
              </button>
            ) : (
              <button
                aria-label="翻译原文" aria-keyshortcuts="Meta+Enter" className="toe-primary"
                disabled={!!busy || !canTranslate} onClick={() => run('translate')}
              >
                翻译<kbd>⌘ ↵</kbd>
              </button>
            )}
          </footer>
        </article>

        <article className="toe-editor toe-output" aria-label="翻译结果" aria-busy={busy === 'translate'}>
          {error || overLimit ? (
            <div className="toe-result-message" role="alert">
              <CircleAlert size={26} />
              <p>{overLimit ? '原文超过 8,000 字符，请分段翻译。' : error}</p>
              {!overLimit && <button className="toe-link" onClick={openPreferences}>查看设置</button>}
            </div>
          ) : result ? (
            <div className="toe-result" lang={target} tabIndex={0}>{result}</div>
          ) : busy === 'translate' ? (
            <div className="toe-result-message" role="status"><Spinner />正在翻译…</div>
          ) : (
            <div className="toe-result-message">
              <EmptyTranslation />
              <span>译文将在这里显示</span>
            </div>
          )}
          <footer>
            {busy === 'translate' && result && <span className="toe-streaming"><Spinner />正在翻译</span>}
            <button
              className="toe-text-button toe-copy" title="复制译文" onClick={copy}
              disabled={!!busy || !result || !!error || overLimit}
            >
              {copyStatus === 'copied' ? <Check size={16} /> : <Copy size={16} />}
              <span role="status">
                {copyStatus === 'copied' ? '已复制' : copyStatus === 'failed' ? '复制失败，请手动复制' : '复制译文'}
              </span>
            </button>
          </footer>
        </article>
      </div>
      <div className="toe-status">
        <span>
          {local ? <ShieldCheck size={15} /> : <Cloud size={15} />}
          {local ? '文字仅发送到本机服务' : '原文将发送至你选择的云端服务'}
        </span>
        <button className="toe-link" onClick={openPreferences}>
          <MousePointer2 size={15} />
          {isNative && permissions && !permissions.accessibility ? '设置划词权限' : '划词翻译'}
          <kbd>{shortcuts.selection}</kbd>
        </button>
      </div>
    </section>
  )
}
