import { runFixture } from './fixture.mjs'
import assert from 'node:assert/strict'
import { questionInput } from '../src/ask/conversation.ts'

const turns = Array.from({length: 8}, (_, i) => ({question: String(i), answer: '回答'}))
assert.deepEqual(questionInput(' text ', turns, ' ? '), {source: 'text', history: turns.slice(-6), question: '?'})
assert.deepEqual(questionInput('', [...turns, {question: 'q', answer: 'a'.repeat(12000)}], '?').history, [])
const source = 'The sea was still half asleep.'
const answer = '大海还没完全醒来。这里把大海比作刚睡醒的人，写出清晨海面平静、略有波动的样子。'
const replacement = '**重试成功**\n\n可以把这句话译成「清晨的大海还睡眼惺忪」。'
let retries = 0
let pauses = 0
const requests = []
const offline = process.argv.includes('--offline')
const args = offline ? ['--offline-smoke', '--chat-only'] : ['--qa-smoke']
await runFixture({ model: 'qa-ui', args, timeout: 45000 }, (req, res, { messages }) => {
  assert.equal(req.url, '/v1/chat/completions')
  const prefix = source + '\n\n'
  const content = messages.at(-1).content
  const question = Array.isArray(content) ? '原图转写' : messages.length === 1 && content.startsWith(prefix) ? content.slice(prefix.length) : content
  requests.push(question)
  let result = answer
  if (question === '原图转写') {
    assert.match(messages[0].content, /忠实转写/)
    assert.match(content[1].image_url.url, /^data:image\/png;base64,iVBOR/)
    result = 'B × L × D = B × L × h × d'
  } else if (question === source) {
    assert.equal(messages[0].role, 'system')
    assert.match(messages[0].content, /Translate the entire/)
    result = '大海还没睡醒。'
  } else {
    assert.ok(messages.every((message, i) => message.role === (i % 2 ? 'assistant' : 'user')))
    if (question === '重试测试') {
      assert.deepEqual(messages, [{role: 'user', content: question}])
      if (!retries++) return res.writeHead(429).end()
      result = retries === 2 ? '重试成功' : replacement
    } else if (question === '再举个例子') {
      assert.deepEqual(messages, [
        { role: 'user', content: '重试测试' }, { role: 'assistant', content: replacement },
        { role: 'user', content: question },
      ])
      result = '比如这句英文里的 still 也有「仍然」的意思。\n\n> The release plan is still under review.\n\n发布计划仍在审核中。'
    } else {
      assert.ok(messages[0].content.startsWith(prefix))
      assert.ok(messages.slice(1).every(message => !message.content.includes(source)))
      if (question === '暂停测试' && messages[0].content.endsWith('这里的 still 是什么意思？')) {
        assert.equal(messages.length, 3)
        assert.equal(messages[1].content, answer)
        if (pauses++) result = '继续回答，still 在这里修饰 half asleep。'
      }
      if (question === '那 still 呢？') {
        assert.deepEqual(messages, [
          {role: 'user', content: prefix + '用大白话讲，这段话是什么意思？'},
          {role: 'assistant', content: answer}, {role: 'user', content: question},
        ])
        result = 'still 在这里是副词，意思是“仍然”。它强调大海还没完全醒来。'
      }
    }
  }
  res.writeHead(200, {'Content-Type': 'text/event-stream'})
  const write = content => res.write('data: ' + JSON.stringify({choices:[{delta:{content}}]}) + '\n\n')
  if (question === '暂停测试' && result === answer) return write('等候停止')
  write(result.slice(0, 2))
  setTimeout(() => { write(result.slice(2)); res.end('data: [DONE]\n\n') }, 90)
})
const expected = [
  '这里的 still 是什么意思？', '暂停测试', '暂停测试', '重试测试', '重试测试', '重试测试', '再举个例子', source,
  '用大白话讲，这段话是什么意思？', '那 still 呢？', '暂停测试', '原图转写',
]
assert.deepEqual(requests, offline ? expected.slice(0, 7) : expected)
console.log('PASS Q&A with no system prompt, plain text context, history limits and no automatic request')
