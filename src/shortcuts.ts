import catalog from '../native/Resources/Shortcuts.json' with { type: 'json' }

export const defaults = catalog.defaults
export type ShortcutID = keyof typeof defaults
export type Shortcuts = Partial<typeof defaults>
export const shortcutNames: Record<ShortcutID, string> = {
  run: '执行动作', selection: '划词动作', capture: '截图取文', toggle: '开启或关闭识别',
}
const ids = Object.keys(defaults) as ShortcutID[]
const labels: Record<string, string> = catalog.labels

export function sameShortcuts(a?: Shortcuts, b?: Shortcuts) {
  return ids.every(id => (a?.[id] ?? defaults[id]) === (b?.[id] ?? defaults[id]))
}

const keyName = (code: string) => code.replace(/^(Key|Digit)/, '')
export function shortcutLabel(binding: string) {
  if (!binding) return ''
  if (binding === 'Control+Enter' && typeof navigator !== 'undefined' && !/Mac/.test(navigator.platform)) return 'Ctrl + Enter'
  const flags = binding.split('+')
  const code = flags.pop()!
  return [flags.map(flag => labels[flag]).join(''), labels[code] ?? keyName(code)].filter(Boolean).join(' ')
}

export function ariaShortcut(binding: string) {
  if (!binding) return undefined
  const parts = binding.split('+')
  const code = parts.pop()!
  const label = labels[code]
  const key = label && /^[ -~]$/.test(label) ? label : keyName(code)
  return [...parts, key].join('+')
}

// Use physical codes even when Option or an input method changes event.key.
export function eventBinding(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || ['Control', 'Alt', 'Shift', 'Meta', 'CapsLock', 'Fn'].includes(event.key)) return ''
  const code = event.code || (/^[a-z]$/i.test(event.key) ? 'Key' + event.key.toUpperCase()
    : /^\d$/.test(event.key) ? 'Digit' + event.key : event.key)
  if (code === 'Escape') return 'Escape'
  return [event.ctrlKey && 'Control', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && 'Meta',
    code === 'NumpadEnter' ? 'Enter' : code].filter(Boolean).join('+')
}

export function shortcutError(id: ShortcutID, binding: string, current: typeof defaults) {
  if (!binding) return
  const flags = binding.split('+')
  const code = flags.pop()!
  if (!Object.hasOwn(catalog.keyCodes, code)) return '这个按键暂不支持，请换一个。'
  if (!code.startsWith('F') && !(id === 'run' && code === 'Enter') && !flags.some(flag => flag !== 'Shift')) {
    return '请搭配 ⌘、⌥ 或 ⌃，也可以单独使用功能键。'
  }
  if (catalog.reserved.includes(binding)) return '这是系统或编辑快捷键，请换一个组合键。'
  const other = ids.find(key => key !== id && current[key] === binding)
  if (other) return `${shortcutLabel(binding)} 已用于“${shortcutNames[other]}”，请换一个组合键。`
}
