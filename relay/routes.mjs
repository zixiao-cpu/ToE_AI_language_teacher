const formats = ['openai_chat', 'openai_responses', 'anthropic', 'gemini_native']
const looksLikeKey = value => /(?:^|[\s/=:])(?:sk-[a-zA-Z0-9_-]{12,}|AIza[a-zA-Z0-9_-]{24,})/.test(value)
const modelID = value => typeof value === 'string' && /^[^\s\x00-\x1f\x7f]{1,256}$/u.test(value) &&
  Buffer.byteLength(value) <= 256 && !looksLikeKey(value)

export function readRoutes(config, env) {
  if (!Array.isArray(config?.channels) || !config.channels.length) throw new Error('请至少配置一个上游渠道。')
  const routes = new Map()
  for (const [index, channel] of config.channels.entries()) {
    const { baseURL, apiKeyEnv, format = 'openai_chat', models } = channel ?? {}
    const location = '第 ' + (index + 1) + ' 个渠道'
    let url, decoded
    try { url = new URL(baseURL); decoded = decodeURIComponent(baseURL) } catch { throw new Error(location + '地址无效。') }
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if (typeof baseURL !== 'string' || !/^https?:\/\/[^/]+/i.test(baseURL) || baseURL.split('/')[2].includes('@') ||
        url.username || url.password || url.port === '0' || /[?#,\\\s]/.test(decoded) || looksLikeKey(decoded) ||
        (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) {
      throw new Error(location + '需要无凭据和参数的 HTTPS 地址，仅本地可用 HTTP。')
    }
    if (!formats.includes(format)) throw new Error(location + '协议无效。')
    const secret = apiKeyEnv && Object.hasOwn(env, apiKeyEnv) ? env[apiKeyEnv] : undefined
    if ((!local || apiKeyEnv) && (typeof apiKeyEnv !== 'string' || !/^[A-Z][A-Z_0-9]*$/.test(apiKeyEnv) ||
        !secret || !/^[\x21-\x7e]{1,4096}$/.test(secret))) {
      throw new Error(location + '缺少有效的上游密钥环境变量。')
    }
    const containsSecret = text => secret && (text === secret || secret.length >= 6 && text.includes(secret))
    if (containsSecret(decoded)) throw new Error(location + '地址中不能包含上游密钥。')
    if (!models || Array.isArray(models) || typeof models !== 'object' || !Object.keys(models).length) {
      throw new Error(location + '缺少模型映射。')
    }
    for (const [alias, model] of Object.entries(models)) {
      if (model === 'replace-with-your-model-id') throw new Error(location + '请把示例占位符替换为真实模型 ID。')
      if (!modelID(alias) || !modelID(model) || containsSecret(alias) || containsSecret(model) || routes.has(alias) ||
          (format === 'gemini_native' && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(model))) {
        throw new Error(location + '存在无效或重复的模型名。')
      }
      routes.set(alias, { url: url.href.replace(/\/+$/, ''), secret, model, format })
    }
  }
  return routes
}

const chatOptions = [
  'temperature', 'top_p', 'stop', 'presence_penalty', 'frequency_penalty', 'response_format', 'tools',
  'tool_choice', 'parallel_tool_calls', 'reasoning_effort', 'stream_options', 'seed',
]

export class InvalidRequest extends Error {}

// Destinations, model mapping, credentials and output ceilings belong to the
// operator. Client headers and provider-specific routing fields stay here.
export function toUpstream(route, input) {
  const { url, secret, model, format } = route
  const { messages, stream = false } = input
  const tokens = input.max_completion_tokens ?? input.max_tokens ?? 4096
  if (!Array.isArray(messages) || !messages.length || messages.length > 256 || typeof stream !== 'boolean' ||
      !Number.isInteger(tokens) || tokens < 1 || tokens > 16384 || (input.n !== undefined && input.n !== 1)) throw new InvalidRequest()
  const chat = format === 'openai_chat'
  const roles = ['system', 'user', 'assistant', 'developer', ...(chat ? ['tool'] : [])]
  for (const message of messages) {
    if (!roles.includes(message?.role) || (typeof message.content !== 'string' &&
        !(chat && (Array.isArray(message.content) || (message.role === 'assistant' && message.tool_calls))))) {
      throw new InvalidRequest()
    }
  }
  if (!chat && (input.tools || input.tool_choice || input.response_format)) throw new InvalidRequest()
  const headers = { 'content-type': 'application/json', accept: stream ? 'text/event-stream' : 'application/json' }
  if (chat || format === 'openai_responses') {
    if (secret) headers.authorization = 'Bearer ' + secret
    if (chat) {
      const body = { model, messages, stream }
      for (const opt of chatOptions) if (Object.hasOwn(input, opt)) body[opt] = input[opt]
      body[input.max_completion_tokens != null || /^o[1-9]|^gpt-[5-9]/.test(model) ? 'max_completion_tokens' : 'max_tokens'] = tokens
      return { endpoint: url + '/chat/completions', body, headers }
    }
    return { endpoint: url + '/responses', headers, body: {
      model, input: messages, stream, store: false, max_output_tokens: tokens,
    } }
  }

  const turns = messages.filter(m => m.role === 'user' || m.role === 'assistant')
  const system = messages.filter(m => m.role === 'system' || m.role === 'developer').map(m => m.content).join('\n\n')
  if (!turns.length) throw new InvalidRequest()
  if (format === 'anthropic') {
    if (secret) headers['x-api-key'] = secret
    headers['anthropic-version'] = '2023-06-01'
    return { endpoint: url + '/messages', headers, body: {
      model, messages: turns, stream, max_tokens: tokens, ...(system && { system }),
      ...(input.temperature != null && { temperature: input.temperature }),
    } }
  }
  if (secret) headers['x-goog-api-key'] = secret
  const method = stream ? ':streamGenerateContent?alt=sse' : ':generateContent'
  return { endpoint: url + '/models/' + model + method, headers, body: {
    ...(system && { systemInstruction: { parts: [{ text: system }] } }),
    contents: turns.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
    generationConfig: { maxOutputTokens: tokens, ...(input.temperature != null && { temperature: input.temperature }) },
  } }
}
