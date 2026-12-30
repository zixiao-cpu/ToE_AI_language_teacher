import { createServer } from 'node:http'
import { once } from 'node:events'
import { webServer } from '../web/server.mjs'

export const secret = 'snug-test-only-credential-2026'
export const event = item => 'data: ' + JSON.stringify(item) + '\r\n\r\n'
export const delta = content => event({ choices: [{ delta: { content } }] })
export const output = text => delta('<think>内部内容</think>') + delta(text) + 'data: [DONE]\n\n'
export const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNXkAAAAASUVORK5CYII='

export async function fixture() {
  const calls = [], cloud = [], pending = new Set()
  const mock = createServer(async (req, res) => {
    const { url, headers } = req
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization')
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end() }
    let raw = ''
    for await (const buf of req) raw += buf
    const data = raw ? JSON.parse(raw) : null
    calls.push({ url, headers, data })
    if (url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ data: [
        { id: 'local-vision' }, { id: 'local-second' }, { id: 'text-embedding' }, { id: 'cloud/hidden' },
        { id: 'hidden:cloud' }, { id: 'local-second' }, { id: 'hosted-cloud' }, { id: 'muse-glimmer-1.5-fixture' },
        { id: headers.authorization?.slice(7) }, { id: 'sk-fake-fixture-for-testing-only' },
      ] }))
    }
    if (url === '/v1/completions') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ choices: [{ text: '模板回退成功', finish_reason: 'stop' }] }))
    }
    if (url !== '/v1/chat/completions') { res.writeHead(404); return res.end() }
    const { model, messages } = data
    const text = messages.at(-1).content
    if (model === 'muse-glimmer-1.5-fixture') {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ error: { message: 'Error rendering prompt with Jinja template: private input' } }))
    }
    if (text === 'reject') {
      res.writeHead(401, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ error: 'silent-error-' + secret }))
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream;charset=utf-8' })
    if (text === 'echo') return res.end(delta('key=' + secret.slice(0, 12)) + delta(secret.slice(12)) + 'data: [DONE]\n\n')
    if (text === 'truncate') return res.end(delta('未完的句子'))
    if (text === 'slow' || text === 'cancel') {
      res.write(delta('正在输出'))
      pending.add(res)
      res.on('close', () => pending.delete(res))
      return
    }
    const reply = Array.isArray(text) ? '|A|B|\n|---|---|\n|1|2|' : text === 'Good morning.' ? '早上好！' :
      messages[0].content.includes('可复用的写作风格') ? '先列结论。' : '回复 ' + text.slice(-30) + ' 🐿'
    const packet = Buffer.from(output(reply))
    // Cut an actual UTF-8 codepoint across response writes.
    const split = Math.max(1, packet.indexOf(Buffer.from('🐿')) + 2)
    res.write(packet.subarray(0, split))
    setTimeout(() => res.end(packet.subarray(split)), 15)
  })
  mock.listen(0, '127.0.0.1')
  await once(mock, 'listening')
  const local = 'http://127.0.0.1:' + mock.address().port + '/v1'
  const app = webServer('dist-portable', local)
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  const url = 'http://127.0.0.1:' + app.address().port + '/'
  // Model a static site hosted below a path. No launcher injection, and no
  // root-relative assets or worker scripts are available at this origin.
  const prefix = '/tools/snug/'
  const site = webServer('dist-portable', '')
  site.prependListener('request', req => {
    req.url = req.url.startsWith(prefix) ? req.url.slice(prefix.length - 1) : '/unavailable'
  })
  site.listen(0, '127.0.0.1')
  await once(site, 'listening')
  const staticURL = 'http://127.0.0.1:' + site.address().port + prefix
  return { calls, cloud, local, url, staticURL, pending,
    finish() { for (const res of pending) res.end(delta('完成') + 'data: [DONE]\n\n') },
    close() { for (const server of [app, mock, site]) { server.closeAllConnections(); server.close() } },
  }
}

export async function cloudRoute(route, calls) {
  const request = route.request()
  const url = new URL(request.url())
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
  const json = value => route.fulfill({ headers, json: value })
  const sse = body => route.fulfill({ headers, contentType: 'text/event-stream', body })
  if (request.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 })
  const call = { url, headers: request.headers(), body: request.postDataJSON() }
  calls.push(call)
  if (url.pathname.endsWith('/usage')) return json({ quota: 88, used: 9, remaining: 79, rpm: 6 })
  const kind = url.hostname.split('.')[0]
  if (url.pathname.endsWith('/models')) {
    if (kind === 'gemini') {
      if (url.searchParams.get('pageToken') === 'p+/=') return json({ models: [{ name: 'models/gemini-2' }] })
      return json({ models: [{ name: 'models/gemini-lite', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/vision-only', supportedGenerationMethods: ['embedContent'] }], nextPageToken: 'p+/=' })
    }
    if (kind === 'claude') return json({ data: [{ id: 'claude-fixture' }], has_more: !url.search, last_id: 'last-one' })
    return json({ data: [{ id: 'fixture-' + kind }, { id: secret }, { id: 'embedding-only' }] })
  }
  if (url.pathname.endsWith('/responses')) return sse(event({ type: 'response.output_text.delta', delta: 'Responses 成功' }) +
    event({ type: 'response.completed', response: { status: 'completed' } }))
  if (url.pathname.endsWith('/messages')) return sse(event({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Claude 成功' } }) +
    event({ type: 'message_stop' }))
  if (url.pathname.endsWith(':streamGenerateContent')) return sse(event({ candidates: [{ content: { parts: [{ text: 'Gemini 成功' }] }, finishReason: 'STOP' }] }))
  if (url.pathname.endsWith('/chat/completions')) return sse(output('云端回复'))
  return route.fulfill({ status: 404, headers })
}

// Test the exact production host contracts. JS below is injected by the
// browser test only. No backdoor, mock branch or preloaded channel in the app.
export function simulatedDevice({ platform, picture }) {
  let listener
  let dirty = false
  window.hostCalls = []
  window.sendHost = msg => platform === 'windows' ? listener({ data: msg }) : window.snugNativeEvent(msg)
  const port = {
    addEventListener(type, fn) { if (type === 'message') listener = fn },
    postMessage(message) {
      const entry = JSON.parse(message)
      const { id, action, payload } = entry
      window.hostCalls.push(entry)
      queueMicrotask(() => {
        const send = event => window.sendHost({ id, ...event })
        if (action === 'dirty') {
          dirty = payload.dirty
          if (!dirty) window.hostDraft = undefined
        }
        if (action === 'vaultDraft') {
          const { name, body } = payload
          if (platform !== 'windows' || !dirty || !name || typeof body !== 'string' ||
            body.includes('\0') || new TextEncoder().encode(body).length > 2 * 1024 * 1024) {
            return send({ value: false })
          }
          window.hostDraft = { name, body }
          return send({ value: true })
        }
        if (action === 'request') {
          const catalog = payload.path === '/models'
          send({ head: { status: 200, contentType: catalog ? 'application/json' : 'text/event-stream' } })
          send({ chunk: catalog ? '{"data":[{"id":"host-vision"}]}' : 'data: {"choices":[{"delta":{"content":"宿主返回"}}]}\n\n' })
          if (!catalog) {
            send({ chunk: 'data: [DONE]\n\n' })
            return // Deliberately leave the HTTP stream open after its terminal event.
          }
        }
        const values = { info: { platform, capabilities: ['copy', 'request'] }, pickImage: picture,
          import: { name: '导入.md', body: '来自系统选择器' } }
        send({ value: values[action] ?? true })
      })
    },
  }
  if (platform === 'android') window.SnugNative = port
  else {
    window.chrome ??= {}
    window.chrome.webview = port
  }
}
