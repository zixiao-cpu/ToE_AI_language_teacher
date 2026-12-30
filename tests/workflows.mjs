import { runFixture } from './fixture.mjs'
import assert from 'node:assert/strict'

const desktop = process.argv.includes('--desktop')
const calls = []
const args = desktop ? [] : ['--offline-smoke']
let finishBackground
let interrupted = false
const event = content => 'data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n'
await runFixture({ model: 'offline-fixture', args, timeout: 90000 }, (req, res, { messages }) => {
  if (req.url === '/v1/models') {
    finishBackground?.()
    finishBackground = undefined
    return res.end(JSON.stringify({data: [{id: 'offline-fixture'}]}))
  }
  assert.equal(req.url, '/v1/chat/completions')
  const prompt = messages[0].content
  calls.push(messages)
  if (!prompt.includes('润色用户')) assert.doesNotMatch(prompt,/用户记忆|邮件开头直接说明目的/)
  let result
  if (prompt === '后台测试') {
    res.writeHead(200, {'Content-Type':'text/event-stream'})
    res.write(event('开始回复'))
    // The host releases this request only after switching model in another chat.
    finishBackground = () => res.end(event('，后台完成') + 'data: [DONE]\n\n')
    return
  } else if (prompt === '停止测试') {
    if (!interrupted) {
      interrupted = true
      res.writeHead(200, {'Content-Type':'text/event-stream'})
      res.write(event('保留半句'))
      return
    }
    result = '重试成功'
  } else if (prompt.endsWith('首段提问') || prompt.endsWith('尾段提问')) {
    const first = prompt.endsWith('首段提问')
    assert.deepEqual(messages, [{role:'user', content: first
      ? '甲'.repeat(8000) + '\n\n首段提问' : '乙'.repeat(493) + '\n\n尾段提问'}])
    result = first ? '首段回答' : '尾段回答'
  } else if (prompt.startsWith('把用户的偏好反馈')) {
    assert.equal(messages[1].content,'以后直接一点')
    assert.equal(messages.length,2)
    result = '邮件直接说明目的。'
  } else if (prompt.includes('润色用户') && messages[1].content.startsWith('乙')) {
    assert.equal(messages[1].content, '乙'.repeat(493))
    result = '乙'.repeat(490) + '新结论'
  } else if (prompt.includes('润色用户')) {
    if (calls.length === 1) assert.doesNotMatch(prompt,/用户记忆/)
    else assert.match(prompt,/【个性记忆】邮件开头直接说明目的。/)
    assert.match(prompt, /礼貌得体/)
    assert.equal(messages[1].content, 'Send the report.')
    result = 'Please send the report.'
  } else if (messages[0].role === 'user' && prompt.includes('Safe **note**')) {
    result = '本机笔记回答'
  } else if (prompt.startsWith('Translate the entire')) {
    if (messages[1].content.startsWith('乙')) {
      assert.equal(messages[1].content, '乙'.repeat(493))
      result = '译文第二段'
    } else result = '发布推迟了两周。'
  }
  else if (prompt.includes('忠实转写')) {
    const input = messages[1].content
    if (Array.isArray(input)) {
      assert.deepEqual(input[0], {type: 'text', text: '请转写这张图片。'})
      assert.equal(input[1].type, 'image_url')
      assert.match(input[1].image_url.url, /^data:image\/png;base64,iVBOR/)
      result = '$$B × L × D = B × L × h × d$$'
    } else if (input === '季度 营收 备注\nQ1 1200\nQ2 1500 新增') {
      assert.match(prompt, /只输出一张 Markdown 表格/)
      result = '| 季度 | 营收 | 备注 |\n| --- | --- | --- |\n| Q1 | 1200 | |\n| Q2 | 1500 | 新增 |'
    } else if (input === '## Results\n\nThe estimator is \\frac{a}{b}.\n\nAccuracy improved by 10%.') {
      assert.match(prompt, /自动判断版式/)
      result = '## Results\n\nThe estimator is $\\frac{a}{b}$.\n\nAccuracy improved by 10%.'
    } else if (input === 'Line\none') result = 'Line one'
    else throw Error('Unexpected conversion')
  }
  else if (prompt.includes('核心结论')) result = '第一点'
  else if (prompt === '仅输出一个标题') result = '工作安排'
  else throw Error('Unexpected model request')
  res.writeHead(200, {'Content-Type':'text/event-stream'})
  for (const content of [result.slice(0,2),result.slice(2)]) res.write(event(content))
  res.end('data: [DONE]\n\n')
})
assert.equal(calls.length, desktop ? 1 : 18)
console.log('PASS expected model request count', calls.length)
