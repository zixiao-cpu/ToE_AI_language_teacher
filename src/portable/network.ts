import { productName } from '../../package.json'
import type { Preview } from '../actions/types'
import type { Allowance } from '../bridge'
import { resolveAddress, type APIFormat, type Provider } from '../models/catalog'
import { device, deviceCall, embedded, type ResponseHead } from './device'
import { isTemplateError, ReplyStream, TemplateFailure } from './stream'
import { validateImage } from './files'

export type Service = { baseURL: string; provider: Provider; apiFormat: APIFormat; account?: string; key?: string }
type Messages = Preview['messages']
type RequestPart = { head: ResponseHead } | { chunk: string }
const encoder = new TextEncoder()
export const resemblesKey = (text: string) => /(?:^|[\s/=:])(?:sk-[a-zA-Z0-9_-]{12,}|AIza[a-zA-Z0-9_-]{24,})/.test(text)
export const containsKey = (text: string, key?: string) => !!key && (key === text || key.length >= 6 && text.includes(key))
export function validModel(id: string, service: Service) {
  return !!id && typeof id === 'string' && id === id.trim() && !/[\x00-\x1f\x7f]/.test(id) &&
    encoder.encode(id).length <= 256 && !resemblesKey(id) && !containsKey(id, service.key) &&
    (service.provider !== 'local' || !/(?:^cloud\/|:cloud|-cloud$)/i.test(id)) &&
    (service.apiFormat !== 'gemini_native' || /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(id))
}

export function validateService(service: Service) {
  const { baseURL, apiFormat, provider, key, account } = service
  const normalized = resolveAddress(baseURL, apiFormat)
  if (device === 'web' && baseURL.startsWith('http://[::1]')) throw new Error('网页端请使用 localhost 或 127.0.0.1 连接本机模型。')
  let decoded = ''
  try { decoded = decodeURIComponent(baseURL) } catch { throw new Error('API 地址的编码无效。') }
  if (normalized.baseURL !== baseURL || normalized.provider !== provider || encoder.encode(baseURL).length > 2048 ||
    /[\x00-\x1f\\?#,]|\/\.{1,2}(?:\/|$)/.test(decoded) || resemblesKey(decoded) || containsKey(decoded, key)) {
    throw new Error('请检查 API 地址和服务类型，地址里不能包含密钥。')
  }
  if (key && (key.length > 4096 || /[^\x21-\x7e]/.test(key))) throw new Error('请检查 API Key 是否含空格或异常字符。')
  if (provider === 'cloud' && !(key || (embedded && account))) throw new Error('请先在「模型」中编辑该渠道并填写 API Key。')
}

function check(head: ResponseHead) {
  const { status } = head
  if (status >= 200 && status < 300) return
  if (head.templateError) throw new TemplateFailure()
  const hint = status >= 300 && status < 400 ? '请填写服务的最终地址。'
    : status === 401 || status === 403 ? '请检查 API Key 和模型访问权限。'
      : status === 404 ? '请检查服务地址和模型名称。'
        : status === 413 ? '内容过长，请缩短后重试。'
          : status === 429 ? '请求过多或额度不足，请稍后再试。' : '请检查模型、服务状态和上下文长度。'
  throw new Error('服务返回 HTTP ' + status + '。' + hint)
}

function requestURL(service: Service, path: string, headers: Headers) {
  // Only the optional local launcher advertises this same-origin route.
  // Static deployments and all other endpoints use the provider directly.
  if (service.provider === 'local' && document.querySelector('meta[name="snug-local"]')?.getAttribute('content') === service.baseURL) {
    headers.set('X-Snug-Local', service.baseURL)
    return new URL('./_snug/local' + path, location.href).href
  }
  return service.baseURL + path
}

async function browserRequest(service: Service, path: string, body: string | undefined, signal: AbortSignal,
  accept: (part: RequestPart) => boolean) {
  const { apiFormat, key } = service
  const headers = new Headers({ Accept: body ? 'text/event-stream, application/json' : 'application/json' })
  if (body) headers.set('Content-Type', 'application/json')
  if (key) {
    if (apiFormat === 'anthropic') {
      headers.set('x-api-key', key)
      headers.set('anthropic-version', '2023-06-01')
      headers.set('anthropic-dangerous-direct-browser-access', 'true')
    } else if (apiFormat === 'gemini_native') headers.set('x-goog-api-key', key)
    else headers.set('Authorization', 'Bearer ' + key)
  }
  const response = await fetch(requestURL(service, path, headers), {
    method: body ? 'POST' : 'GET', headers, body, signal, referrerPolicy: 'no-referrer',
    credentials: 'omit', cache: 'no-store', redirect: 'error',
  })
  const head = { status: response.status, contentType: response.headers.get('Content-Type') ?? '' }
  const reader = response.body?.getReader()
  try {
    const template = service.provider === 'local' && path === '/chat/completions' &&
      [400, 422, 500].includes(head.status) && /^application\/json/i.test(head.contentType)
    if (!template) accept({ head })
    if (!reader) throw new Error('服务未返回可读取的响应。')
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let size = 0, error = ''
    for (;;) {
      const { value, done } = await reader.read()
      signal.throwIfAborted()
      size += value?.length ?? 0
      if (template && size > 32768) break
      if (size > 2_000_000) throw new Error('服务回复过大，已停止接收。')
      const chunk = decoder.decode(value, { stream: !done })
      if (template) error += chunk
      else if (chunk && accept({ chunk })) return
      if (done) break
    }
    if (template) {
      let matched = false
      try { matched = isTemplateError(JSON.parse(error).error) } catch { /* Never reflect server errors. */ }
      accept({ head: { ...head, templateError: matched } })
    }
  } finally { void reader?.cancel().catch(() => {}) }
}

async function request(service: Service, path: string, input: object | undefined, signal: AbortSignal,
  partial?: (value: string) => void) {
  validateService(service)
  signal.throwIfAborted()
  const controller = new AbortController()
  const cancel = () => controller.abort()
  signal.addEventListener('abort', cancel, { once: true })
  // The Windows host enforces an idle timeout as well. Keep actively
  // streaming local replies alive past the cloud generation deadline.
  const localDesktop = device === 'windows' && service.provider === 'local'
  const timer = setTimeout(cancel, !input ? 15_000 : localDesktop ? 600_000 : 180_000)
  let stream: ReplyStream | undefined
  let started = false, text = '', size = 0
  function accept(part: RequestPart) {
    if ('head' in part) {
      check(part.head)
      started = true
      if (partial) stream = new ReplyStream(service.apiFormat, part.head.contentType, partial, service.key)
    } else {
      if (!started) throw new Error('服务响应顺序无效。')
      size += encoder.encode(part.chunk).length
      if (size > (path === '/usage' ? 8192 : 2_000_000)) throw new Error('服务回复过大，已停止接收。')
      if (stream) stream.push(part.chunk)
      else text += part.chunk
    }
    return !!stream?.done
  }
  try {
    const body = input ? JSON.stringify(input) : undefined
    if (embedded) {
      const { baseURL, apiFormat: format, account, key } = service
      await deviceCall('request', { baseURL, format, path, body, method: body ? 'POST' : 'GET', account, key }, controller.signal, accept)
    } else await browserRequest(service, path, body, controller.signal, accept)
    signal.throwIfAborted()
    if (!started) throw new Error('未收到服务响应，请检查网络。')
    return stream ? stream.finish() : text
  } catch (error) {
    signal.throwIfAborted()
    if (controller.signal.aborted) throw new Error(localDesktop && input
      ? '本机模型生成已达 10 分钟，请缩短内容或换用较小的模型后重试。'
      : '服务响应超时，请检查模型是否已加载，或缩短内容再试。')
    if (error instanceof TypeError) {
      if (device === 'web') throw new Error(service.provider === 'local'
        ? `无法连接本机模型。请检查端口、浏览器的本地网络权限和服务的跨域设置，或用 ${productName} 本地启动器打开。`
        : '无法连接云端。请检查网络、HTTPS 地址及服务是否允许此网页跨域访问。')
      throw new Error('服务回复格式不兼容，请检查接口协议。')
    }
    throw error
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
  }
}

type ModelEntry = { id?: string; name?: string; supportedGenerationMethods?: string[] }
type Catalog = { data?: ModelEntry[]; models?: ModelEntry[]; nextPageToken?: string; has_more?: boolean; last_id?: string }
function parse<T>(text: string, hint: string): T {
  try {
    const data = JSON.parse(text)
    if (!data || typeof data !== 'object') throw new Error()
    return data
  } catch { throw new Error(hint) }
}
export async function discover(service: Service, signal: AbortSignal) {
  const ids = new Set<string>()
  const unsupported = /embed|rerank|whisper|moderation|dall-e|text-to-speech|transcribe|tts-|realtime|imagen-|veo-|gpt-image|audio-preview/i
  const gemini = service.apiFormat === 'gemini_native'
  const visited = new Set<string>()
  let path = '/models'
  for (let page = 0; page < 10 && !visited.has(path); page++) {
    visited.add(path)
    const data = parse<Catalog>(await request(service, path, undefined, signal), '服务未返回兼容的模型列表，请手动填写模型 ID。')
    const models = data.data ?? data.models
    if (!Array.isArray(models)) throw new Error('模型列表格式不兼容，请手动填写模型 ID。')
    for (const item of models) {
      let id = item?.id ?? item?.name
      if (typeof id !== 'string') continue
      if (gemini) {
        if (item.supportedGenerationMethods && !item.supportedGenerationMethods.includes('generateContent')) continue
        id = id.replace(/^models\//, '')
      }
      if (!unsupported.test(id) && validModel(id, service)) ids.add(id)
      if (ids.size >= 2048) return [...ids]
    }
    const cursor = gemini ? data.nextPageToken : service.apiFormat === 'anthropic' && data.has_more ? data.last_id : ''
    if (!cursor || typeof cursor !== 'string' || encoder.encode(cursor).length > 1024 || containsKey(cursor, service.key)) break
    path = '/models?' + (gemini ? 'pageToken=' : 'after_id=') + encodeURIComponent(cursor)
  }
  if (!ids.size) throw new Error(service.provider === 'local' ? '请先在本机服务中加载可用的对话模型。' : '未发现对话模型，请检查协议或手动指定模型。')
  return [...ids]
}

export async function quota(service: Service, signal: AbortSignal) {
  const hint = '中转服务未返回有效额度。'
  const data = parse<Allowance>(await request(service, '/usage', undefined, signal), hint)
  const { quota, used, remaining, rpm } = data
  if (![quota, used, remaining, rpm].every(Number.isSafeInteger) || quota < 0 || used < 0 || rpm <= 0 ||
    remaining !== Math.max(0, quota - used)) throw new Error(hint)
  return { quota, used, remaining, rpm }
}

export async function generate(service: Service, model: string, messages: Messages, image: string | undefined,
  signal: AbortSignal, partial: (text: string) => void) {
  if (!validModel(model, service)) throw new Error('模型 ID 无效，请检查渠道设置。')
  if (image && service.provider !== 'local') throw new Error('原图仅限本机模型。')
  const post = (path: string, body: object) => request(service, path, body, signal, partial)
  const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n') || undefined
  const turns = messages.filter(m => m.role !== 'system')
  switch (service.apiFormat) {
    case 'openai_responses':
      return post('/responses', { model, input: messages, stream: true, store: false })
    case 'anthropic':
      return post('/messages', { model, messages: turns, stream: true, max_tokens: 4096, system })
    case 'gemini_native':
      return post('/models/' + model + ':streamGenerateContent?alt=sse', {
        contents: turns.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
        systemInstruction: system ? { parts: [{ text: system }] } : undefined,
      })
  }
  const payload = image ? messages.map((m, index) => index !== messages.length - 1 ? m : {
    role: 'user', content: [{ type: 'text', text: m.content }, { type: 'image_url', image_url: { url: validateImage(image) } }],
  }) : messages
  try { return await post('/chat/completions', { model, messages: payload, stream: true }) }
  catch (error) {
    if (!(error instanceof TemplateFailure) || image || service.provider !== 'local' ||
      !/(^|\/)muse-glimmer-1\.5-[^/]+$/i.test(model)) throw error
    const prompt = messages.map(m => {
      const role = m.role === 'assistant' ? 'assistant to=user' : m.role
      const content = m.content.replaceAll('<|', '< |').replaceAll('<image>', '< image>').replaceAll('<video>', '< video>')
      return '<|start|>' + role + '<|message|>' + content + '<|eot|>'
    }).join('') + '<|start|>assistant to=user<|message|>'
    return post('/completions', { model, prompt, stream: true, temperature: 0.1,
      stop: ['<|eot|>', '<|eom|>', '<|start|>', '<|end_of_text|>'] })
  }
}
