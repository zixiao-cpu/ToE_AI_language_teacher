import assert from 'node:assert/strict'
import { services, parsePaste, resolveAddress, choices, matches, modelKey } from '../src/models/catalog.ts'

for (const [provider, rows] of Object.entries(services)) {
  for (const preset of rows) assert.deepEqual(resolveAddress(preset.url), {
    provider, apiFormat: preset.format ?? 'openai_chat', baseURL: preset.url, name: preset.name,
  })
}
assert.equal(resolveAddress('api.deepseek.com').baseURL, 'https://api.deepseek.com/v1')
assert.equal(resolveAddress('https://openrouter.ai').baseURL, 'https://openrouter.ai/api/v1')
assert.equal(resolveAddress('https://example.com/prefix/v2/chat/completions/').baseURL, 'https://example.com/prefix/v2')
assert.equal(resolveAddress('https://example.com/v1/responses').apiFormat, 'openai_responses')
assert.equal(resolveAddress('https://example.com/anthropic').baseURL, 'https://example.com/anthropic/v1')
assert.equal(resolveAddress('https://example.com/v1/messages').apiFormat, 'anthropic')
assert.equal(resolveAddress('https://generativelanguage.googleapis.com/v1beta/openai/').apiFormat, 'openai_chat')
assert.equal(resolveAddress('https://api.example.com/v1beta/models/test:streamGenerateContent').apiFormat, 'gemini_native')
assert.equal(resolveAddress('localhost:1234').baseURL, 'http://localhost:1234/v1')
assert.equal(resolveAddress('http://[::1]:11434').provider, 'local')
for (const bad of ['http://remote.example', 'https://bad:pass@example.com', 'file:///tmp/keys',
  'https://example.com/v1?key=oops', 'https://example.com/v1#key', 'http://127.1:1234',
  'https://example.com/a/../b', 'https://example.com\\bad', 'https://example.com,another.com',
  'https://example.com:0', '']) assert.throws(() => resolveAddress(bad))
const address = 'https://some.example.com/v1', key = 'sk-test+abc=123&x', model = 'a/demo:free'
for (const text of [
  '接口地址：' + address + '\n密钥：' + key + '\n模型：' + model,
  'API 地址: ' + address + ' API Key: ' + key + ' 模型 ID: ' + model,
  JSON.stringify({ baseURL: address, apiKey: key, model }),
  'OPENAI_BASE_URL=' + address + '\nOPENAI_API_KEY="' + key + '"\nMODEL=' + model,
]) assert.deepEqual(parsePaste(text), { address, key, model })
const params = new URLSearchParams({ resource: 'provider', app: 'codex', apiKey: key, endpoint: address, model })
assert.deepEqual(parsePaste('ccswitch://v1/import?' + params), { address, key, model, format: 'openai_responses' })
assert.throws(() => parsePaste('ccswitch://v1/import?resource=prompt'))
assert.throws(() => parsePaste('url=https://a.example key=one url=https://b.example key=two'))
assert.throws(() => parsePaste('url=https://a.example key=one https://b.example'))
assert.deepEqual(parsePaste('third.party-key_1234\n' + address), {key:'third.party-key_1234',address})
assert.throws(() => parsePaste('x'.repeat(20000)))
const list = choices([{ id: 'a', provider: 'cloud', name: '测试', baseURL: address, manual: ['model'], models: ['model','other'] }])
assert.equal(list.length, 2)
assert.ok(matches(list[0].channel, list[0].model, '测试 MODEL'))
assert.notEqual(modelKey(list[0]), modelKey({ id: 'b', model: 'model' }))
console.log('PASS endpoint normalization, protocol inference, safe smart paste and model search')
