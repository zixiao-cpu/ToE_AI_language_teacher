import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { execute, isMac, type Settings } from '../bridge'
import { device } from '../portable/device'
import { Dialog } from '../ui/Dialog'
import { useTask } from '../ui/hooks'
import type { ActionInput, MicroAction, Preview } from './types'

const roles = { system: '系统指令', user: '用户', assistant: '模型' }
const desktop = isMac || device === 'windows'

// Keep the clock in this small label. Hidden conversations only retain their
// start time, and the live region announces the new message once.
export function WaitingReply({ since, initial }: { since?: number; initial: string }) {
  const [now, setNow] = useState(0)
  useLayoutEffect(() => {
    if (since === undefined) return
    const tick = () => setNow(performance.now())
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [since])
  if (since === undefined || now - since < 10_000) return <>{initial}</>
  const seconds = Math.floor((now - since) / 1000)
  const duration = seconds < 60 ? seconds + ' 秒' : Math.floor(seconds / 60) + ' 分 ' + seconds % 60 + ' 秒'
  return <span>正在等待回复<span aria-hidden="true" class="reply-clock">，已等 {duration}</span>，可随时停止</span>
}

// Local display metadata only. Do not add this to an action or its history payload.
export function responseModel({ provider, channelID, channelName, baseURL, apiFormat, model }: Settings) {
  return {
    key: JSON.stringify([provider, channelID, baseURL, apiFormat, model]),
    label: [provider === 'cloud' ? '云端' : '本机', channelName, model || '自动选择'].filter(Boolean).join(' · '),
  }
}
export type ResponseModel = ReturnType<typeof responseModel>

export function useAction(settings: Settings, active: boolean, options: { actions?: MicroAction[]; localOnly?: boolean } = {}) {
  const { run, stop, busy, error, setError } = useTask()
  const [partial, setPartial] = useState('')
  const waiting = useRef<number>()
  const [pending, setPending] = useState<{ preview: Preview; settle: (ok: boolean) => void }>()
  // A preview depends on the exact configuration and the currently visible
  // conversation. A submitted request already owns its model and message snapshot.
  const previewing = useRef<AbortSignal>()
  useLayoutEffect(() => {
    function invalidate() {
      if (previewing.current && !previewing.current.aborted) stop()
    }
    if (!active || settings.provider !== 'cloud') return
    window.addEventListener('memorychange', invalidate)
    window.addEventListener('cancelhandoff', invalidate)
    return () => {
      window.removeEventListener('memorychange', invalidate)
      window.removeEventListener('cancelhandoff', invalidate)
      invalidate()
    }
  }, [active, settings, options.actions, options.localOnly, stop])

  function start(input: ActionInput, done: (result: string) => void) {
    setPartial('')
    return run(async signal => {
      waiting.current = desktop && settings.provider === 'local' ? performance.now() : undefined
      if (settings.provider === 'cloud') previewing.current = signal
      try {
        const update = (text: string) => {
          if (signal.aborted || (waiting.current !== undefined && !text.trim())) return
          waiting.current = undefined
          setPartial(text)
        }
        return await execute(settings, input, signal, update, preview => new Promise(resolve => {
          if (signal.aborted || previewing.current !== signal) return resolve(false)
          const cancel = () => settle(false)
          function settle(ok: boolean) {
            if (previewing.current !== signal) return
            previewing.current = undefined
            if (ok && desktop) waiting.current = performance.now()
            signal.removeEventListener('abort', cancel)
            setPending(undefined)
            resolve(ok)
          }
          signal.addEventListener('abort', cancel, { once: true })
          setPending({ preview, settle })
        }), !!options.localOnly)
      } finally {
        if (previewing.current === signal) previewing.current = undefined
      }
    }, done)
  }
  const preview = pending?.preview
  const dialog = pending && preview && active && <Dialog title="确认发送到云端" close={() => pending.settle(false)}
    confirm={() => pending.settle(true)} submit="确认发送" wide>
    <p>{settings.channelName && <><strong>{settings.channelName}</strong><br /></>}{preview.baseURL} · {preview.model}</p>
    <blockquote class="qa-preview">{preview.messages.map(({ role, content }) => roles[role] + '\n' + content).join('\n\n')}</blockquote>
  </Dialog>
  return { run: start, busy, error, setError, stop, partial: busy ? partial : '', dialog,
    waitingSince: active && busy ? waiting.current : undefined }
}
