import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { ReplyStream, TemplateFailure, visible } from '../src/portable/stream.ts'
import { gateway, webOrigins } from '../relay/gateway.mjs'
import { webServer } from '../web/server.mjs'

const event = value => 'data: ' + JSON.stringify(value) + '\r\n\r\n'
const delta = content => event({ choices: [{ delta: { content } }] })
const chat = new ReplyStream('openai_chat', 'text/event-stream; charset=UTF-8', () => {})
for (const part of ':ping\r\n\r\n' + delta('<thi') + delta('nk>内部</think>') + delta('\t单元\t格😀\t') + 'data: [DONE]') chat.push(part)
assert.equal(chat.finish(), '\t单元\t格😀\t')
assert.equal(visible(' <th'), '')
assert.equal(visible(' <think>unfinished'), '')
assert.equal(visible('\n <think>reason</think>\ntext\n'), 'text')
function check(format, stream, expected) {
  for (const n of [1, 3, 47, 65536]) {
    const seen = []
    const decoder = new ReplyStream(format, 'text/event-stream', text => seen.push(text))
    for (let i = 0; i < stream.length; i += n) decoder.push(stream.slice(i, i + n))
    assert.equal(decoder.finish(), expected)
    assert.ok(seen.every(s => !s.includes('内部')))
  }
}
function json(format, body, expected) {
  const decoder = new ReplyStream(format, 'application/json', () => {})
  decoder.push(JSON.stringify(body))
  assert.equal(decoder.finish(), expected)
}
function failure(format, stream, reason) {
  assert.throws(() => {
    const decoder = new ReplyStream(format, 'text/event-stream', () => {})
    decoder.push(stream)
    decoder.finish()
  }, reason)
}
check('openai_chat', 'data: {"choices": [\r\ndata: {"delta":{"content":"多行"}}]}\r\n\r\ndata: [DONE]\n\n', '多行')
check('openai_chat', event({ choices: [{ text: '回退', finish_reason: 'stop' }] }), '回退')
check('openai_responses', event({ type: 'response.output_text.delta', delta: '回答' }) +
  event({ type: 'response.completed', response: { status: 'completed' } }), '回答')
check('anthropic', event({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '内部' } }) +
  event({ type: 'content_block_delta', delta: { type: 'text_delta', text: '分片' } }) + event({ type: 'message_stop' }), '分片')
check('gemini_native', event({ candidates: [{ content: { parts: [{ thought: true, text: '内部' }, { text: '回复' }] },
  finishReason: 'STOP' }] }), '回复')
json('openai_chat', { choices: [{ message: { content: '整段' } }] }, '整段')
json('openai_responses', { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '整段' }] }] }, '整段')
json('anthropic', { content: [{ type: 'text', text: '整段' }], stop_reason: 'end_turn' }, '整段')
json('gemini_native', { candidates: [{ content: { parts: [{ text: '整段' }] }, finishReason: 'STOP' }] }, '整段')
failure('openai_chat', delta('半截'), /断开/)
failure('openai_chat', delta('') + 'data: [DONE]\n\n', /没有返回内容/)
failure('openai_chat', event({ choices: [{ finish_reason: 'length' }] }), /提前停止/)
failure('openai_responses', event({ type: 'response.incomplete' }), /提前停止/)
failure('anthropic', event({ type: 'message_delta', delta: { stop_reason: 'max_tokens' } }), /提前停止/)
failure('gemini_native', event({ promptFeedback: { blockReason: 'SAFETY' } }), /提前停止/)
failure('openai_chat', event({ error: { message: 'Error rendering prompt with Jinja template X' } }), TemplateFailure)
failure('openai_chat', delta('已有内容') + event({ error: 'Error rendering prompt with Jinja template X' }), /模型生成失败/)
failure('openai_chat', event({ error: 'context length exceeded: private payload' }), /上下文长度不足/)
failure('openai_chat', 'data: {private}\n\n', /不兼容/)
const credential = 'temporary-client-credential'
const displayed = []
const filtered = new ReplyStream('openai_chat', 'text/event-stream', s => displayed.push(s), credential)
filtered.push(delta('前缀 ' + credential.slice(0, 12)))
assert.deepEqual(displayed, ['前缀 '])
assert.throws(() => {
  filtered.push(delta(credential.slice(12)) + 'data: [DONE]\r\r')
  filtered.finish()
}, /疑似包含密钥/)
assert.deepEqual(displayed, ['前缀 '])
const normal = new ReplyStream('openai_chat', 'text/event-stream', () => {}, credential)
normal.push(delta('temporary-client') + 'data: [DONE]\n\n')
assert.equal(normal.finish(), 'temporary-client')
const long = new ReplyStream('openai_chat', 'text/event-stream', () => {})
for (const c of delta('字'.repeat(60_000)) + 'data: [DONE]\r\r') long.push(c)
assert.equal(long.finish().length, 60_000)
console.log('PASS portable stream boundaries, four protocols, thinking, incomplete replies and safe errors')

const seen = []
const mock = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  seen.push({ path: req.url, body, headers: req.headers })
  if (req.url === '/v1/models') return res.end('{"data":[]}')
  if (req.url === '/v1/completions') {
    res.writeHead(302, { Location: '/v1/no' })
    return res.end()
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  res.end('data: [DONE]\n\n')
})
mock.listen(0, '127.0.0.1')
await once(mock, 'listening')
const local = 'http://127.0.0.1:' + mock.address().port + '/v1'
const server = webServer('dist-portable', local)
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
try {
  assert.throws(() => webServer('dist-portable', 'https://api.example.com/v1'))
  assert.throws(() => webServer('dist-portable', local + '/extra'))
  const req = (path, options = {}) => fetch(origin + path, { ...options, redirect: 'manual' })
  for (const path of ['/server.mjs', '/package.json', '/assets/../LICENSE', '/icons/%2e%2e%2fapp.js']) {
    assert.equal((await req(path)).status, 404)
  }
  const prefix = '/_snug/local'
  const headers = { 'x-snug-local': local, 'sec-fetch-site': 'same-origin', origin, 'content-type': 'application/json',
    authorization: 'Bearer fixture-only', cookie: 'private=yes' }
  assert.equal((await req(prefix + '/models')).status, 403)
  for (const changes of [{ origin: 'https://example.invalid' }, { 'x-snug-local': local + '1' }, { 'sec-fetch-site': 'cross-site' }]) {
    assert.equal((await req(prefix + '/models', { headers: { ...headers, ...changes } })).status, 403)
  }
  assert.equal((await req(prefix + '/other', { headers })).status, 405)
  const options = { headers, method: 'POST', body: '{"query":"local"}' }
  assert.equal((await req(prefix + '/models', options)).status, 403)
  assert.equal(seen.length, 0)
  const models = await req(prefix + '/models', { headers })
  assert.equal(models.status, 200)
  assert.equal(models.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await models.json(), { data: [] })
  const result = await req(prefix + '/chat/completions', options)
  assert.equal(await result.text(), 'data: [DONE]\n\n')
  assert.equal(seen[1].body, options.body)
  assert.equal(seen[1].headers.cookie, undefined)
  assert.equal(seen[1].headers.authorization, headers.authorization)
  const redirect = await req(prefix + '/completions', options)
  assert.equal(redirect.status, 302)
  assert.equal(redirect.headers.get('location'), null)
  assert.equal(seen.length, 3)
  console.log('PASS static allowlist, local model routing, origin, credentials, no cookies, no redirects')
} finally {
  for (const handle of [server, mock]) { handle.closeAllConnections(); handle.close() }
}

const origins = webOrigins('https://workspace.example.com, http://127.0.0.1:4186')
for (const invalid of ['*', 'null', 'https://*.example.com', 'http://example.com', 'https://user:pass@example.com',
  'https://example.com/path', 'https://example.com?secret', 'file:///', 'http://localhost:0']) {
  assert.throws(() => webOrigins(invalid), /SNUG_WEB_ORIGINS/)
}
const relay = createServer(gateway(new Map(), {
  authorize(token) { return token === 'Bearer test' ? {quota:3,used:1,rpm:2} : null },
}, { origins }))
relay.listen(0, '127.0.0.1')
await once(relay, 'listening')
try {
  const endpoint = 'http://127.0.0.1:' + relay.address().port + '/v1/'
  const origin = 'https://workspace.example.com'
  const headers = { origin, 'access-control-request-method':'POST', 'access-control-request-headers':'content-type, authorization' }
  const options = (change = {}) => fetch(endpoint + 'chat/completions', { method:'OPTIONS', headers:{...headers,...change} })
  const preflight = await options()
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), origin)
  assert.equal(preflight.headers.get('access-control-allow-credentials'), null)
  assert.equal(preflight.headers.get('vary'), 'Origin')
  assert.equal((await options({origin:'https://other.example.com'})).status, 403)
  assert.equal((await options({'access-control-request-method':'DELETE'})).status, 403)
  assert.equal((await options({'access-control-request-headers':'x-unknown'})).status, 403)
  const denied = await fetch(endpoint + 'models', {headers: {origin}})
  assert.equal(denied.status, 401)
  assert.equal(denied.headers.get('access-control-allow-origin'), origin)
  const usage = await fetch(endpoint + 'usage', {headers: {origin, authorization:'Bearer test'}})
  assert.equal((await usage.json()).remaining, 2)
  assert.equal(usage.headers.get('access-control-allow-origin'), origin)
  console.log('PASS opt-in relay CORS, exact origins, preflight allowlist and independent authentication')
} finally { relay.closeAllConnections(); relay.close() }
