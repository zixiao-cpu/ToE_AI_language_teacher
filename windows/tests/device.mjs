import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const cwd = fileURLToPath(new URL('../', import.meta.url))
execFileSync('dotnet', ['build', 'tests/Snug.Tests.csproj', '-c', 'Release', '--disable-build-servers'],
  { cwd, stdio: 'inherit' })
// Vite compiles the actual client in memory. No dev server, browser, or socket.
const bundle = await build({
  configFile: false, publicDir: false, logLevel: 'error',
  build: { write: false, target: 'es2022', lib: { entry: join(cwd, 'tests/client.ts'), formats: ['es'] } },
})
const entry = bundle[0].output.find(chunk => chunk.isEntry)
const program = join(cwd, '../.build/windows/bin/Snug.Tests/Release/net10.0/Snug.Tests.dll')
const child = spawn('dotnet', [program, '--device-test'], { cwd, stdio: ['pipe', 'pipe', 'inherit'] })
const exit = once(child, 'exit')
let receive
const replies = []
const sent = []
const key = 'test-secret-123'
globalThis.window = {
  chrome: {
    webview: {
      addEventListener(type, listener) { assert.equal(type, 'message'); receive = listener },
      postMessage(message) {
        assert.equal(typeof message, 'string')
        const { action, id } = JSON.parse(message)
        sent.push({ action, id })
        child.stdin.write(message + '\n')
      },
    },
  },
}
createInterface({ input: child.stdout }).on('line', line => {
  replies.push(line)
  receive({ data: JSON.parse(line) })
})

async function check() {
  const app = await import('data:application/javascript;base64,' + Buffer.from(entry.code).toString('base64'))
  assert.equal(app.device, 'windows')
  assert.equal(app.embedded, true)
  const ids = new Set(app.builtins.map(action => action.id))
  assert.equal(ids.size, app.builtins.length)
  for (const id of ['translate', 'rewrite', 'summary', 'ask', 'ocr']) assert.ok(ids.has(id))
  for (const id of ['run', 'selection', 'capture']) assert.ok(app.defaults[id])
  assert.equal((await app.deviceCall('info')).platform, 'windows')
  const share = await new Promise((resolve, reject) => app.watchIncoming(resolve, reject))
  assert.deepEqual(share, { type: 'text', text: '来自 Windows' })

  const signal = AbortSignal.timeout(10_000)
  const account = crypto.randomUUID()
  const baseURL = 'https://api.example.org/v1'
  const format = 'openai_chat'
  const cloud = { provider: 'cloud', baseURL, apiFormat: format, account }
  await app.deviceCall('keySet', { baseURL, format, account, key })
  assert.deepEqual(await app.discover(cloud, signal), ['sample'])
  assert.deepEqual(await app.quota(cloud, signal), { quota: 10, used: 3, remaining: 7, rpm: 1 })
  const ask = (service, model = 'sample') =>
    app.generate(service, model, [{ role: 'user', content: '你好' }], undefined, signal, () => {})
  const next = sent.length
  assert.equal(await ask(cloud), '汉字🙂')
  const { id } = sent[next]
  assert.deepEqual(sent.slice(next), [{ action: 'request', id }, { action: 'cancel', id }])
  for (const [apiFormat, answer] of [['anthropic', 'Claude'], ['openai_responses', 'Responses'], ['gemini_native', 'Gemini']]) {
    const url = apiFormat === 'gemini_native' ? baseURL + 'beta' : baseURL
    assert.equal(await ask({ provider: 'cloud', apiFormat, key, baseURL: url }), answer)
  }
  const local = { provider: 'local', baseURL: 'http://127.0.0.1:1234/v1', apiFormat: format }
  assert.equal(await ask(local, 'muse-glimmer-1.5-q4'), '回退')
  await assert.rejects(app.discover({ ...cloud, baseURL: 'https://different.example.org/v1' }, signal))
  await app.deviceCall('keyDelete', { account })
  await assert.rejects(app.discover(cloud, signal))
  assert.deepEqual(await app.importNote(), { name: '示例.md', body: '# 你好' })
  assert.equal(await app.exportNote('文档.md', '# 说明'), false)
  assert.equal(await app.pickImage(signal), 'data:image/png;base64,AAAA')
  assert.equal(await app.deviceCall('copy', { text: '中文' }), true)
  assert.ok(replies.map(line => JSON.parse(line)).some(message => message.id === id && message.error))
  assert.ok(replies.every(reply => !reply.includes(key)))
}

let timeout
try {
  const deadline = new Promise((_, reject) => {
    timeout = setTimeout(() => reject(new Error('设备契约测试超时')), 15_000)
  })
  await Promise.race([check(), deadline])
  child.stdin.end()
  const [status] = await Promise.race([exit, deadline])
  assert.equal(status, 0)
  console.log('TypeScript 客户端与 Windows C# 桥的双向契约测试通过。')
} finally {
  clearTimeout(timeout)
  if (child.exitCode == null) child.kill()
}
