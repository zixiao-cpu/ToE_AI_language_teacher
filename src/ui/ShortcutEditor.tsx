import { useLayoutEffect, useState } from 'preact/hooks'
import { setShortcutRecording, type Recognition } from '../bridge'
import { defaults, eventBinding, shortcutError, shortcutLabel, shortcutNames, type ShortcutID, type Shortcuts } from '../shortcuts'

type Props = { value?: Shortcuts; change: (value: Shortcuts) => void; recognition: Recognition }

export default function ShortcutEditor({ value, change, recognition }: Props) {
  const [recording, setRecording] = useState<ShortcutID>()
  const [error, setError] = useState('')
  const bindings = { ...defaults, ...value }

  useLayoutEffect(() => {
    if (!recording) return
    const cancel = () => setRecording(undefined)
    function accept(binding: string) {
      if (!binding || !recording) return
      if (binding === 'Escape' || binding === 'Tab' || binding === 'Shift+Tab') return cancel()
      if (binding === 'Backspace' || binding === 'Delete') binding = ''
      const reason = shortcutError(recording, binding, bindings)
      if (reason) return setError(reason)
      const next = { ...value, [recording]: binding }
      if (binding === defaults[recording]) delete next[recording]
      change(next)
      cancel()
    }
    const nativeKey = (event: Event) => accept((event as CustomEvent<string>).detail)
    function key(event: KeyboardEvent) {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (!event.repeat) accept(eventBinding(event))
    }
    window.addEventListener('keydown', key, true)
    window.addEventListener('shortcutrecorded', nativeKey)
    window.addEventListener('blur', cancel)
    setShortcutRecording(true)
    return () => {
      setShortcutRecording(false)
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('shortcutrecorded', nativeKey)
      window.removeEventListener('blur', cancel)
    }
  }, [recording])

  function row(id: ShortcutID) {
    const name = shortcutNames[id]
    const label = shortcutLabel(bindings[id])
    const active = recording === id
    const warning = active ? error : recognition.conflicts.includes(label) ? '快捷键被占用，请换一个组合键。' : ''
    return <div class="toe-setting-row" key={id}>
      <div>{name}
        {id === 'toggle' && <small role="status">划词和截图{recognition.paused ? '已关闭' : '已开启'}</small>}
        {warning && <p class="toe-danger" role="alert">{warning}</p>}
      </div>
      <button type="button" class="toe-shortcut" data-shortcut={id} aria-pressed={active}
        aria-label={`${name}快捷键，${active ? '请按组合键' : label || '未设置'}`} aria-describedby="shortcut-help"
        onClick={e => {
          e.currentTarget.focus()
          setError('')
          setRecording(active ? undefined : id)
        }} onBlur={() => { if (active) setRecording(undefined) }}>
        {active ? '请按组合键…' : label ? <kbd>{label}</kbd> : '未设置'}
      </button>
    </div>
  }

  return <section class="toe-shortcuts">
    <h2>快捷键
      <small id="shortcut-help">点击按键修改，Esc 取消，Delete 清除</small>
      <button type="button" class="toe-link" onClick={() => change({})}>恢复默认</button>
    </h2>
    {row('run')}{row('selection')}{row('capture')}{row('toggle')}
  </section>
}
