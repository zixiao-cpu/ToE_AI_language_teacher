// The two embedded clients only accept messages from their bundled main frame.
// Credentials are write-only. No JS command reads files by path or evaluates code.
interface Port { postMessage: (value: string) => void }
interface WebView extends Port { addEventListener(type: 'message', callback: (event: MessageEvent) => void): void }
export type Incoming = { type: 'text'; text: string } | { type: 'image'; image: string }
export type ResponseHead = { status: number; contentType: string; templateError?: boolean }
type EventPart = { head: ResponseHead } | { chunk: string }
type Waiter = { receive: (event: EventPart | { error: string } | { value: unknown }) => void }
declare global {
  interface Window {
    SnugNative?: Port
    snugNativeEvent?: (event: unknown) => void
    snugBack?: () => boolean
  }
}

const windows = (window as Window & { chrome?: { webview?: WebView } }).chrome?.webview
const android = window.SnugNative
const port = android ?? windows
export const device = android ? 'android' : windows ? 'windows' : 'web'
export const embedded = !!port
const waiting = new Map<number, Waiter>()
let sequence = 0
let incoming: ((event: Incoming) => void) | undefined

function receive(data: unknown) {
  if (typeof data === 'string') {
    try { data = JSON.parse(data) } catch { return }
  }
  if (!data || typeof data !== 'object') return
  if ('id' in data && typeof data.id === 'number') {
    const waiter = waiting.get(data.id)
    if ('value' in data) waiter?.receive({ value: data.value })
    else if ('error' in data && typeof data.error === 'string') waiter?.receive({ error: data.error })
    else if ('head' in data && data.head && typeof data.head === 'object' && 'status' in data.head) {
      waiter?.receive({ head: data.head as ResponseHead })
    } else if ('chunk' in data && typeof data.chunk === 'string') waiter?.receive({ chunk: data.chunk })
  } else if ('type' in data) {
    if (data.type === 'text' && 'text' in data && typeof data.text === 'string') incoming?.({ type: 'text', text: data.text })
    if (data.type === 'image' && 'image' in data && typeof data.image === 'string') incoming?.({ type: 'image', image: data.image })
  }
}
if (android) window.snugNativeEvent = receive
windows?.addEventListener('message', event => receive(event.data))

export const aborted = () => new DOMException('已取消', 'AbortError')

export function deviceCall<T>(action: string, payload: object = {}, signal?: AbortSignal,
  stream?: (part: EventPart) => boolean): Promise<T> {
  return new Promise((resolve, reject) => {
    if (!port) return reject(new Error('此设备不支持该操作。'))
    if (signal?.aborted) return reject(aborted())
    const id = ++sequence
    const send = (action: string, payload: object) => port.postMessage(JSON.stringify({ id, action, payload }))
    function finish() {
      waiting.delete(id)
      signal?.removeEventListener('abort', cancel)
    }
    function stop(reason: unknown) {
      finish()
      try { send('cancel', {}) } catch { /* The host may have already closed. */ }
      reject(reason)
    }
    function cancel() { stop(aborted()) }
    signal?.addEventListener('abort', cancel, { once: true })
    waiting.set(id, { receive(event) {
      if ('value' in event) { finish(); resolve(event.value as T) }
      else if ('error' in event) { finish(); reject(new Error(event.error || '设备操作未完成。')) }
      else if (stream) {
        try {
          if (stream(event)) {
            // The final event can arrive long before a keep-alive socket closes.
            // Detach the id first so a native cancellation cannot undo success.
            finish()
            resolve(true as T)
            try { send('cancel', {}) } catch { /* already closed */ }
          }
        } catch (error) { stop(error) }
      }
    } })
    try { send(action, payload) }
    catch { finish(); reject(new Error('与设备通信失败，请重新打开应用。')) }
  })
}

export function watchIncoming(consume: (event: Incoming) => void, fail: (message: string) => void) {
  if (!embedded) return
  incoming = consume
  void deviceCall('ready').catch(() => fail('无法接收分享内容，请重新打开应用。'))
  return () => { incoming = undefined }
}

const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true }
export function guardChanges(dirty: boolean) {
  if (embedded) {
    // Native windows own the exit prompt. A second browser prompt can trap
    // the user after they have already confirmed the native dialog.
    void deviceCall('dirty', { dirty }).catch(() => {})
    return
  }
  if (dirty) window.addEventListener('beforeunload', guard)
  else window.removeEventListener('beforeunload', guard)
}

export const keyPolicy = device === 'android' ? '密钥由 Android Keystore 加密保护。'
  : device === 'windows' ? '密钥由当前 Windows 账户加密保护。' : '密钥仅在当前页面使用，刷新或关闭后需重填。'
