import type { APIFormat } from '../models/catalog'

type Part = { type?: string; thought?: boolean; text?: string; refusal?: string; content?: Part[] }
type Output = {
  status?: string; output?: Part[]; output_text?: string; error?: unknown
}
type Reply = Output & {
  type?: string; delta?: string | { type?: string; text?: string; stop_reason?: string }
  choices?: { delta?: { content?: string }; message?: { content?: string }; text?: string; finish_reason?: string }[]
  response?: Output; content?: Part[]; stop_reason?: string; content_block?: Part
  candidates?: { finishReason?: string; content?: { parts?: Part[] } }[]
  promptFeedback?: { blockReason?: string }; usageMetadata?: unknown
}

export class TemplateFailure extends Error {
  constructor() { super('模型的对话模板解析失败，请更换模型或检查对话模板。') }
}
const invalid = () => new Error('服务回复格式不兼容，请检查渠道的接口协议和模型 ID。')
const incomplete = () => new Error('模型提前停止，请缩短原文或检查模型设置。')
export function isTemplateError(error: unknown) {
  const message = error && typeof error === 'object' && 'message' in error ? error.message : error
  return typeof message === 'string' && /^error rendering prompt with jinja template/i.test(message.trim())
}

function decode(raw: string): Reply {
  try {
    const value: unknown = JSON.parse(raw)
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid()
    return value as Reply
  } catch { throw invalid() }
}

const pad = /^[^\S\t]+|[^\S\t]+$/gu
export function visible(text: string) {
  const trimmed = text.replace(pad, '')
  if ('<think>'.startsWith(trimmed)) return ''
  if (!trimmed.startsWith('<think>')) return trimmed
  const end = trimmed.indexOf('</think>')
  return end < 0 ? '' : trimmed.slice(end + 8).replace(pad, '')
}

// HTTP chunks may split anywhere, including between CR and LF or in the middle
// of a multi-line data event. Only a protocol-specific terminal event means success.
export class ReplyStream {
  private readonly format: APIFormat
  private readonly streaming: boolean
  private buffer = ''
  private afterCR = false
  private lines: string[] = []
  private text = ''
  private last = -Infinity
  private readonly partial: (value: string) => void
  private readonly key?: string
  done = false

  constructor(format: APIFormat, contentType: string, partial: (value: string) => void, key?: string) {
    this.format = format
    this.streaming = /^text\/event-stream\b/i.test(contentType)
    this.partial = partial
    this.key = key
  }

  // A misconfigured endpoint can echo its authorization token inside a
  // successful reply, even split over several SSE deltas. Hold any possible
  // prefix back until it is known to be ordinary text.
  private display(final: boolean) {
    const value = visible(this.text), key = this.key
    if (!key) return value
    if (value === key || (key.length >= 6 && value.includes(key))) {
      throw new Error('服务回复疑似包含密钥，已停止显示。请检查渠道。')
    }
    if (!final && key.length >= 6) {
      let start = value.indexOf(key[0], Math.max(0, value.length - key.length + 1))
      while (start >= 0) {
        if (key.startsWith(value.slice(start))) return value.slice(0, start)
        start = value.indexOf(key[0], start + 1)
      }
    }
    return value
  }

  private accept(raw: string) {
    if (!raw || this.done) return
    if (this.format === 'openai_chat' && raw.trim() === '[DONE]') { this.done = true; return }
    const reply = decode(raw)
    if (reply.error != null || reply.type === 'error') {
      if (!this.text && isTemplateError(reply.error)) throw new TemplateFailure()
      const message = typeof reply.error === 'object' && reply.error && 'message' in reply.error ? reply.error.message : reply.error
      if (typeof message === 'string' && /context (length|window)/i.test(message)) {
        throw new Error('模型的上下文长度不足。请缩短原文或调大模型的上下文长度。')
      }
      throw new Error('模型生成失败，请检查模型服务状态。')
    }
    let fragment: string | undefined
    switch (this.format) {
      case 'openai_chat': {
        if (!Array.isArray(reply.choices)) throw invalid()
        const choice = reply.choices[0]
        if (!choice) return
        if (choice.finish_reason) {
          if (choice.finish_reason !== 'stop') throw incomplete()
          this.done = true
        }
        fragment = choice.delta?.content ?? choice.message?.content ?? choice.text
        break
      }
      case 'openai_responses': {
        if (reply.type === 'response.incomplete' || reply.type === 'response.failed') throw incomplete()
        if (reply.type === 'response.output_text.delta' || reply.type === 'response.refusal.delta') {
          if (typeof reply.delta !== 'string') throw invalid()
          fragment = reply.delta
        } else if (reply.type === 'response.completed' || !this.streaming) {
          const output = reply.response ?? reply
          if (output.error || (output.status && output.status !== 'completed')) throw incomplete()
          if (!this.text) {
            const blocks = (output.output ?? []).filter(item => item.type === 'message').flatMap(item => item.content ?? [])
            fragment = blocks.map(b => b.type === 'output_text' ? b.text : b.type === 'refusal' ? b.refusal : '').join('') || output.output_text
          }
          this.done = true
        }
        break
      }
      case 'anthropic': {
        const delta = typeof reply.delta === 'object' ? reply.delta : undefined
        const stop = delta?.stop_reason ?? reply.stop_reason
        if (stop && !['end_turn', 'stop_sequence', 'refusal'].includes(stop)) throw incomplete()
        if (!this.streaming) fragment = reply.content?.filter(b => b.type === 'text').map(b => b.text).join('')
        else if (reply.type === 'content_block_start' && reply.content_block?.type === 'text') fragment = reply.content_block.text
        else if (reply.type === 'content_block_delta' && delta?.type === 'text_delta') fragment = delta.text
        else if (reply.type === 'message_stop') this.done = true
        break
      }
      case 'gemini_native': {
        if (reply.promptFeedback?.blockReason) throw incomplete()
        const first = reply.candidates?.[0]
        if (!first && reply.usageMetadata) return
        if (!first) throw invalid()
        if (first.finishReason) {
          if (first.finishReason !== 'STOP') throw incomplete()
          this.done = true
        }
        fragment = first.content?.parts?.filter(b => !b.thought).map(b => b.text).join('')
        break
      }
    }
    if (fragment != null && typeof fragment !== 'string') throw invalid()
    if (fragment) {
      this.text += fragment
      const now = performance.now()
      if (now - this.last >= 35) {
        this.last = now
        const value = this.display(false)
        if (value) this.partial(value)
      }
    }
  }

  private line(value: string) {
    if (!value) {
      this.accept(this.lines.join('\n'))
      this.lines = []
    } else if (value === 'data' || value.startsWith('data:')) this.lines.push(value.slice(5).replace(/^ /, ''))
  }

  push(chunk: string) {
    if (this.done || !chunk) return
    if (!this.streaming) { this.buffer += chunk; return }
    // Scan each chunk once, including when a very long line is fragmented
    // into tiny writes. A CR at a boundary already ended the previous line.
    let start = this.afterCR && chunk[0] === '\n' ? 1 : 0
    this.afterCR = chunk.endsWith('\r')
    const breaks = /\r\n|\n|\r/g
    breaks.lastIndex = start
    for (let match; !this.done && (match = breaks.exec(chunk)); ) {
      this.line(this.buffer + chunk.slice(start, match.index))
      this.buffer = ''
      start = breaks.lastIndex
    }
    if (!this.done) this.buffer += chunk.slice(start)
  }

  finish() {
    if (!this.streaming) this.accept(this.buffer)
    else if (!this.done) {
      this.push('\n\n')
      this.line('')
      if (!this.done) throw new Error('回复尚未完成时连接已断开，请重试。')
    }
    const output = this.display(true)
    if (!output.trim()) throw new Error('模型没有返回内容，请检查模型设置。')
    return output
  }
}
