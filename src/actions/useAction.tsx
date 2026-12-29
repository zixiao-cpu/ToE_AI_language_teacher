import { useLayoutEffect, useState } from 'preact/hooks'
import { execute, type Settings } from '../bridge'
import { Dialog } from '../ui/Dialog'
import { useTask } from '../ui/hooks'
import type { ActionInput, MicroAction, Preview } from './types'

const roles = { system: '系统指令', user: '用户', assistant: '模型' }

export function useAction(settings: Settings, active: boolean, options: { actions?: MicroAction[]; localOnly?: boolean } = {}) {
  const { run, stop, busy, error, setError } = useTask()
  const [partial, setPartial] = useState('')
  const [pending, setPending] = useState<{ preview: Preview; settle: (ok: boolean) => void }>()
  useLayoutEffect(stop, [settings.provider, settings.baseURL, settings.channelID, settings.apiFormat,
    settings.model, settings.hasKey, options.actions, stop])
  useLayoutEffect(() => {
    if (!active) pending?.settle(false)
  }, [active, pending])

  function start(input: ActionInput, done: (result: string) => void) {
    setPartial('')
    return run(signal => execute(settings, input, signal, setPartial, preview => new Promise(resolve => {
      const cancel = () => settle(false)
      function settle(ok: boolean) {
        signal.removeEventListener('abort', cancel)
        setPending(undefined)
        resolve(ok)
      }
      signal.addEventListener('abort', cancel, { once: true })
      setPending({ preview, settle })
    }), !!options.localOnly), done)
  }
  const preview = pending?.preview
  const dialog = pending && preview && active && <Dialog title="确认发送到云端" close={() => pending.settle(false)}
    confirm={() => pending.settle(true)} submit="确认发送" wide>
    <p>{settings.channelName && <><strong>{settings.channelName}</strong><br /></>}{preview.baseURL} · {preview.model}</p>
    <blockquote class="qa-preview">{preview.messages.map(({ role, content }) => roles[role] + '\n' + content).join('\n\n')}</blockquote>
  </Dialog>
  return { run: start, busy, error, setError, stop, partial: busy ? partial : '', dialog }
}
