import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { json } from 'node:stream/consumers'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Ledger } from '../relay/ledger.mjs'
import { readRoutes } from '../relay/routes.mjs'
import { gateway } from '../relay/gateway.mjs'

const key = 'fake-upstream-only'
const root = mkdtempSync(join(tmpdir(), 'snug-relay-test-'))
const path = join(root, 'ledger.sqlite')
const ledger = new Ledger(path)
const credential = ledger.issue('test', 50, 50)
const authorization = 'Bearer ' + credential.apiKey
const calls = []
const servers = []

// Exercise the same operator commands as a deployment, with an isolated home.
// Capture issuance in memory and never print the temporary bearer token.
function checkCommands(channel) {
  const env = { SNUG_RELAY_HOME: root, FAKE_KEY: key }
  const run = (args, fail = false, variables = env) => {
    const result = spawnSync(process.execPath, args, { env: variables, encoding:'utf8', timeout:5000 })
    assert.equal(result.status, fail ? 1 : 0)
    assert.ok(!result.stdout.includes(key) && !result.stderr.includes(key))
    return result.stdout
  }
  const cli = (...args) => run(['--experimental-sqlite','relay/cli.mjs', ...args])
  writeFileSync(join(root, 'channels.json'), JSON.stringify({channels:[channel]}))
  assert.match(cli('check'), /配置有效/)
  const token = cli('issue','临时用户','12','5').match(/sk-snug-[\w-]{43}/)?.[0]
  assert.ok(token)
  const db = new Ledger(join(root,'relay.sqlite'))
  try {
    const header = 'Bearer ' + token
    const user = db.authorize(header)
    assert.equal(user.quota,12)
    assert.equal(user.rpm,5)
    const id = String(user.id)
    assert.ok(db.reserve(user.id))
    db.record(user.id,'chat','success')
    cli('limits',id,'16','6')
    assert.equal(db.authorize(header).quota,16)
    assert.equal(db.authorize(header).used,1)
    assert.equal(db.authorize(header).rpm,6)
    const summary = cli('usage',id) + cli('list')
    assert.ok(summary.includes('临时用户') && summary.includes('success') && !summary.includes(token))
    cli('revoke',id)
    assert.ok(!db.authorize(header))
  } finally { db.close() }
  const platform = (url, fail) => run(['scripts/platform-url.mjs'],fail,{SNUG_API_BASE_URL:url})
  platform('https://ai.example.com/v1',false)
  for (const url of ['http://ai.example.com','https://127.0.0.1:4399','https://example.com?key=no',
    'https://user:pass@example.com/v1','https://example.com/' + token,'https://example.com:0/v1']) platform(url,true)
  console.log('PASS operator CLI lifecycle, private configuration and signed bundle URL validation')
}

async function listen(handler) {
  const server = createServer(handler)
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server,'listening')
  return 'http://127.0.0.1:' + server.address().port
}
const base = { role:'user', content:'sensitive test sentence' }
const handle = async (req, res) => {
  const body = await json(req)
  calls.push(body.model)
  assert.equal(req.headers['x-private'], undefined)
  assert.equal(body.models, undefined)
  assert.equal(body.provider, undefined)
  assert.ok(!JSON.stringify(body).includes(credential.apiKey))
  const native = req.url.startsWith('/v1beta/models/')
  const claude = body.model === 'claude-id'
  assert.equal(req.headers.authorization, native || claude ? undefined : 'Bearer ' + key)
  const stream = native ? req.url.endsWith('alt=sse') : body.stream
  const reply = payload => res.writeHead(200, {'content-type':'application/json'}).end(JSON.stringify(payload))
  const events = list => {
    const output = list.map(obj => 'data: ' + JSON.stringify(obj) + '\r\n\r\n').join('')
    const buf = Buffer.from(output)
    const i = buf.indexOf('你') + 1
    res.writeHead(200, {'content-type':'text/event-stream'})
    res.write(buf.subarray(0, i))
    res.end(buf.subarray(i))
  }
  if (native) {
    assert.equal(req.url, '/v1beta/models/gemini-id:' + (stream ? 'streamGenerateContent?alt=sse' : 'generateContent'))
    assert.equal(req.headers['x-goog-api-key'], key)
    assert.equal(body.contents[0].parts[0].text, base.content)
    assert.equal(body.systemInstruction.parts[0].text, 'instructions')
    const data = {candidates:[{content:{parts:[{text:'skip',thought:true},{text:'你好'}]},finishReason:'STOP'}]}
    return stream ? events([data]) : reply(data)
  }
  if (claude) {
    assert.equal(req.url, '/v1/messages')
    assert.equal(req.headers['x-api-key'], key)
    assert.equal(body.system, 'instructions')
    assert.deepEqual(body.messages, [base])
    if (stream) return events([{type:'content_block_delta',delta:{type:'text_delta',text:'你好'}},
      {type:'message_delta',delta:{stop_reason:'end_turn'}}, {type:'message_stop'}])
    return reply({content:[{text:'你好',type:'text'}],stop_reason:'end_turn'})
  }
  if (body.model === 'responses-id') {
    assert.equal(req.url, '/v1/responses')
    assert.equal(body.store, false)
    if (stream) return events([{type:'response.output_text.delta',delta:'你好'}, {type:'response.completed'}])
    return reply({status:'completed', output:[{type:'message',content:[{text:'你好',type:'output_text'}]}]})
  }
  assert.equal(req.url, '/v1/chat/completions')
  if (body.model === 'broken') return res.writeHead(500).end(key)
  if (body.model === 'bad-json') return reply({error:{message:key}})
  if (body.model === 'leak') return reply({choices:[{message:{content:key}}]})
  if (body.model === 'away') return res.writeHead(307,{location:'/not-allowed'}).end()
  if (body.model === 'hang') return res.writeHead(200, {'content-type':'application/json'}).write('{')
  if (body.model === 'interrupted') return events([{choices:[{delta:{content:'你好'}}]}])
  assert.equal(body.model,'mapped-id')
  if (stream) return events([{choices:[{delta:{content:'你'}}]},{choices:[{delta:{content:'好'},finish_reason:'stop'}]}])
  reply({choices:[{message:{role:'assistant', content:'你好'},finish_reason:'stop'}]})
}

try {
  const upstream = await listen(handle)
  const channel = {baseURL:upstream+'/v1', apiKeyEnv:'FAKE_KEY', models:{
    chat:'mapped-id', broken:'broken', away:'away', invalid:'bad-json', hang:'hang', leak:'leak', interrupted:'interrupted',
  }}
  const env = {FAKE_KEY:key}
  checkCommands(channel)
  for (const channels of [
    [channel, channel], [{...channel, baseURL:'http://api.example.com/v1'}],
    [{...channel, baseURL:'https://api.example.com/v1?leak=no'}], [{...channel,apiKeyEnv:'ABSENT'}],
    [{...channel,models:{}}], [{...channel,format:'invalid'}], [{...channel,models:{[key]:'public'}}],
    [{...channel,models:{alias:'replace-with-your-model-id'}}], [{...channel,baseURL:upstream+'/'+key}],
  ]) assert.throws(() => readRoutes({channels}, env))
  const routes = readRoutes({channels:[
    channel, {...channel,format:'anthropic',models:{claude:'claude-id'}},
    {...channel,format:'openai_responses',models:{responses:'responses-id'}},
    {...channel,baseURL:upstream+'/v1beta',format:'gemini_native',models:{gemini:'gemini-id'}},
  ]}, env)
  const origin = await listen(gateway(routes, ledger, {timeout:1200,concurrency:2}))
  const request = (model, extra = {}, auth = authorization) => fetch(origin+'/v1/chat/completions', {
    method:'POST', headers:{authorization:auth,'content-type':'application/json','x-private':'never forward'},
    body:JSON.stringify({model, messages:[{role:'system',content:'instructions'},base], models:['invalid'],provider:{},...extra}),
  })
  const get = (url, auth = authorization) => fetch(origin+url, {headers:{authorization:auth}})
  assert.equal((await fetch(origin+'/healthz')).status, 200)
  assert.equal((await fetch(origin+'/v1/models')).status, 401)
  assert.equal((await request('chat', {},'Bearer fake')).status, 401)
  assert.equal((await get('/v1/not-supported')).status, 404)
  const models = await (await get('/v1/models')).json()
  assert.deepEqual(models.data.map(m => m.id), [...routes.keys()])
  assert.ok(!JSON.stringify(models).includes('mapped-id'))
  assert.equal((await request('missing')).status, 400)
  assert.equal((await request('chat',{max_tokens:50000})).status, 400)
  assert.equal((await request('chat',{messages:[{...base,content:'x'.repeat(1024*1024)}]})).status, 413)
  assert.equal((await request('claude',{tools:[{}]})).status, 400)
  assert.equal((await (await get('/v1/usage')).json()).used, 0)
  assert.equal(calls.length,0)
  for (const alias of ['chat','claude','responses','gemini']) {
    const complete = await (await request(alias)).json()
    assert.equal(complete.model, alias)
    assert.equal(complete.choices[0].message.content,'你好')
    const text = await (await request(alias,{stream:true})).text()
    assert.ok(text.endsWith('data: [DONE]\n\n') && !text.includes(key))
    const events = text.trim().split('\n\n').slice(0,-1).map(s=>JSON.parse(s.slice(6)))
    assert.ok(events.every(event => event.model===alias))
    assert.equal(events.map(event=>event.choices[0].delta.content).join(''),'你好')
    assert.equal(events.at(-1).choices[0].finish_reason,'stop')
  }
  console.log('PASS relay auth, alias isolation, body limits, routing, four upstream formats and UTF-8 stream translation')
  for (const alias of ['broken','invalid','away','leak','hang']) {
    const result = await request(alias)
    assert.equal(result.status, alias === 'hang' ? 504 : 502)
    const text = await result.text()
    assert.ok(!text.includes(key) && !text.includes(base.content))
  }
  await assert.rejects(async () => (await request('interrupted',{stream:true})).text())
  const usage = await (await get('/v1/usage')).json()
  assert.equal(usage.used, 14)
  assert.equal(usage.remaining, 36)
  const restricted = ledger.issue('limited',1,10)
  const auth = 'Bearer '+restricted.apiKey
  const two = await Promise.all([request('chat',{},auth),request('chat',{},auth)])
  assert.deepEqual(two.map(r=>r.status).sort(),[200,429])
  assert.equal(ledger.usage(restricted.id)[0].calls,1)
  ledger.setLimits(restricted.id,10,1)
  assert.equal((await request('chat',{},auth)).status,429)
  ledger.revoke(restricted.id)
  assert.equal((await get('/v1/models',auth)).status,401)
  const serialized = JSON.stringify({list:ledger.list(), stats:ledger.usage(credential.id)})
  assert.ok(!serialized.includes('sk-snug-') && !serialized.includes(base.content))
  const reopened = new Ledger(path)
  assert.equal(reopened.authorize(authorization).used,14)
  reopened.close()
  console.log('PASS redirect refusal, sanitized errors, timeout, interrupted stream, atomic usage, limits, revocation and persistence')
} finally {
  for (const server of servers) { server.close(); server.closeAllConnections() }
  ledger.close()
  assert.ok(!readFileSync(path).includes(Buffer.from(credential.apiKey)))
  rmSync(root,{recursive:true,force:true})
}
