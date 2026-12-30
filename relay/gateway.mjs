import { toUpstream, InvalidRequest } from './routes.mjs'
import { forward } from './output.mjs'

function reply(res, status, body) {
  if (res.destroyed) return
  if (res.headersSent) return res.destroy()
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  const result = typeof body === 'string' ? { error: { message: body, type: 'snug_relay_error', code: status } } : body
  res.end(JSON.stringify(result))
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > 1024 * 1024) {
      req.resume()
      return null
    }
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new InvalidRequest() }
}

// Optional browser access. No wildcard, cookies or reflected origins. Keys and
// quotas are still required on the actual request, including same-origin calls.
export function webOrigins(value = '') {
  if (!value.trim()) return new Set()
  const origins = new Set()
  for (const raw of value.split(',')) {
    const name = raw.trim()
    let url
    try { url = new URL(name) } catch { /* report invalid input without echoing it */ }
    const loopback = url && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    if (!url || name !== url.origin || name.includes('*') || url.port === '0' ||
        (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))) {
      throw new Error('SNUG_WEB_ORIGINS 只接受 HTTPS 来源或本机 HTTP 来源，多个来源用逗号分隔，不要包含路径。')
    }
    origins.add(name)
  }
  return origins
}

function preflight(req, res, origins) {
  const allowed = req.url === '/v1/chat/completions' ? 'POST'
    : ['/v1/models', '/v1/usage'].includes(req.url) ? 'GET' : undefined
  const origin = req.headers.origin
  if (!allowed || !origin || !origins.has(origin)) return false
  res.setHeader('access-control-allow-origin', origin)
  if (req.method !== 'OPTIONS') return false
  const names = (req.headers['access-control-request-headers'] || '').toLowerCase().split(',').map(s => s.trim())
  if (req.headers['access-control-request-method'] !== allowed ||
    names.some(name => !['', 'authorization', 'content-type', 'accept'].includes(name))) {
    reply(res, 403, '该网页请求未获允许。')
    return true
  }
  res.writeHead(204, {
    'access-control-allow-methods': allowed,
    'access-control-allow-headers': 'Authorization, Content-Type, Accept',
    'access-control-max-age': '600',
  })
  res.end()
  return true
}

export function gateway(routes, ledger, { timeout = 120000, concurrency = 4, origins = new Set() } = {}) {
  const active = new Map()
  return async (req, res) => {
    res.setHeader('cache-control', 'no-store')
    res.setHeader('x-content-type-options', 'nosniff')
    if (origins.size) {
      res.setHeader('vary', 'Origin')
      if (preflight(req, res, origins)) return
    }
    if (req.method === 'OPTIONS') return reply(res, 403, '未为该来源启用跨域访问。')
    const controller = new AbortController()
    let outcome = 'failed', dispatched, deadline
    const abort = () => { if (!res.writableFinished) controller.abort() }
    res.on('close', abort)
    try {
      if (req.method === 'GET' && req.url === '/healthz') return reply(res, 200, { ok: true })
      const client = ledger.authorize(req.headers.authorization)
      if (!client) return reply(res, 401, '无效或已停用的用户密钥。')
      if (req.method === 'GET' && req.url === '/v1/models') {
        const data = [...routes.keys()].map(id => ({ id, object: 'model', owned_by: 'toe-AI' }))
        return reply(res, 200, { object: 'list', data })
      }
      if (req.method === 'GET' && req.url === '/v1/usage') {
        const { quota, used, rpm } = client
        return reply(res, 200, { quota, used, remaining: Math.max(0, quota - used), rpm })
      }
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return reply(res, 404, '接口不存在。')
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) return reply(res, 415, '请使用 JSON 请求。')
      const input = await readBody(req)
      if (input === null) return reply(res, 413, '请求体过大或为空。')
      const route = routes.get(input?.model)
      if (!route) return reply(res, 400, '请选择已发布的模型。')
      const { endpoint, body, headers } = toUpstream(route, input)
      const count = active.get(client.id) ?? 0
      if (controller.signal.aborted) return
      if (count >= concurrency || !ledger.reserve(client.id)) return reply(res, 429, '调用额度或速率已达上限。')
      active.set(client.id, count + 1)
      dispatched = { id: client.id, alias: input.model }
      deadline = AbortSignal.timeout(timeout)
      const signal = AbortSignal.any([controller.signal, deadline])
      const response = await fetch(endpoint, {
        method: 'POST', headers, body: JSON.stringify(body), signal, redirect: 'manual',
      })
      if (!response.ok) {
        await response.body?.cancel()
        if (response.status === 429) return reply(res, 429, '模型服务繁忙，请稍后再试。')
        if ([400, 413, 422].includes(response.status)) return reply(res, 400, '模型不支持该请求，请检查参数。')
        return reply(res, 502, '模型服务暂不可用。')
      }
      await forward(response, route, input.model, !!input.stream, res)
      outcome = 'success'
    } catch (err) {
      if (controller.signal.aborted) outcome = 'cancelled'
      else if (err instanceof InvalidRequest) reply(res, 400, '请求参数不受支持，请检查消息和模型协议。')
      else if (deadline?.aborted || err.name === 'TimeoutError') reply(res, 504, '模型服务超时。')
      else reply(res, 502, '中转请求未完成。')
    } finally {
      res.off('close', abort)
      controller.abort()
      if (dispatched) {
        const { id, alias } = dispatched
        const count = active.get(id) - 1
        if (count) active.set(id, count)
        else active.delete(id)
        try { ledger.record(id, alias, outcome) }
        catch { console.error('写入用量汇总失败，请检查中转数据库。') }
      }
    }
  }
}
