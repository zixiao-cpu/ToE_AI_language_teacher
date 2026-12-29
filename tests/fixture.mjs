import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { json } from 'node:stream/consumers'

// All suites use only a loopback service on an OS-assigned port.
export async function runFixture({ binary = 'toe-smoke', auth, model, args = [], timeout = 50000, extraEnv = {} }, handle) {
  const server = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, auth)
    const body = req.url === '/v1/models' ? {} : await json(req)
    if (req.url !== '/v1/models') {
      assert.equal(body.stream, true)
      if (model) assert.equal(body.model, model)
    }
    await handle(req, res, body)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const env = { ...process.env, ...extraEnv, TOE_TEST_URL: 'http://127.0.0.1:' + server.address().port + '/v1' }
  if (model) env.TOE_TEST_MODEL = model
  const child = spawn('.build/' + binary, args, { stdio: 'inherit', env })
  const timer = setTimeout(() => child.kill(), timeout)
  try {
    const [code] = await once(child, 'exit')
    assert.equal(code, 0)
  } finally {
    clearTimeout(timer)
    server.close()
    server.closeAllConnections()
  }
}
