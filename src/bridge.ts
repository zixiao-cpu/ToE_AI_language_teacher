// Only this module knows about WKWebView. Keep the UI host-independent.
export type Language = 'auto' | 'zh' | 'en'
type Target = Exclude<Language, 'auto'>
export type Settings = {
  provider: 'local' | 'cloud'
  baseURL: string
  model: string
  hasKey: boolean
  selectionMode: 'button' | 'auto' | 'shortcut'
  target: Target
}
export type Draft = Settings & { apiKey?: string }
export type Permissions = { accessibility: boolean; screenCapture: boolean }
type ShowEvent = { page: 'translate' | 'settings'; text?: string; result?: string; target?: Target }
type Reply = {
  id: number; value?: unknown; error?: string; cancelled?: boolean
  partial?: string; show?: ShowEvent
}
type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; partial?: (text: string) => void }
declare global {
  interface Window {
    webkit?: { messageHandlers?: { toe?: { postMessage: (message: object) => void } } }
    toeReceive: (message: Reply) => void
  }
}
const host = window.webkit?.messageHandlers?.toe
export const isNative = !!host
export const shortcuts = { selection: '⌥ D', capture: '⌥ S' }
const inflight = new Map<number, Pending>()
let nextID = 0
let listener: ((event: ShowEvent) => void) | undefined
let queued: ShowEvent | undefined

const aborted = () => new DOMException('已取消', 'AbortError')
window.toeReceive = ({ id, partial, error, cancelled, show, value }) => {
  if (show) {
    if (listener) listener(show)
    else queued = show
    return
  }
  const handler = inflight.get(id)
  if (!handler) return
  if (partial !== undefined) {
    handler.partial?.(partial)
    return
  }
  inflight.delete(id)
  if (cancelled) handler.reject(aborted())
  else if (error) handler.reject(new Error(error))
  else handler.resolve(value)
}

export function onShow(callback: (event: ShowEvent) => void) {
  listener = callback
  if (queued) { listener(queued); queued = undefined }
  return () => { if (listener === callback) listener = undefined }
}

// Browser preview supports visual development without model requests or secrets.
let preview: Settings = {
  provider: 'local', baseURL: 'http://127.0.0.1:1234/v1', model: '', hasKey: false,
  selectionMode: 'button', target: 'zh',
}
async function call<T>(
  action: string, payload: object = {}, signal?: AbortSignal, partial?: Pending['partial'],
): Promise<T> {
  if (!host) throw new Error('当前为网页预览，请在 ToE 桌面应用中使用此功能。')
  if (signal?.aborted) throw aborted()
  const id = ++nextID
  const cancel = () => {
    inflight.get(id)?.reject(aborted())
    inflight.delete(id)
    host.postMessage({ id, action: 'cancel' })
  }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    return await new Promise<T>((resolve, reject) => {
      inflight.set(id, { resolve: v => resolve(v as T), reject, partial })
      host.postMessage({ id, action, payload })
    })
  } finally {
    inflight.delete(id)
    signal?.removeEventListener('abort', cancel)
  }
}

const previews: Record<Settings['provider'], Settings> = {
  local: preview,
  cloud: { ...preview, provider: 'cloud', baseURL: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
}
export async function getSettings(provider?: Settings['provider']) {
  if (host) return call<Settings>('getSettings', provider ? { provider } : {})
  return { ...previews[provider ?? preview.provider], selectionMode: preview.selectionMode, target: preview.target }
}
export async function saveSettings(draft: Draft): Promise<Settings> {
  if (host) return call('saveSettings', draft)
  const { apiKey: _, ...settings } = draft
  preview = { ...settings, hasKey: false }
  previews[preview.provider] = preview
  return { ...preview }
}
export const listModels = (draft: Draft) => call<string[]>('listModels', draft)
export const testConnection = (draft: Draft) => call<string>('testConnection', draft)
export async function getPermissions(): Promise<Permissions> {
  return host ? call('getPermissions') : { accessibility: false, screenCapture: false }
}
export const requestPermission = (kind: keyof Permissions) => call<Permissions>('requestPermission', { kind })
export const capture = () => call<string>('capture')
export const translate = (
  text: string, source: Language, target: Target, signal: AbortSignal, onPartial?: Pending['partial'],
) => call<string>('translate', { text, source, target }, signal, onPartial)
export const copyText = (text: string) => host ? call<void>('copy', { text }) : navigator.clipboard.writeText(text)
export const pasteText = () => host ? call<string>('paste') : navigator.clipboard.readText()
