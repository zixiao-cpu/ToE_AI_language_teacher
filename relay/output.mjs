import { once } from 'node:events'
import { randomUUID } from 'node:crypto'

const maxBytes = 8 * 1024 * 1024
const badResponse = () => new Error('upstream response invalid')

// Split by SSE event, independent of packet boundaries and split UTF-8 bytes.
async function* events(body) {
  const decoder = new TextDecoder()
  let pending = '', lines = [], size = 0
  for await (const bytes of body) {
    size += bytes.byteLength
    if (size > maxBytes) throw badResponse()
    pending += decoder.decode(bytes, { stream: true })
    const complete = pending.split('\n')
    pending = complete.pop()
    for (const raw of complete) {
      const line = raw.replace(/\r$/, '')
      if (!line) {
        if (lines.length) yield lines.join('\n')
        lines = []
      } else if (line.startsWith('data:')) lines.push(line.slice(5).replace(/^ /, ''))
    }
  }
  pending += decoder.decode()
  if (pending.startsWith('data:')) lines.push(pending.slice(5).trimStart())
  if (lines.length) yield lines.join('\n')
}

function parse(text, route) {
  const data = JSON.parse(text)
  if (!data || data.error || data.type === 'error' ||
      (route.secret?.length >= 6 && JSON.stringify(data).includes(route.secret))) throw badResponse()
  return data
}

function answer(text, reason = 'stop') {
  if (typeof text !== 'string' || !text) throw badResponse()
  return { index: 0, message: { role: 'assistant', content: text }, finish_reason: reason }
}

function parts(list) {
  return (list ?? []).filter(p => !p.thought && (!p.type || ['text', 'output_text', 'refusal'].includes(p.type)))
    .map(p => p.text ?? p.refusal ?? '').join('')
}

function responsesText(data) {
  return (data.output ?? []).filter(item => item.type === 'message').map(item => parts(item.content)).join('')
}

function finish(reason) {
  if (['STOP', 'stop_sequence', 'end_turn', 'refusal'].includes(reason)) return 'stop'
  if (['MAX_TOKENS', 'max_tokens'].includes(reason)) return 'length'
  throw badResponse()
}

async function nonStreaming(response, route) {
  const buffers = []
  let size = 0
  for await (const bytes of response.body) {
    size += bytes.length
    if (size > maxBytes) throw badResponse()
    buffers.push(bytes)
  }
  const data = parse(Buffer.concat(buffers).toString('utf8'), route)
  switch (route.format) {
    case 'anthropic': return answer(parts(data.content), finish(data.stop_reason))
    case 'gemini_native': {
      const candidate = data.candidates?.[0]
      return answer(parts(candidate?.content?.parts), finish(candidate?.finishReason))
    }
    case 'openai_responses':
      if (data.status !== 'completed') throw badResponse()
      return answer(responsesText(data))
    default: {
      const choice = data.choices?.[0]
      if (!choice?.message) throw badResponse()
      return { index: 0, message: choice.message, finish_reason: choice.finish_reason ?? 'stop' }
    }
  }
}

async function write(res, value) {
  if (res.destroyed) throw badResponse()
  if (!res.write('data: ' + JSON.stringify(value) + '\n\n')) {
    await once(res, 'drain', { signal: AbortSignal.timeout(15000) })
  }
}

export async function forward(response, route, alias, stream, res) {
  const meta = { id: 'chatcmpl-' + randomUUID(), model: alias, created: Math.floor(Date.now() / 1000) }
  const send = async (delta, finish_reason = null) => {
    if (!res.headersSent) res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8', 'x-accel-buffering': 'no',
    })
    await write(res, { ...meta, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] })
  }
  if (!response.headers.get('content-type')?.includes('text/event-stream')) {
    const choice = await nonStreaming(response, route)
    if (!stream) {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ ...meta, object: 'chat.completion', choices: [choice] }))
    }
    await send(choice.message)
    await send({}, choice.finish_reason)
    return res.end('data: [DONE]\n\n')
  }
  if (!stream) throw badResponse()
  let end, sawDelta = false, claudeStop
  for await (const text of events(response.body)) {
    if (route.format === 'openai_chat' && text === '[DONE]') {
      end = 'stop'
      break
    }
    const data = parse(text, route)
    let delta
    switch (route.format) {
      case 'openai_chat': {
        const choice = data.choices?.[0]
        if (!choice) continue
        delta = choice.delta
        end = choice.finish_reason
        break
      }
      case 'anthropic':
        if (data.type === 'content_block_delta' && data.delta?.type === 'text_delta') delta = { content: data.delta.text }
        if (data.type === 'message_delta' && data.delta?.stop_reason) claudeStop = finish(data.delta.stop_reason)
        if (data.type === 'message_stop') end = claudeStop ?? 'stop'
        break
      case 'gemini_native': {
        const candidate = data.candidates?.[0]
        if (candidate?.content?.parts) delta = { content: parts(candidate.content.parts) }
        if (candidate?.finishReason) end = finish(candidate.finishReason)
        break
      }
      case 'openai_responses':
        if (['response.failed', 'response.incomplete'].includes(data.type)) throw badResponse()
        if (['response.output_text.delta', 'response.refusal.delta'].includes(data.type)) delta = { content: data.delta }
        if (data.type === 'response.completed') {
          if (!sawDelta) delta = { content: responsesText(data.response) }
          end = 'stop'
        }
        break
    }
    if (delta && Object.keys(delta).length) {
      await send(sawDelta ? delta : { role: 'assistant', ...delta })
      if (delta.content || delta.tool_calls || delta.refusal) sawDelta = true
    }
    if (end) break
  }
  if (!end || !sawDelta) throw badResponse()
  await send({}, end)
  res.end('data: [DONE]\n\n')
}
