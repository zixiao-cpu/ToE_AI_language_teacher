// Opt-in. No cloud providers or keys. Uses an isolated browser profile, a
// loopback model specified by the developer, and fixed public examples only.
import { chromium } from 'playwright-core'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { webServer } from '../web/server.mjs'

const model = process.env.TOE_TEST_MODEL
const local = process.env.TOE_TEST_URL ?? 'http://127.0.0.1:1234/v1'
const screenshots = process.argv.includes('--screens')
assert.ok(model && !/(^cloud\/|:cloud|-cloud$)/i.test(model), '请指定一个已在本机加载的 TOE_TEST_MODEL。')
const server = webServer('dist-portable', local)
server.listen(0, '127.0.0.1')
await once(server, 'listening')
let browser
try {
  browser = await chromium.launch({ executablePath: process.env.SNUG_CHROME_PATH, channel: process.env.SNUG_CHROME_PATH ? undefined : 'chrome',
    headless: true, chromiumSandbox: true })
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1100, height: 660 } })
  const button = name => page.getByRole('button', { name, exact: true })
  async function capture(name) {
    if (!screenshots) return
    await mkdir('.build/web/screens', { recursive: true })
    for (const [width, height] of [[1100, 660], [390, 844]]) {
      await page.setViewportSize({ width, height })
      await page.waitForFunction(narrow => document.querySelector('.qa-workspace').dataset.collapsed === String(narrow), width < 720)
      await page.mouse.move(0, 0)
      await page.screenshot({ path: '.build/web/screens/' + width + '-' + name + '.png', animations: 'disabled', caret: 'hide' })
    }
    await page.setViewportSize({ width: 1100, height: 660 })
  }
  const messages = []
  page.on('request', req => {
    if (req.url().endsWith('/chat/completions') || req.url().endsWith('/completions')) messages.push(req.postDataJSON())
  })
  page.setDefaultTimeout(6000)
  await page.goto('http://127.0.0.1:' + server.address().port + '/')
  await button('模型').click()
  await button('添加渠道').click()
  await page.locator('#channel-url').fill(local)
  await page.locator('.model-advanced').click()
  await page.locator('.model-advanced-fields textarea').fill(model)
  await page.locator('.model-check input').check()
  await button('保存并使用').click()
  await page.locator('dialog[open]').waitFor({ state: 'hidden' })
  await button('工作台').click()
  const translate = async (sample, target, script) => {
    await page.locator('[aria-label="译文语言"]').selectOption(target)
    await page.locator('.toe-input textarea').fill(sample)
    await page.locator('.toe-input .toe-primary').click()
    await page.locator('.toe-output[aria-busy=false] :is(.toe-result, [role=alert])').waitFor({ timeout: 370000 })
    const result = await page.locator('.toe-output :is(.toe-result, [role=alert])').innerText()
    assert.equal(await page.locator('.toe-output [role=alert]').count(), 0, result)
    assert.match(result, script)
    console.log('PASS', sample, '→', result.slice(0, 150))
  }
  const sample = 'The release was delayed by two weeks.'
  await translate(screenshots ? sample + '\n\nThe team used the extra time to test the new editor on phones and laptops. Readers can now move between sections without losing their notes.' : sample, 'zh', /\p{Script=Han}/u)
  await capture('translation')
  await translate('我喜欢读书。', 'en', /[a-z]/i)
  await button('问答').click()
  const ask = async (text, count) => {
    await page.locator('.qa-composer textarea').fill(text)
    await button('发送问题').click()
    await page.waitForFunction(n => !!document.querySelector('.qa-error') ||
      document.querySelectorAll('.qa-turn .qa-tools').length === n, count, { timeout: 370000 })
    const error = page.locator('.qa-error')
    if (await error.count()) throw new Error(await error.innerText())
    const answer = await page.locator('.qa-answer').last().innerText()
    assert.match(answer, /\p{Script=Han}/u)
    console.log('PASS', text, '→', answer.slice(0, 160))
  }
  await ask('The sea was still half asleep. 这里的 still 是什么意思？请用一句中文回答。', 1)
  await ask('去掉它会有什么变化？请用一句中文回答。', 2)
  await capture('conversation')
  const turns = messages.filter(m => m.messages).at(-1).messages
  assert.deepEqual(turns.map(m => m.role), ['user', 'assistant', 'user'])
  assert.ok(messages.every(m => m.model === model))
  console.log('PASS local model identity, multi-turn context and streaming through Chrome')
} finally {
  await browser?.close()
  server.closeAllConnections()
  server.close()
}
