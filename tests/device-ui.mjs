// Run after a portable build. Both browser assets and all simulated host data
// stay local. This exercises Chromium interaction, not Windows OS integration.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { fixture, image, secret, simulatedDevice } from './browser-fixture.mjs'

assert.ok(!process.argv[2] || process.argv[2] === 'windows')
const path = process.env.SNUG_CHROME_PATH || ({
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  linux: '/usr/bin/google-chrome',
  win32: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
})[process.platform]
const server = await fixture()
const errors = []
const source = '甲'.repeat(7995) + '🎉。\n'
const tail = '乙'.repeat(491) + '尾声。'
const full = source + tail
assert.equal(full.length, 8493)
const button = (root, name) => root.getByRole('button', { name, exact: true })
const tab = (page, name) => button(page.locator('.toe-tabs'), name).click()
const modal = (page, name) => page.getByRole('dialog', { name, exact: true })
const focused = (page, selector) => page.waitForFunction(css => document.activeElement?.matches(css), selector)
  .catch(async error => {
    const current = await page.evaluate(() => [innerWidth, innerHeight, document.activeElement?.tagName, document.activeElement?.className])
    throw new Error('Expected focus on ' + selector + ', found ' + current.join(' '), { cause: error })
  })
const noModal = page => page.locator('dialog[open]').first().waitFor({ state: 'hidden' })
const requests = page => page.evaluate(() => window.hostCalls
  .filter(c => c.action === 'request' && c.payload.body).map(c => JSON.parse(c.payload.body)))
const dirty = (page, value) => page.waitForFunction(value =>
  window.hostCalls.filter(c => c.action === 'dirty').at(-1)?.payload.dirty === value, value)
const currentDraft = (page, body) => page.waitForFunction(body =>
  window.hostDraft?.name === '导入.md' && window.hostDraft.body === body, body)
const draftEvents = page => page.evaluate(() => window.hostCalls
  .filter(c => ['dirty', 'vaultDraft'].includes(c.action))
  .map(c => c.action === 'dirty' ? c.payload.dirty : c.action))
async function cleared(page) {
  await dirty(page, false)
  assert.equal(await page.evaluate(() => window.hostDraft), undefined)
  assert.equal((await draftEvents(page)).at(-1), false)
}
const ignoredKeys = (input, code) => input.evaluate((node, code) => {
  for (const extra of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }]) {
    node.dispatchEvent(new KeyboardEvent('keydown', { code, key: code, bubbles: true, ctrlKey: true, ...extra }))
  }
}, code)

async function reachable(locator) {
  await locator.scrollIntoViewIfNeeded()
  const check = await locator.evaluate(element => {
    const box = element.getBoundingClientRect()
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
    return box.width >= 20 && box.height >= 20 && element.contains(hit) ? '' :
      [element.className, element.getAttribute('aria-label'), box.width, box.height, hit?.className].join(' ')
  })
  assert.equal(check, '', 'control is clipped or covered: ' + check)
}

async function workbench(page) {
  const input = page.locator('.toe-input textarea')
  const range = modal(page, '全文选段')
  const edit = range.locator('textarea')
  const result = page.locator('.toe-output .toe-result')
  const choose = () => button(page, '全文选段').click()
  const close = () => page.keyboard.press('Escape')
  await focused(page, '.toe-input textarea')
  // Do not use a synthetic one-event DOM assignment. Chromium emits multiple
  // input events when inserting a multiline text through the keyboard.
  await input.fill(full)
  assert.equal(await input.inputValue(), source)
  assert.equal(await page.locator('.toe-input .passages option').count(), 2)
  await button(page, '下一段').click()
  assert.equal(await input.inputValue(), tail)
  await ignoredKeys(input, 'Enter')
  assert.equal((await requests(page)).length, 0)
  await input.press('Control+Enter')
  await result.filter({ hasText: '宿主返回' }).waitFor()
  assert.deepEqual((await requests(page)).map(call => call.messages.at(-1).content), [tail])
  await tab(page, '问答')
  await focused(page, '.qa-composer textarea')
  await tab(page, '工作台')
  await focused(page, '.toe-input textarea')
  await choose()
  assert.equal(await edit.inputValue(), full)
  await edit.fill('暂未应用的修改')
  await page.evaluate(() => window.sendHost({ type: 'text', text: '稍后打开的文字' }))
  await close()
  await modal(page, '放弃全文修改？').waitFor()
  await close()
  await focused(page, '.passage-full')
  assert.equal(await edit.inputValue(), '暂未应用的修改')
  await close()
  await button(modal(page, '放弃全文修改？'), '放弃修改').click()
  await button(modal(page, '接收文字'), '在工作台打开').click()
  await modal(page, '替换工作台内容？').waitFor()
  await close()
  await noModal(page)
  await focused(page, '.toe-input textarea')
  assert.equal(await input.inputValue(), tail)
  await result.waitFor()

  await choose()
  await edit.fill(source + '改写后的新段落')
  await button(range, '使用本段').click()
  await button(page, '下一段').click()
  assert.equal(await input.inputValue(), '改写后的新段落')
  for (const restore of [false, true]) {
    await button(page, '本次记录').click()
    const record = page.locator('.toe-restore').first()
    assert.equal(await record.locator('strong').textContent(), tail)
    await record.click()
    const replace = modal(page, '替换工作台内容？')
    await button(replace, restore ? '替换内容' : '取消').click()
    await noModal(page)
    await focused(page, '.toe-input textarea')
    assert.equal(await input.inputValue(), restore ? tail : '改写后的新段落')
    assert.equal(await result.isVisible(), restore)
  }
  await button(page, '上一段').click()
  assert.equal(await input.inputValue(), source)
  await button(page, '下一段').click()
  await result.waitFor()
  await choose()
  assert.equal(await edit.inputValue(), full)
  const offsets = range.locator('input[type=number]')
  await offsets.first().fill('7997') // Low surrogate of the emoji.
  await offsets.last().fill('8001')
  assert.equal(await button(range, '使用本段').isDisabled(), true)
  await offsets.first().fill('7996')
  await button(range, '使用本段').click()
  assert.equal(await input.inputValue(), '🎉。\n乙乙')
  await input.press('Control+Enter')
  await result.waitFor()
  assert.deepEqual((await requests(page)).map(call => call.messages.at(-1).content), [tail, '🎉。\n乙乙'])
  await button(page, '本次记录').click()
  await page.locator('.toe-restore').first().click()
  await button(modal(page, '替换工作台内容？'), '替换内容').click()
  assert.equal(await input.inputValue(), '🎉。\n乙乙')
  await choose()
  assert.equal(await edit.inputValue(), full)
  await close()
  await noModal(page)
  assert.equal((await requests(page)).length, 2)
  console.log('PASS multiline 8,493 UTF-16 units, range boundaries, queued share, cancel and restore with full context')
}

async function desktop(page) {
  for (const [width, height] of [[1280,720], [900,540], [760,440], [721,400], [680,440], [960,270]]) {
    await page.setViewportSize({ width, height })
    await tab(page, '问答')
    await focused(page, '.qa-composer textarea')
    await reachable(page.locator('.qa-composer textarea'))
    await tab(page, '工作台')
    await focused(page, '.toe-input textarea')
    for (const selector of ['.toe-input textarea', '.toe-input .toe-primary', '.toe-output .toe-result', '.action-provider']) {
      await reachable(page.locator(selector))
    }
    await page.locator('.action-provider').click()
    await focused(page, '.model-picker input')
    await page.locator('.model-pick-item:enabled').first().waitFor()
    await page.keyboard.press('ArrowDown')
    await focused(page, '.model-pick-item')
    await page.keyboard.press('Escape')
    await noModal(page)
    await focused(page, '.action-provider')
  }
  console.log('PASS six Windows viewport sizes, tab focus, keyboard model picker and Escape')
}

async function notes(page) {
  await page.setViewportSize({ width: 760, height: 440 })
  await tab(page, '箱子')
  await button(page, '我的收藏').click()
  await button(page, '导入').click()
  await button(modal(page, '导入 Markdown'), '导入').click()
  const editor = page.locator('.vault-editor')
  await focused(page, '.vault-editor')
  assert.equal(await editor.inputValue(), '来自系统选择器')
  await editor.fill(full)
  await dirty(page, true)
  await currentDraft(page, full)
  assert.deepEqual((await draftEvents(page)).slice(-2), [true, 'vaultDraft'])
  await tab(page, '工作台')
  await tab(page, '箱子')
  await focused(page, '.vault-editor')
  await ignoredKeys(editor, 'KeyS')
  await dirty(page, true)
  await editor.press('Control+s')
  await cleared(page)
  assert.deepEqual((await draftEvents(page)).slice(-3), [true, 'vaultDraft', false])
  await focused(page, '.vault-editor')
  assert.equal(await editor.inputValue(), full)
  await windowsDraft(page, editor)
  await editor.fill(full + '未保存的改动')
  await currentDraft(page, full + '未保存的改动')
  await button(page, '放弃修改').click()
  await page.keyboard.press('Escape')
  await noModal(page)
  assert.equal(await editor.inputValue(), full + '未保存的改动')
  await currentDraft(page, full + '未保存的改动')
  await page.setViewportSize({ width: 660, height: 440 })
  await button(page, '文件列表').click()
  await button(modal(page, '保存并返回'), '取消').click()
  assert.equal(await editor.inputValue(), full + '未保存的改动')
  await editor.fill(full)
  await cleared(page)
  await editor.fill(full + '本地保存')
  await button(page, '文件列表').click()
  await button(modal(page, '保存并返回'), '保存并返回').click()
  await cleared(page)
  await page.locator('.vault-index [title="导入.md"]').click()
  await button(page, '编辑').click()
  assert.equal(await editor.inputValue(), full + '本地保存')
  await editor.fill(full)
  await button(page, '保存修改').click()
  await cleared(page)
  await page.reload()
  await tab(page, '箱子')
  await button(page, '我的收藏').click()
  await page.locator('.vault-index [title="导入.md"]').click()
  await button(page, '编辑').click()
  assert.equal(await editor.inputValue(), full)
  await button(page, '预览').click()
  console.log('PASS note import, dirty state, Ctrl+S, save and return, draft cancellation, persisted Markdown and reload')
}

async function windowsDraft(page, editor) {
  await editor.fill('')
  await currentDraft(page, '')
  // Each artificial line is exactly 64 bytes in UTF-8. One event per
  // boundary check avoids benchmarking thousands of simulated key strokes.
  const large = suffix => editor.evaluate((node, suffix) => {
    node.value = ('文'.repeat(21) + '\n').repeat(32768) + suffix
    node.dispatchEvent(new Event('input', { bubbles: true }))
  }, suffix)
  const exact = () => page.evaluate(() => window.hostDraft?.body === ('文'.repeat(21) + '\n').repeat(32768))
  await large('')
  await page.waitForFunction(() => window.hostDraft?.body?.length === 22 * 32768)
  assert.ok(await exact())
  await large('x')
  await page.locator('.note-draft').filter({ hasText: '超过 2 MiB' }).waitFor()
  assert.ok(await exact())
  await editor.evaluate(node => {
    node.value = '虚构草稿\0末尾'
    node.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await page.locator('.note-draft').filter({ hasText: '空字符' }).waitFor()
  assert.ok(await exact())
  await button(page, '放弃修改').click()
  await button(modal(page, '放弃修改'), '放弃修改').click()
  await cleared(page)
  await button(page, '编辑').click()
  assert.equal(await editor.inputValue(), full)

  await editor.evaluate(async (node, original) => {
    for (const value of ['初稿'.repeat(40000), '最后一版'.repeat(20000), original]) {
      node.value = value
      node.dispatchEvent(new Event('input', { bubbles: true }))
      await Promise.resolve()
    }
  }, full)
  await cleared(page)
  const before = await draftEvents(page)
  // The pending write must not reappear after the 250ms throttle expires.
  await page.waitForTimeout(320)
  await cleared(page)
  assert.deepEqual(await draftEvents(page), before)
  console.log('PASS Windows memory-only draft order, UTF-8 limit, empty body, invalid text, discard and undo')
}

async function chat(page) {
  await button(page, '本机问答').click()
  await focused(page, '.qa-composer textarea')
  await button(page, '全文选段').click()
  const range = modal(page, '全文选段')
  await range.locator('textarea').fill('短稿')
  await button(range, '使用全文').click()
  const note = page.locator('.qa-source')
  assert.equal(await note.inputValue(), '短稿')
  await note.fill(full)
  assert.equal((await note.inputValue()).length, source.length)
  await button(page, '下一段').click()
  assert.equal(await page.locator('.qa-source').inputValue(), tail)
  const editor = page.locator('.qa-composer textarea')
  await editor.fill('第一行')
  await editor.press('Enter')
  await page.keyboard.insertText('第二行')
  const question = '第一行\n第二行'
  assert.equal(await editor.inputValue(), question)
  await ignoredKeys(editor, 'Enter')
  await editor.press('Control+Enter')
  assert.equal((await requests(page)).length, 0)
  await editor.fill(question)
  await editor.press('Tab')
  await focused(page, '.qa-meta button')
  await page.keyboard.press('Tab')
  await focused(page, '.qa-submit')
  await page.keyboard.press('Enter')
  await page.locator('.qa-answer').filter({ hasText: '宿主返回' }).waitFor()
  assert.deepEqual((await requests(page)).map(call => call.messages.at(-1).content), [tail + '\n\n' + question])
  await button(page, '重命名对话').click()
  await focused(page, 'dialog input')
  await page.keyboard.press('Escape')
  await noModal(page)
  await focused(page, '[aria-label="重命名对话"]')
  await tab(page, '工作台')
  await focused(page, '.toe-input textarea')
  await tab(page, '问答')
  await focused(page, '.qa-composer textarea')
  await button(page, '上一段').click()
  assert.equal(await page.locator('.qa-answer').count(), 0)
  await button(page, '下一段').click()
  await page.locator('.qa-answer').waitFor()
  console.log('PASS local-only Q&A, Return newline, no send shortcut, keyboard button activation and per-range answers')
}

async function preferencesHandoff(page) {
  const input = page.locator('.toe-input textarea')
  const field = page.locator('#toe-model')
  const workspace = '接收前保留的草稿'
  await input.fill(workspace)
  await button(page, '设置').click()
  await button(page, '模型设置').click()
  const original = await field.inputValue()
  const edited = 'unsaved-fixture-model'
  await field.fill(edited)
  await page.evaluate(image => {
    window.sendHost({ type: 'text', text: '排队的划词' })
    window.sendHost({ type: 'image', image })
  }, image)
  await page.locator('.toe-preferences [role=status]').filter({ hasText: '已暂存分享内容' }).waitFor()
  assert.equal(await page.locator('dialog[open]').count(), 0)
  assert.equal(await field.inputValue(), edited)
  assert.deepEqual(await requests(page), [])

  // Restore the saved model. The queued text is offered first, the image
  // second. A declined replacement must leave the current page mounted.
  await field.fill(original)
  const receive = modal(page, '接收文字')
  await receive.getByText('排队的划词', { exact: true }).waitFor()
  await button(receive, '在工作台打开').click()
  const replace = modal(page, '替换工作台内容？')
  await button(replace, '取消').click()
  const preview = modal(page, '接收图片')
  await preview.waitFor()
  await button(preview, '取消').click()
  await noModal(page)
  assert.equal(await page.locator('.toe-app').getAttribute('data-page'), 'models')
  assert.equal(await field.inputValue(), original)
  assert.equal(await input.inputValue(), workspace)

  await field.fill(edited)
  await page.evaluate(() => window.sendHost({ type: 'text', text: '保存后接收' }))
  await page.locator('.toe-preferences [role=status]').filter({ hasText: '已暂存分享内容' }).waitFor()
  await button(page, '保存设置').click()
  await receive.getByText('保存后接收', { exact: true }).waitFor()
  await button(receive, '在工作台打开').click()
  await button(replace, '替换内容').click()
  await noModal(page)
  await input.waitFor()
  assert.equal(await input.inputValue(), '保存后接收')
  await button(page, '设置').click()
  await button(page, '模型设置').click()
  assert.equal(await field.inputValue(), edited)
  assert.deepEqual(await requests(page), [])
  console.log('PASS queued text and screenshot, model draft preserved, cancel stays in settings and save resumes once')
}

async function screenshotHandoff(page) {
  await page.setViewportSize({ width: 960, height: 620 })
  await tab(page, '工作台')
  const input = page.locator('.toe-input textarea')
  const draft = '截图导入前的工作台原文'
  await input.fill(draft)
  await input.press('Control+Enter')
  const result = page.locator('.toe-output .toe-result').filter({ hasText: '宿主返回' })
  await result.waitFor()

  // The channel is a manual fixture. Neither the preview nor replacement
  // confirmation should send anything to a model.
  await tab(page, '模型')
  await page.locator('.model-heading .toe-primary').click()
  const sheet = page.locator('dialog[open]').last()
  await sheet.locator('#channel-url').fill('https://api.invalid/v1')
  await sheet.locator('#channel-key').fill(secret)
  await sheet.locator('.model-advanced').click()
  await sheet.locator('.model-form-row select').selectOption('openai_chat')
  await sheet.locator('.model-advanced-fields textarea').fill('fixture-vision')
  await sheet.locator('.model-check input').check()
  await sheet.locator('footer .toe-primary').click()
  await page.locator('.model-form').waitFor({ state: 'hidden' })
  await tab(page, '工作台')
  const cloud = page.locator('.action-provider').filter({ hasText: '云端' })
  await cloud.waitFor()
  const profile = () => page.evaluate(async () => {
    const read = request => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const db = await read(indexedDB.open('snug-workspace'))
    try {
      const { active, local, cloud, recent, revision } = await read(db.transaction('prefs').objectStore('prefs').get('profile'))
      return { active, local, cloud, recent, revision }
    } finally { db.close() }
  })
  const sent = () => page.evaluate(() => window.hostCalls.filter(c => c.action === 'request').length)
  const before = await profile(), count = await sent()
  assert.equal(before.active, 'cloud')
  const unchanged = async () => {
    assert.deepEqual(await profile(), before)
    assert.equal(await input.inputValue(), draft)
    assert.equal(await result.isVisible(), true)
    assert.equal(await cloud.isVisible(), true)
    assert.equal(await sent(), count)
  }
  const share = () => page.evaluate(image => window.sendHost({ type: 'image', image }), image)
  const preview = modal(page, '接收图片')
  const open = button(preview, '切到本机并打开')
  const replace = modal(page, '替换工作台内容？')
  const confirm = button(replace, '替换内容')
  await share()
  await open.click()
  await replace.waitFor()
  assert.deepEqual(await profile(), before)
  await button(replace, '取消').click()
  await noModal(page)
  await unchanged()

  await share()
  await open.click()
  await replace.waitFor()
  // Simulate one failed preference write after consent, then retry the
  // original image without sending a new native event.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'prefs' && args[1] === 'profile') {
        IDBObjectStore.prototype.put = put
        throw new DOMException('fixture', 'QuotaExceededError')
      }
      return put.apply(this, args)
    }
  })
  await confirm.click()
  await preview.getByRole('alert').filter({ hasText: '本机存储空间不足' }).waitFor()
  await unchanged()
  await open.click()
  await confirm.evaluate(node => { node.click(); node.click() })
  await noModal(page)
  await page.waitForFunction(src => {
    const picture = document.querySelector('.conversion-image')
    return picture?.src === src && picture.naturalWidth > 0
  }, image)
  const after = await profile()
  assert.equal(after.active, 'local')
  assert.deepEqual(after.recent[0], before.local)
  assert.equal(after.revision, before.revision + 1)
  assert.equal(await sent(), count)
  console.log('PASS screenshot replacement cancel, failed model switch, retained draft and single retry commit')
}

// Advance only the simulated desktop clock. The native host separately
// tests the real inactivity timer with a short, isolated loopback stream.
async function slowLocalModel(page) {
  await page.clock.install()
  await page.goto(server.url)
  await page.locator('[data-platform=windows] .toe-tabs').waitFor()
  await page.evaluate(() => {
    const deliver = window.sendHost
    window.sendHost = item => {
      if (item.chunk?.includes('[DONE]')) window.finishStream = () => deliver(item)
      else if (window.holdReply && item.chunk?.includes('宿主返回')) {
        window.releaseReply = () => deliver(item)
        deliver({ id: item.id, chunk: 'data: {"choices":[{"delta":{"content":"<think>隐藏测试内容</think>"}}]}\n\n' })
      }
      else deliver(item)
    }
  })
  const send = async question => {
    await page.evaluate(() => { delete window.finishStream })
    await page.locator('.toe-input textarea').fill(question)
    await page.locator('.toe-input .toe-primary').click()
    await page.waitForFunction(() => !!window.finishStream)
    await page.locator('.toe-output[aria-busy=true]').waitFor()
  }
  await send('本机长回答')
  for (let i = 0; i < 4; i++) {
    await page.clock.fastForward(60_000)
    await page.evaluate(() => {
      const last = window.hostCalls.filter(row => row.action === 'request').at(-1)
      window.sendHost({ id: last.id, chunk: 'data: {"choices":[{"delta":{"content":"续"}}]}\n\n' })
    })
  }
  await page.evaluate(() => window.finishStream())
  await page.locator('.toe-output[aria-busy=false] .toe-result').filter({ hasText: '宿主返回续续续续' }).waitFor()
  await send('超出总时限')
  await page.clock.fastForward(601_000)
  await page.locator('.toe-output [role=alert]').filter({ hasText: '10 分钟' }).waitFor()
  await page.evaluate(() => window.finishStream())
  assert.ok(await page.evaluate(() => {
    const id = window.hostCalls.filter(row => row.action === 'request').at(-1).id
    return window.hostCalls.some(row => row.id === id && row.action === 'cancel')
  }))
  console.log('PASS Windows local stream after 240 simulated seconds, ten-minute cap and cancellation')

  await page.setViewportSize({ width: 760, height: 440 })
  await page.evaluate(() => { window.holdReply = true })
  const clock = page.locator('.reply-clock')
  await send('等候首字')
  await page.clock.fastForward(5000)
  assert.match(await page.locator('.toe-output [role=status]').innerText(), /正在处理/)
  assert.equal(await clock.count(), 0)
  await tab(page, '问答')
  await page.clock.fastForward(8000)
  await tab(page, '工作台')
  await clock.waitFor()
  assert.equal(await clock.getAttribute('aria-hidden'), 'true')
  assert.match(await page.locator('.toe-output [role=status]').innerText(), /正在等待回复，已等 1\d 秒，可随时停止/)
  await page.evaluate(() => window.releaseReply())
  await page.locator('.toe-output .toe-result').waitFor()
  await page.clock.fastForward(12_000)
  assert.equal(await clock.count(), 0)
  assert.equal(await page.locator('.toe-output .toe-result').innerText(), '宿主返回')
  await page.evaluate(() => window.finishStream())
  await page.locator('.toe-output[aria-busy=false]').waitFor()
  await send('停止等待')
  assert.equal(await clock.count(), 0)
  await page.clock.fastForward(11_000)
  await clock.waitFor()
  await button(page, '停止').click()
  await page.locator('.toe-output[aria-busy=false]').waitFor()
  assert.equal(await clock.count(), 0)

  await tab(page, '问答')
  await page.evaluate(() => { delete window.releaseReply })
  await page.locator('.qa-composer textarea').fill('后台等候')
  await button(page, '发送问题').click()
  await page.waitForFunction(() => !!window.releaseReply)
  assert.match(await page.locator('.qa-turn [role=status]').innerText(), /正在思考/)
  await button(page, '新对话').click()
  await page.clock.fastForward(65_000)
  assert.equal(await clock.count(), 0)
  await page.locator('.qa-threads [title=后台等候]').click()
  await clock.filter({ hasText: '1 分' }).waitFor()
  assert.ok(await page.locator('.qa-turn [role=status]').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  await button(page, '停止回答').click()
  await page.clock.fastForward(11_000)
  assert.equal(await clock.count(), 0)
  await page.evaluate(() => { delete window.releaseReply })
  await button(page, '重试').click()
  await page.waitForFunction(() => !!window.releaseReply)
  assert.equal(await clock.count(), 0)
  await page.clock.fastForward(12_000)
  await clock.filter({ hasText: /已等 1\d 秒/ }).waitFor()
  await page.evaluate(() => window.releaseReply())
  await page.locator('.qa-answer').waitFor()
  assert.equal(await clock.count(), 0)
  assert.ok(!(await page.locator('.qa-log').innerText()).includes('隐藏测试内容'))
  await page.evaluate(() => window.finishStream())
  await page.locator('.qa-log[aria-busy=false]').waitFor()
  console.log('PASS desktop first visible reply clock, background tabs and chats, stop, retry and stream cleanup')
}

async function windowsContext(browser, height) {
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 960, height }, serviceWorkers: 'block' })
  await context.addInitScript(simulatedDevice, { platform: 'windows', picture: image })
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin === new URL(server.url).origin) return route.continue()
    errors.push('Unexpected request outside the local app origin')
    return route.abort()
  })
  return context
}

let browser
try {
  browser = await chromium.launch({ executablePath: path, headless: true, chromiumSandbox: true })
  const context = await windowsContext(browser, 540)
  const page = await context.newPage()
  page.setDefaultTimeout(5000)
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(server.url)
  await page.locator('[data-platform=windows] .toe-tabs').waitFor()
  await workbench(page)
  await desktop(page)
  await notes(page)
  await chat(page)
  await screenshotHandoff(page)
  await page.close()
  const settings = await windowsContext(browser, 620)
  const preferences = await settings.newPage()
  preferences.setDefaultTimeout(5000)
  preferences.on('pageerror', error => errors.push(error.message))
  await preferences.goto(server.url)
  await preferencesHandoff(preferences)
  await settings.close()
  const slow = await context.newPage()
  slow.setDefaultTimeout(6000)
  slow.on('pageerror', error => errors.push(error.message))
  await slowLocalModel(slow)
  assert.deepEqual(errors, [])
  console.log('PASS isolated Google Chrome', browser.version(), 'with simulated Windows host')
} finally {
  await browser?.close()
  server.close()
}
