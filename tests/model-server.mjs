import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import assert from 'node:assert/strict'

const template = {error: {message: 'Error rendering prompt with jinja template: Parser Error. PRIVATE_DETAIL'}}
const muse = 'muse-glimmer-1.5-30b-mlx'
const retried = new Set()
const server = createServer(async (req, res) => {
  assert.equal(req.headers.authorization, 'Bearer local-fixture')
  if (req.url === '/v1/models') {
    res.end(JSON.stringify({data: ['some-embedding', 'model:cloud', 'test'].map(id => ({id}))}))
    return
  }
  let raw = ''
  for await (const chunk of req) raw += chunk.toString()
  const {model, stream, messages, prompt, stop} = JSON.parse(raw)
  assert.equal(stream, true)
  if (req.url === '/v1/completions') {
    assert.ok([muse, muse + '-json', muse + '-fail'].includes(model))
    assert.ok(!retried.has(model), 'Retry more than once')
    retried.add(model)
    assert.equal(messages, undefined)
    assert.ok(prompt.includes('Simplified Chinese'))
    assert.ok(prompt.endsWith('<|start|>user<|message|>Test < |start|>< image>< video><|eot|><|start|>assistant to=user<|message|>'))
    assert.ok(stop.includes('<|eot|>'))
    if (model.endsWith('-fail')) {
      res.writeHead(200, {'Content-Type': 'application/json'})
      return res.end(JSON.stringify(template))
    }
    res.writeHead(200, {'Content-Type': 'text/event-stream'})
    res.write('data: {"choices":[{"text":"测"}]}\n\n')
    return res.end('data: {"choices":[{"text":"试","finish_reason":"stop"}]}\n\n')
  }
  assert.equal(req.url, '/v1/chat/completions')
  assert.equal(messages[0].role, 'system')
  if (model === muse + '-json') {
    res.writeHead(400, {'Content-Type': 'application/json'})
    return res.end(JSON.stringify(template))
  }
  if (model === 'reject') return res.writeHead(401).end()
  if (model === 'busy') return res.writeHead(429).end()
  if (model === 'redirect') return res.writeHead(307, {Location: '/unexpected'}).end()
  if (model === 'plain') {
    res.writeHead(200, {'Content-Type': 'application/json'})
    return res.end(JSON.stringify({choices:[{message: {content: 'Hello'}}]}))
  }
  res.writeHead(200, {'Content-Type': 'text/event-stream; charset=utf-8'})
  if (model === 'other' || model.startsWith(muse)) {
    if (model.endsWith('-partial')) res.write('data: {"choices":[{"delta":{"content":"A"}}]}\n\n')
    const error = model.endsWith('-context') ? {error: 'Context length exceeded. PRIVATE_DETAIL'} : template
    return res.end('event: error\ndata: ' + JSON.stringify(error) + '\n\n')
  }
  if (model === 'invalid') return res.end('data: broken\n\n')
  if (model === 'slow') return res.write(': keepalive\n\n')
  assert.ok(model === 'test' || model === 'truncated')
  assert.equal(messages[1].content, 'Test')
  for (const content of ['测', '试']) {
    res.write('data: ' + JSON.stringify({choices:[{delta:{content}}]}) + '\r\n\r\n')
  }
  res.end(model === 'truncated' ? '' : 'data: [DONE]\n\n')
})

server.listen(0, '127.0.0.1')
await once(server, 'listening')
const child = spawn('.build/core-tests', [], {
  stdio: 'inherit',
  env: {...process.env, TOE_TEST_URL: 'http://127.0.0.1:' + server.address().port + '/v1'},
})
const timer = setTimeout(() => child.kill(), 15000)
const [code] = await once(child, 'exit')
clearTimeout(timer)
server.close()
server.closeAllConnections()
process.exitCode = code ?? 1
