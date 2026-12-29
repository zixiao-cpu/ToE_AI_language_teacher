import { once } from 'node:events'
import { createServer } from 'node:http'
import { json } from 'node:stream/consumers'
import assert from 'node:assert/strict'
import { runFixture } from './fixture.mjs'
import { gateway } from '../relay/gateway.mjs'
import { Ledger } from '../relay/ledger.mjs'
import { readRoutes } from '../relay/routes.mjs'

const seen = []
const ledger = new Ledger(':memory:')
const issued = ledger.issue('desktop', 5, 10)
const upstream = createServer(async (req, res) => {
  assert.equal(req.headers.authorization, 'Bearer operator-test-only')
  assert.equal(req.url, '/v1/chat/completions')
  const body = await json(req)
  assert.equal(body.model, 'upstream-model')
  assert.equal(body.messages.at(-1).content, '测试中转模型')
  res.writeHead(200, {'Content-Type':'text/event-stream'})
  res.end('data: {"choices":[{"delta":{"content":"中转成功"}}]}\n\ndata: [DONE]\n\n')
})
async function start(server) {
  server.listen(0,'127.0.0.1')
  await once(server, 'listening')
  return 'http://127.0.0.1:' + server.address().port + '/v1'
}

const routes = readRoutes({channels:[{
  baseURL: await start(upstream), apiKeyEnv:'OPERATOR_KEY', models:{'demo-model':'upstream-model'},
}]}, {OPERATOR_KEY:'operator-test-only'})
const api = createServer(gateway(routes, ledger))
try {
  const extraEnv = { TOE_TEST_RELAY_URL: await start(api), TOE_TEST_RELAY_KEY: issued.apiKey }
  await runFixture({ args: ['--models-smoke'], timeout: 65000, auth: 'Bearer test-only', extraEnv }, (req, res, body) => {
    seen.push(req.url)
    if (req.url === '/v1/models') {
      return res.end(JSON.stringify({ data: [
        { id: 'text-embedding' }, { id: 'qwen3:8b' }, { id: 'gemma-3-27b' }, { id: 'qwen3:8b' }, { id: 'remote:cloud' },
      ] }))
    }
    assert.equal(req.url, '/v1/chat/completions')
    assert.equal(body.model, 'gemma-3-27b')
    assert.equal(body.messages.at(-1).content, '测试本地模型')
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end('data: {"choices":[{"delta":{"content":"本机成功"}}]}\n\ndata: [DONE]\n\n')
  })
  assert.deepEqual(seen, ['/v1/models', '/v1/models', '/v1/chat/completions'])
  assert.equal(ledger.list()[0].used,1)
  assert.equal(ledger.usage(issued.id)[0].outcome,'success')
  console.log('PASS only expected calls reached the local and relay fixtures')
} finally {
  for (const server of [api,upstream]) { server.close(); server.closeAllConnections() }
  ledger.close()
}
