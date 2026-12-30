import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const windows = dirname(dirname(fileURLToPath(import.meta.url)))
const cache = resolve(windows, '../.build/windows')

// The 96 DPI fast and reverse runs on both architectures produced the same
// PNG. Verify how Chrome decodes that exact Windows crop at each handoff.
async function checkCapture(image) {
  await image.waitFor()
  const { width, height, url, rgb, opaque } = await image.evaluate(async img => {
    await img.decode()
    const width = img.naturalWidth, height = img.naturalHeight
    if (width !== 256 || height !== 144) return { width, height }
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0)
    const pixels = ctx.getImageData(0, 0, width, height).data
    return {
      width, height, url: img.src,
      rgb: Array.from(pixels.filter((_, i) => i % 4 !== 3)),
      opaque: pixels.every((value, i) => i % 4 !== 3 || value === 255),
    }
  })
  assert.deepEqual([width, height], [256, 144])
  assert.ok(opaque && url.startsWith('data:image/png;base64,'))
  const sha = data => createHash('sha256').update(data).digest('hex')
  assert.equal(sha(Buffer.from(url.split(',')[1], 'base64')), '61a8dfd39475e5694079350632ec912df32090114cf3d43aac07b78da4aa86dc')
  assert.equal(sha(Buffer.from(rgb)), 'db1483f904db08c2332bdd3638ebeaeebaa4d4c490edf056e7854a4608ae8ed2')
  return url
}

const args = process.argv.slice(2)
const localTest = args.includes('--local-model')
const localURL = 'http://127.0.0.1:1234/v1'
const localID = process.env.TOE_TEST_MODEL
// Each step can issue a second 600 s request for the Muse Glimmer fallback.
const localStepTimeout = 2 * 600_000 + 10_000
const samples = [
  'The release was delayed by two weeks.',
  '我喜欢读书。',
  'The sea was still half asleep. 这里的 still 是什么意思？请用一句中文回答。',
  '去掉它会有什么变化？请用一句中文回答。',
]
if (localTest) {
  assert.ok(process.env.TOE_TEST_URL === localURL, '请显式设置 TOE_TEST_URL=http://127.0.0.1:1234/v1。')
  assert.ok(localID && /^[a-z0-9][a-z0-9._:/-]{0,191}$/i.test(localID) &&
    !/(?:^|[:/.-])cloud(?:$|[:/.-])|\/\/|\.\./i.test(localID), '请指定已加载的本机 TOE_TEST_MODEL。')
}
const archives = args.filter(arg => !arg.startsWith('--')).map(file => resolve(file))
assert.ok(archives.length && archives.every(arg => /-windows-(x64|arm64)\.zip$/.test(arg)),
  '请指定本机编译的 Windows ZIP。使用此测试会运行包内的托管代码。')
execFileSync('dotnet', ['build', 'tests/packaged/Snug.Packaged.csproj', '-c', 'Release', '--disable-build-servers',
  ...(localTest ? ['--no-restore'] : [])],
  { cwd: windows, stdio: 'inherit' })
const runner = join(cache, 'bin/Snug.Packaged/Release/net10.0/Snug.Packaged.dll')
const screenshots = process.argv.includes('--screens')
const sampleKey = 'test-only-' + crypto.randomUUID()

// No mock server, API key or discovery in this mode. The C# test host separately
// restricts its production HTTP transport to the same loopback address and port.
function localService() {
  const requests = []
  return {
    url: localURL, requests, close() {},
    inspect(id, action, payload) {
      assert.ok(['info', 'ready', 'dirty', 'cancel', 'request'].includes(action), '本机模型测试禁止其他设备操作。')
      if (action !== 'request') return
      const { baseURL, path, format, method, account, key } = payload
      assert.ok(!key && !account && baseURL === localURL && format === 'openai_chat' && method === 'POST',
        '只允许无密钥的本机 OpenAI Chat 请求。')
      const body = JSON.parse(payload.body)
      assert.ok(body.model === localID && body.stream === true, '模型 ID 或流式请求与预期不符。')
      if (path === '/chat/completions') {
        const index = requests.filter(r => r.path === path).length
        const messages = body.messages
        assert.ok(index < samples.length && Array.isArray(messages) &&
          messages.every(m => typeof m.content === 'string' && ['system', 'user', 'assistant'].includes(m.role)) &&
          messages.at(-1)?.role === 'user' && messages.at(-1).content === samples[index],
          '只允许按顺序发送固定的翻译和问答样本。')
      } else {
        const previous = requests.at(-1)
        assert.ok(path === '/completions' && /(^|\/)muse-glimmer-1\.5-[^/]+$/i.test(localID) &&
          previous?.path === '/chat/completions' && typeof body.prompt === 'string' &&
          body.prompt.includes(previous.body.messages.at(-1).content), '只允许同一本机模型的模板兼容重试。')
      }
      requests.push({ id, path, body, started: performance.now() })
    },
  }
}

// Local deterministic HTTP server. The production HttpClient, decoder, cancel
// handling and account resolution are exercised, not simulated by page scripts.
async function service() {
  const requests = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const part of req) chunks.push(part)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined
    const entry = { path: req.url, authorized: req.headers.authorization === 'Bearer ' + sampleKey, body }
    requests.push(entry)
    res.on('close', () => { entry.closed = true })
    function json(value, status = 200) {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(value))
    }
    if (req.url === '/v1/models') return json({ data: [{ id: 'local-vision' }, { id: 'embedding-only' }] })
    if (req.url !== '/v1/chat/completions') return json({}, 404)
    const input = body.messages.at(-1).content
    if (input === '拒绝请求') return json({ error: sampleKey }, 401)
    if (input === '重定向') {
      res.writeHead(307, { Location: '/should-not-follow' })
      return res.end()
    }
    const reply = Array.isArray(input) ? '|内容|数值|\n|---|---|\n|温度|18|' :
      input === '停止请求' ? '正在生成' : '已收到，早上好🙂'
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
    const event = value => 'data: ' + JSON.stringify({ choices: [{ delta: { content: value } }] }) + '\n\n'
    if (input === '回显测试') {
      res.write(event('token=' + sampleKey.slice(0, 14)))
      await delay(70)
      return res.end(event(sampleKey.slice(14)) + 'data: [DONE]\n\n')
    }
    const bytes = Buffer.from(event(reply))
    // Deliberately split a CJK character. Leave the socket open after [DONE].
    const split = bytes.indexOf(Buffer.from(reply)) + 1
    res.write(bytes.subarray(0, split))
    await delay(30)
    if (res.destroyed) return
    res.write(bytes.subarray(split))
    if (input !== '停止请求') res.write('data: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    url: 'http://127.0.0.1:' + server.address().port + '/v1', requests,
    close() { server.closeAllConnections(); server.close() },
  }
}

async function eventually(read, condition, label) {
  for (let i = 0; i < 100; i++) {
    if (condition(await read())) return
    await delay(40)
  }
  assert.fail(label)
}

async function exerciseLocal({ page, arch, model, replies, state, screen, tab, button, run, source }) {
  const timeout = localStepTimeout
  await tab('模型')
  await page.locator('.model-heading .toe-primary').click()
  await page.locator('#channel-url').fill(model.url)
  assert.equal(await page.locator('#channel-key').inputValue(), '')
  await page.locator('.model-advanced').click()
  await page.locator('.model-advanced-fields textarea').fill(localID)
  await page.locator('.model-check input').check()
  await button('保存并使用').click()
  await page.locator('dialog[open]').waitFor({ state: 'hidden' })
  assert.equal(model.requests.length, 0, '手动指定渠道时不应发起网络请求')

  async function verify(start, label, answer) {
    await eventually(state, s => s.active === 0, '模型请求完成后连接未释放')
    const segment = model.requests.slice(start)
    assert.ok(segment.length === 1 || segment.length === 2, label + ' 请求数量异常')
    assert.equal(segment[0].path, '/chat/completions')
    if (segment.length === 2) assert.equal(segment[1].path, '/completions')
    const received = replies.filter(part => part.id === segment.at(-1).id)
    const header = received.find(part => part.head)?.head
    assert.ok(header?.status === 200 && header.contentType === 'text/event-stream', label + ' 缺少 SSE 响应头')
    const chunks = received.filter(part => part.chunk)
    assert.ok(chunks.length, label + ' 未收到模型增量')
    // Check the actual bridge stream independently of the rendered text. The
    // client can close after finish_reason=stop, before a subsequent [DONE].
    const events = chunks.map(part => part.chunk).join('').split(/\r\n?|\n/)
    const ended = events.some(line => {
      if (!line.startsWith('data:')) return false
      const raw = line.slice(5).trim()
      if (raw === '[DONE]') return true
      try { return JSON.parse(raw).choices?.[0]?.finish_reason === 'stop' }
      catch { return false }
    })
    assert.ok(ended, label + ' 在收到完成事件前断开')
    const elapsed = Math.round((performance.now() - segment[0].started) / 1000)
    console.log('PASS', arch, label, segment.at(-1).path, elapsed + ' s', chunks.length + ' chunks', answer.slice(0, 160))
    return segment[0].body.messages
  }

  await tab('工作台')
  async function translate(index, language, expected, label) {
    await page.locator('[aria-label="译文语言"]').selectOption(language)
    await source().fill(samples[index])
    const start = model.requests.length
    await run()
    const result = page.locator('.toe-output[aria-busy=false] :is(.toe-result, [role=alert])')
    await result.first().waitFor({ timeout })
    const text = await result.first().innerText()
    assert.equal(await page.locator('.toe-output [role=alert]').count(), 0, text)
    assert.match(text, expected)
    await verify(start, label, text)
  }
  await translate(0, 'zh', /(?:两|二|2)\s*个?\s*(?:周|星期|礼拜)|(?:14|十四)\s*天/u, '英译中')
  await screen('local-translation')
  await translate(1, 'en', /\bread(?:ing)?\b/i, '中译英')

  await tab('问答')
  async function ask(index, count) {
    const start = model.requests.length
    await page.locator('.qa-composer textarea').fill(samples[index])
    await button('发送问题').click()
    await page.waitForFunction(n => !!document.querySelector('.qa-error') ||
      document.querySelectorAll('.qa-turn .qa-tools').length === n, count, { timeout })
    const error = page.locator('.qa-error')
    if (await error.count()) throw new Error(await error.innerText())
    const answer = await page.locator('.qa-answer').last().innerText()
    assert.match(answer, /\p{Script=Han}/u)
    const messages = await verify(start, '问答第 ' + count + ' 轮', answer)
    return { answer, messages }
  }
  const first = await ask(2, 1)
  const second = await ask(3, 2)
  const history = second.messages.filter(item => item.role !== 'system')
  assert.deepEqual(history.map(m => m.role), ['user', 'assistant', 'user'])
  assert.equal(history[0].content, samples[2])
  assert.equal(history[2].content, samples[3])
  const words = text => text.replace(/[^\p{Letter}\p{Number}]/gu, '')
  assert.equal(words(history[1].content), words(first.answer), '第二轮未带上完整的第一轮答案')
  await screen('local-conversation')
  console.log('PASS', arch, localID, '本机模型、双向翻译、两轮问答和上下文传递')
}

async function execute(browser, archive) {
  const model = localTest ? localService() : await service()
  const arch = archive.endsWith('-x64.zip') ? 'x64' : 'arm64'
  const command = process.env['SNUG_DOTNET_' + arch.toUpperCase()] ?? 'dotnet'
  const child = spawn(command, [runner, archive, model.url], { stdio: ['pipe', 'pipe', 'inherit'] })
  const exit = once(child, 'exit')
  const pipe = createInterface({ input: child.stdout })
  let page, context, stateReply, startReply
  const started = new Promise(resolve => { startReply = resolve })
  const send = object => child.stdin.write(JSON.stringify(object) + '\n')
  const replies = []
  const commands = []
  const errors = []
  let dispatch = Promise.resolve()
  function state() {
    assert.equal(stateReply, undefined)
    return new Promise(resolve => {
      const timeout = setTimeout(() => {
        stateReply = undefined
        resolve({ error: '状态应答超时' })
      }, 2000)
      stateReply = value => { clearTimeout(timeout); resolve(value) }
      send({ op: 'state' })
    })
  }
  pipe.on('line', line => {
    const entry = JSON.parse(line)
    if (entry.op === 'start') startReply(entry)
    else if (entry.op === 'state') { stateReply?.(entry); stateReply = undefined }
    else if (entry.op === 'message') {
      const data = JSON.parse(entry.json)
      replies.push(data)
      const target = page
      dispatch = dispatch.then(() => target.evaluate(data => window.snugDeliver(data), data))
        .catch(error => { if (!target.isClosed()) errors.push(error.message) })
    }
  })
  const deadline = setTimeout(() => { if (child.exitCode == null) child.kill() },
    localTest ? samples.length * localStepTimeout + 40_000 : 120_000)
  try {
    const site = await Promise.race([started, exit.then(() => { throw new Error('启动托管测试宿主失败') })])
    assert.equal(site.arch.toLowerCase(), arch)
    const headers = Object.fromEntries(site.headers.trim().split('\r\n').map(header => {
      const i = header.indexOf(':')
      return [header.slice(0, i), header.slice(i + 1).trim()]
    }))
    assert.match(headers['Content-Security-Policy'], /connect-src 'none'/)
    const dimensions = arch === 'arm64' ? [1140, 720, 1.5] : [1024, 620, 2]
    context = await browser.newContext({
      locale: 'zh-CN', viewport: { width: dimensions[0], height: dimensions[1] }, deviceScaleFactor: dimensions[2],
    })
    await context.route('**/*', route => {
      const item = site.entries[route.request().url()]
      if (!item || route.request().method() !== 'GET') return route.abort()
      return route.fulfill({ status: 200, body: Buffer.from(item.bytes, 'base64'), contentType: item.mime, headers })
    })
    await context.exposeBinding('postToCSharp', ({ frame }, json) => {
      assert.equal(frame, page.mainFrame())
      assert.equal(frame.url(), site.home)
      const { id, action, payload } = JSON.parse(json)
      if (localTest) {
        try { model.inspect(id, action, payload) }
        catch (error) {
          errors.push(error.message)
          return frame.evaluate(message => window.snugDeliver(message), { id, error: error.message })
        }
      }
      commands.push({ id, action, account: payload.account, temporary: !!payload.key })
      send({ op: 'message', source: frame.url(), json })
    })
    // The transport alone stands in for WebView2. All assets are read through
    // the packaged EmbeddedSite.Open and all device calls reach the packaged Bridge.
    await context.addInitScript(() => {
      const listeners = new Set()
      const channel = {
        addEventListener(type, callback) { if (type === 'message') listeners.add(callback) },
        removeEventListener(type, callback) { if (type === 'message') listeners.delete(callback) },
        postMessage(message) { void window.postToCSharp(message) },
      }
      Object.defineProperty(window.chrome, 'webview', { value: channel })
      window.snugDeliver = data => { for (const callback of listeners) callback({ data }) }
    })
    const open = async () => {
      page = await context.newPage()
      page.on('pageerror', error => errors.push(error.message))
      page.setDefaultTimeout(6500)
      await page.goto(site.home)
      await page.locator('[data-platform=windows] .toe-tabs').waitFor()
      assert.equal(await page.title(), 'toe-AI 工作台')
      assert.equal(await page.locator('.toe-header .toe-brand').textContent(), 'toe-AI')
    }
    const button = (name, root = page) => root.getByRole('button', { name, exact: true })
    const tab = name => button(name, page.locator('.toe-tabs')).click()
    const confirm = name => button(name, page.locator('dialog[open]').last()).click()
    const run = () => page.locator('.toe-input .toe-primary').click()
    const source = () => page.locator('.toe-input textarea')
    const wait = (selector, text) => page.locator(selector).filter({ hasText: text }).first().waitFor()
    const screen = async label => {
      if (!screenshots) return
      await mkdir(join(cache, 'screens'), { recursive: true })
      await page.screenshot({ path: join(cache, 'screens', site.version + '-' + arch + '-' + label + '.png'),
        animations: 'disabled', caret: 'hide', scale: 'css' })
    }
    const fit = async label => {
      const size = await page.evaluate(() => {
        const html = document.documentElement
        return { width: html.scrollWidth - html.clientWidth, height: html.scrollHeight - html.clientHeight }
      })
      assert.ok(size.width <= 1 && size.height <= 1, label + ' 窗口超出可视范围 ' + JSON.stringify(size))
    }
    await open()
    await eventually(state, value => value.ready, '未收到 ready')
    assert.equal(await page.evaluate(() => navigator.serviceWorker.getRegistrations().then(list => list.length)), 0)
    assert.equal(await page.evaluate(async () => {
      try { await fetch('/'); return false } catch { return true }
    }), true)
    assert.equal(model.requests.length, 0)
    await fit('首次启动')
    console.log('PASS', arch, site.version, '包内页面、资源、CSP 和原生握手')
    if (localTest) {
      await exerciseLocal({ page, arch, model, replies, state, screen, tab, button, run, source })
      assert.deepEqual(errors, [])
      return
    }
    // Mirror the actual --self-test on a fresh profile before any model is configured.
    for (const dirty of [true, false]) {
      await page.evaluate(dirty => window.chrome.webview.postMessage(JSON.stringify({
        id: dirty ? 9007199254740990 : 9007199254740989, action: 'dirty', payload: { dirty },
      })), dirty)
      await eventually(state, value => value.dirty === dirty, '页面未同步编辑状态')
    }
    send({ op: 'share', text: '桌面取词🙂' })
    await page.waitForFunction(() => document.querySelector('dialog[open] blockquote')?.textContent === '桌面取词🙂')
    await page.evaluate(() => document.querySelector('dialog[open] .toe-primary')?.click())
    await page.waitForFunction(() => document.querySelector('.toe-input textarea')?.value === '桌面取词🙂'
      && !document.querySelector('dialog[open]'))
    send({ op: 'image' })
    await page.waitForFunction(() => document.querySelector('dialog[open] img.snug-incoming')?.naturalWidth > 0)
    await confirm('取消')
    // Exercise the actual bundle and C# queue while an invalid settings
    // draft is on screen. A failed save must not consume either share.
    await button('设置').click()
    await button('模型设置').click()
    const address = page.locator('label.toe-field').filter({ hasText: 'API 地址' }).locator('input')
    const previousURL = await address.inputValue()
    const modelName = page.locator('#toe-model')
    const previousName = await modelName.inputValue()
    await modelName.fill('fixture-pending')
    await address.fill('地址未完成')
    send({ op: 'share', text: '设置页排队的选区' })
    send({ op: 'capture' })
    await wait('.toe-preferences [role=status]', '已暂存分享内容')
    await fit('有待接收内容的模型设置')
    await button('保存设置').click()
    await wait('.toe-preferences [role=status]', '请输入完整的 API 地址')
    assert.equal(await page.locator('dialog[open]').count(), 0)
    assert.equal(await modelName.inputValue(), 'fixture-pending')
    await address.fill(previousURL)
    await modelName.fill(previousName)
    await wait('dialog[open] blockquote', '设置页排队的选区')
    await confirm('在工作台打开')
    await button('取消', page.getByRole('dialog', { name: '替换工作台内容？' })).click()
    await checkCapture(page.locator('dialog[open] img.snug-incoming'))
    await confirm('取消')
    await page.locator('dialog[open]').first().waitFor({ state: 'hidden' })
    assert.equal(await page.locator('.toe-app').getAttribute('data-page'), 'models')
    assert.equal(await address.inputValue(), previousURL)
    assert.equal(await modelName.inputValue(), previousName)
    assert.equal(await source().inputValue(), '桌面取词🙂')
    assert.equal(model.requests.length, 0)
    await tab('工作台')
    console.log('PASS', arch, '设置保存失败后保留选区和截图，取消后保留原页面和工作台，模型请求为零')
    await button('清空原文').click()
    await page.waitForFunction(() => document.querySelector('.toe-input textarea')?.value === '')
    assert.equal(model.requests.length, 0)
    await tab('模型')
    await page.locator('.model-heading .toe-primary').click()
    await page.locator('#channel-url').fill(model.url)
    await page.locator('#channel-key').fill(sampleKey)
    await page.locator('dialog[open] footer .toe-primary').click()
    await page.locator('.model-form').waitFor({ state: 'hidden' })
    await wait('.model-row', 'local-vision')
    assert.equal(model.requests.length, 1)
    assert.equal(model.requests[0].authorized, true)
    const account = commands.find(c => c.action === 'keySet')?.account
    assert.ok(account)
    await tab('工作台')
    send({ op: 'share', text: 'Good morning.' })
    await confirm('在工作台打开')
    await page.waitForFunction(() => document.querySelector('.toe-input textarea')?.value === 'Good morning.')
    assert.equal(model.requests.length, 1)
    await run()
    await wait('.toe-result', '已收到，早上好🙂')
    await eventually(state, value => !value.error && value.active === 0, 'SSE 完成后未释放连接')
    const first = commands.filter(c => c.action === 'request').at(-1)
    assert.equal(first.account, account)
    assert.ok(!first.temporary && model.requests.at(-1).authorized)
    assert.ok(commands.some(c => c.action === 'cancel' && c.id === first.id))
    await button('复制', page.locator('.toe-output')).click()
    await eventually(state, value => value.copied === '已收到，早上好🙂', '复制请求未到达原生端')
    await screen('workbench')
    await fit('工作台')
    for (const [width, height] of [[680, 460], [540, 400], [1024, 640]]) {
      await page.setViewportSize({ width, height })
      await page.waitForFunction(w => window.innerWidth === w, width)
      await fit('工作台 ' + width)
    }
    await source().fill('停止请求')
    await run()
    await wait('.toe-result', '正在生成')
    await run()
    await page.locator('.toe-output[aria-busy=false]').waitFor()
    await eventually(state, value => !value.error && value.active === 0, '停止未取消真实 HTTP 请求')
    for (const [input, expected] of [['拒绝请求', '401'], ['重定向', '307']]) {
      await source().fill(input)
      await run()
      await wait('.toe-result-message', expected)
      assert.ok(!(await page.locator('body').innerText()).includes(sampleKey))
    }
    assert.ok(!model.requests.some(req => req.path === '/should-not-follow'))
    for (const head of ['甲'.repeat(7997) + '。\n', '甲'.repeat(7995) + '🎉。\n']) {
      const tail = '乙'.repeat(491) + '尾声。'
      // Real browser insertion of a newline can emit several input events.
      // A programmatic value assignment plus one event misses this regression.
      await source().fill(head + tail)
      assert.equal((head + tail).length, 8493)
      await eventually(() => page.locator('.toe-input .passages select option').count(),
        count => count === 2, '输入 8493 个 UTF-16 单元后丢失尾段')
      assert.ok(await source().inputValue() === head, '首段的 Unicode 或换行发生变化')
      await button('下一段').click()
      assert.ok(await source().inputValue() === tail, '第二段的 494 个字符没有完整保留')
      await button('清空原文').click()
      await page.locator('dialog[open] .toe-primary').click()
    }
    console.log('PASS', arch, '长文 8493，换行、表情与两段切换')
    await source().fill('回显测试')
    await run()
    await page.locator('.toe-output[aria-busy=false]').waitFor()
    assert.ok(!(await page.locator('body').innerText()).includes(sampleKey), '模型分段回显的凭据出现在 UI 中')
    await wait('.toe-result-message', '密钥')
    assert.ok(!replies.some(m => m.chunk?.includes(sampleKey.slice(0, 14))), '密钥前缀已进入工作台')
    const firstPage = 'A'.repeat(7999)
    const secondPage = '👋' + 'B'.repeat(492)
    await source().fill(firstPage + secondPage)
    await button('下一段').click()
    assert.equal(await source().inputValue(), secondPage)
    await run()
    await wait('.toe-result', '已收到，早上好🙂')
    assert.equal(model.requests.at(-1).body.messages.at(-1).content, secondPage)
    await button('上一段').click()
    assert.equal(await source().inputValue(), firstPage)
    await button('清空原文').click()
    await page.locator('dialog[open] .toe-primary').click()
    send({ op: 'share', text: firstPage + secondPage })
    await confirm('在工作台打开')
    await button('下一段').click()
    assert.equal(await source().inputValue(), secondPage)
    await button('清空原文').click()
    await page.locator('dialog[open] .toe-primary').click()
    await source().fill('图片输入前的草稿')
    console.log('PASS', arch, '选词、凭据引用、HTTP 鉴权、流式中文、完成与停止、拒绝重定向')
    send({ op: 'share', text: '不替换已有内容' })
    await confirm('在工作台打开')
    await confirm('取消')
    assert.equal(await source().inputValue(), '图片输入前的草稿')
    const requestsBeforeCapture = model.requests.length
    send({ op: 'capture' })
    const preview = await checkCapture(page.locator('dialog[open] img.snug-incoming'))
    await screen('capture-preview')
    assert.equal(model.requests.length, requestsBeforeCapture)
    await confirm('在工作台打开')
    await confirm('替换内容')
    assert.equal(await checkCapture(page.locator('.conversion-image')), preview)
    assert.equal(model.requests.length, requestsBeforeCapture)
    await run()
    await page.locator('.conversion-grid table').waitFor()
    assert.equal(model.requests.length, requestsBeforeCapture + 1)
    assert.equal(model.requests.at(-1).body.messages.at(-1).content[1].image_url.url, preview)
    console.log('PASS', arch, '原生框选样图、预览和工作台 36,864 个像素、执行前零请求和执行后单次原图交付')
    await tab('箱子')
    await button('我的收藏').click()
    await button('导入').click()
    await confirm('导入')
    const editor = page.locator('.vault-editor')
    await editor.waitFor()
    await editor.fill('导出草稿🙂')
    await eventually(state, value => value.dirty === true, '编辑未进入关闭保护')
    await eventually(state, value => value.hasDraft === true, '编辑未在 C# 中留下内存快照')
    assert.equal((await state()).exported, null, '未请求导出时写入了 Markdown 文件')
    await button('导出 Markdown').click()
    await eventually(state, value => value.exported === '导出草稿🙂', '文件落盘不完整')
    await button('保存修改').click()
    await wait('.vault-reader .md-body', '导出草稿🙂')
    await eventually(state, value => value.dirty === false, '保存后未解除关闭保护')
    assert.equal((await state()).hasDraft, false, '保存后未释放内存草稿')
    await screen('vault')
    await fit('箱子')
    assert.ok(replies.every(message => !JSON.stringify(message).includes(sampleKey)))
    await dispatch
    await page.close()
    await open()
    await tab('工作台')
    await source().fill('Restart test')
    await run()
    await wait('.toe-result', '已收到，早上好🙂')
    assert.ok(commands.filter(c => c.action === 'request').at(-1).account === account)
    await tab('模型')
    await page.locator('.model-side-list button').filter({ hasText: '127.0.0.1' }).last().click()
    await button('移除').click()
    await confirm('移除')
    await eventually(() => commands, rows => rows.some(c => c.action === 'keyDelete' && c.account === account), '未清除原生密钥')
    await tab('箱子')
    await button('我的收藏').click()
    await page.locator('.vault-index .vault-list button').first().click()
    await wait('.vault-reader .md-body', '导出草稿🙂')
    await button('添加备注').click()
    const latest = '进程中断前的最后一份草稿🌈'
    const count = commands.filter(c => c.action === 'vaultDraft').length
    await page.locator('.vault-editor').fill(latest)
    await eventually(() => commands, rows => rows.filter(c => c.action === 'vaultDraft').length > count,
      '没有更新内存草稿')
    await eventually(state, s => s.dirty && s.hasDraft, '内存草稿更新失败')
    send({ op: 'disconnect' })
    send({ op: 'message', source: site.home,
      json: JSON.stringify({ id: 9999, action: 'dirty', payload: { dirty: false } }) })
    const frozen = await state()
    assert.ok(frozen.disconnected && frozen.dirty && frozen.hasDraft)
    assert.equal(frozen.exported, '导出草稿🙂', '程序中断后不应自动覆盖旧文件')
    send({ op: 'recover' })
    const saved = await state()
    assert.match(saved.exportedName, /-草稿\.md$/u)
    assert.equal(saved.exported, latest)
    assert.ok(saved.dirty && saved.hasDraft)
    assert.deepEqual(errors, [])
    console.log('PASS', arch, '原图、Markdown、关闭保护、页面重开、密钥删除、进程中断时另存内存草稿')
  } catch (error) {
    if (page && !page.isClosed()) {
      const content = await page.locator('body').innerText().catch(() => '')
      console.error(content.replaceAll(sampleKey, '***').slice(-550))
    }
    throw error
  } finally {
    clearTimeout(deadline)
    await context?.close()
    model.close()
    child.stdin.end()
    const status = await Promise.race([exit, delay(6000, [null], { ref: false })])
    if (status[0] == null && child.exitCode == null) child.kill()
    assert.equal(status[0], 0, '关闭测试宿主时有未完成请求')
  }
}

// An isolated fresh profile only. Do not disable Chrome's browser sandbox.
const browser = await chromium.launch({ channel: 'chrome', headless: true, chromiumSandbox: true })
try {
  for (const archive of archives) await execute(browser, archive)
} finally {
  await browser.close()
}
