export const formats = {
  openai_chat: 'OpenAI Chat Completions',
  openai_responses: 'OpenAI Responses',
  anthropic: 'Anthropic Messages',
  gemini_native: 'Gemini 原生接口',
}
export type APIFormat = keyof typeof formats
export type Provider = 'local' | 'cloud'
export type Channel = {
  id: string; name: string; baseURL: string; provider: Provider; apiFormat: APIFormat
  models: string[]; manual: string[]; hasKey: boolean; needsKey?: boolean; platform: boolean
}
export type ChannelDraft = Omit<Channel, 'id' | 'models' | 'hasKey'> & { id?: string; apiKey?: string; discover: boolean; manualOnly: boolean }
export type ModelRef = { id: string; model: string }
export type Directory = { channels: Channel[]; favorites: ModelRef[]; recent: ModelRef[] }
export type ModelUse = { time: number; name: string; model: string; action: string; elapsed: number; status: 'success' | 'failed' | 'cancelled' }
export const tools = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI', opencode: 'OpenCode' }
export type CodingTool = keyof typeof tools

type Preset = { name: string; url: string; format?: APIFormat }
export const services: Record<Provider, Preset[]> = {
  local: [
    { name: 'LM Studio', url: 'http://127.0.0.1:1234/v1' },
    { name: 'Ollama', url: 'http://127.0.0.1:11434/v1' },
  ],
  cloud: [
    { name: 'OpenAI', url: 'https://api.openai.com/v1' },
    { name: 'DeepSeek', url: 'https://api.deepseek.com/v1' },
    { name: 'Anthropic · Claude', url: 'https://api.anthropic.com/v1', format: 'anthropic' },
    { name: 'Google · Gemini', url: 'https://generativelanguage.googleapis.com/v1beta', format: 'gemini_native' },
    { name: '通义千问', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
    { name: '智谱 GLM', url: 'https://open.bigmodel.cn/api/paas/v4' },
    { name: 'Kimi', url: 'https://api.moonshot.cn/v1' },
    { name: '火山方舟 · 豆包', url: 'https://ark.cn-beijing.volces.com/api/v3' },
    { name: 'MiniMax', url: 'https://api.minimaxi.com/v1' },
    { name: '腾讯混元', url: 'https://api.hunyuan.cloud.tencent.com/v1' },
    { name: '百度千帆', url: 'https://qianfan.baidubce.com/v2' },
    { name: '硅基流动', url: 'https://api.siliconflow.cn/v1' },
    { name: 'OpenRouter', url: 'https://openrouter.ai/api/v1' },
    { name: 'xAI · Grok', url: 'https://api.x.ai/v1' },
    { name: 'Mistral', url: 'https://api.mistral.ai/v1' },
  ],
}

export function resolveAddress(value: string, protocol?: APIFormat) {
  let address = value.trim()
  if (!address) throw new Error('请填写平台地址。')
  if (!address.includes('://')) {
    const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(address)
    address = (local ? 'http://' : 'https://') + address
  }
  if (/[\s\\?#,]/.test(address) || !/^https?:\/\/[^/]/i.test(address) || /\/\.{1,2}(?:\/|$)/.test(address)) {
    throw new Error('请填写完整地址，移除参数、片段和多余的字符。')
  }
  let url: URL
  try { url = new URL(address) } catch { throw new Error('请输入有效的平台地址。') }
  if (url.username || url.password || url.port === '0' || address.split('/')[2].includes('@')) {
    throw new Error('平台地址不能包含用户名、密码或无效端口。')
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (local && !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(address)) {
    throw new Error('本地服务只支持 localhost、127.0.0.1 或 [::1]。')
  }
  if (!local && url.protocol !== 'https:') throw new Error('云端服务需要 HTTPS 地址。')
  if (!local && !url.hostname.includes('.') && !url.hostname.includes(':')) throw new Error('请填写完整的平台域名。')
  const provider: Provider = local ? 'local' : 'cloud'
  const preset = services[provider].find(p => new URL(p.url).origin === url.origin)
  let path = url.pathname.replace(/\/+$/, '')
  const inferred: APIFormat = /\/responses$/.test(path) ? 'openai_responses'
    : /\/(?:anthropic(?:\/v1)?|messages)$/.test(path) ? 'anthropic'
      : /\/(?:openai|chat\/completions)$/.test(path) ? 'openai_chat'
        : /\/models\/[^/]+:(?:streamG|g)enerateContent$/.test(path) ? 'gemini_native'
          : preset?.format ?? 'openai_chat'
  const apiFormat = protocol ?? inferred
  if (local && apiFormat !== 'openai_chat') throw new Error('本地服务请使用 OpenAI Chat Completions。')
  path = path.replace(/\/(?:chat\/completions|messages|responses|models(?:\/[^/]+:(?:streamG|g)enerateContent)?)$/, '')
  if (!path && preset && apiFormat === (preset.format ?? 'openai_chat')) path = new URL(preset.url).pathname
  if (apiFormat === 'gemini_native' && !/\/v1(beta|alpha)?$/.test(path)) path += '/v1beta'
  if (!path || apiFormat === 'anthropic' && !path.endsWith('/v1')) path += '/v1'
  return { provider, apiFormat, baseURL: url.origin + path, name: preset?.name ?? url.host }
}

export type PastedConfig = { address?: string; key?: string; model?: string; format?: APIFormat }

// Parse only what the user pasted into this form. Never poll the clipboard,
// execute a config, load a remote URL, or attach an old key to a new address.
export function parsePaste(raw: string): PastedConfig {
  if (raw.length > 16384) throw new Error('粘贴内容过长，请仅保留地址、密钥和模型 ID。')
  const text = raw.trim()
  const result: PastedConfig = {}
  const set = (field: 'address' | 'key' | 'model', input: string) => {
    const value = input.trim().replace(/^['"]|['"]$/g, '').replace(/^Bearer\s+/i, '')
    if (!value) return
    if (result[field] && result[field] !== value) throw new Error('检测到多组配置，请每次只粘贴一个渠道。')
    result[field] = value
  }
  if (/^ccswitch:\/\//i.test(text)) {
    let data: URL
    try { data = new URL(text) } catch { throw new Error('无法识别 CC Switch 链接。') }
    const params = data.searchParams
    if (data.host !== 'v1' || data.pathname !== '/import' || params.get('resource') !== 'provider') {
      throw new Error('只支持 CC Switch 的供应商导入链接。')
    }
    for (const value of params.getAll('endpoint')) set('address', value)
    for (const value of params.getAll('apiKey')) set('key', value)
    set('model', params.get('model') ?? '')
    const type = params.get('apiFormat') || ({ claude: 'anthropic', codex: 'openai_responses', gemini: 'gemini_native' } as Record<string, string>)[params.get('app') || '']
    if (Object.hasOwn(formats, type)) result.format = type as APIFormat
    if (!result.address) throw new Error('链接中没有平台地址，请手动填写。')
    return result
  }
  const normalized = text.replace(/["']\s*([:：=])\s*["']/g, '$1').replace(/["']\s*([:：=])(?=\s)/g, '$1')
  const pairs = /(?:^|[\s{,，;；"'])(?:openai_|anthropic_|gemini_|google_gemini_)?(平台地址|接口地址|服务地址|api\s*地址|地址|base[_ -]?url|endpoint|url|api[_ -]?key|key|token|auth_token|密钥|秘钥|模型(?:名称|\s*ID)?|model)\s*[:：=]\s*["']?(?:Bearer\s+)?([^\s"'\x60,，;；}]+)/gi
  for (const [, label, value] of normalized.matchAll(pairs)) {
    set(/地址|url|endpoint/i.test(label) ? 'address' : /模型|model/i.test(label) ? 'model' : 'key', value)
  }
  for (const [value] of text.matchAll(/https?:\/\/[^\s"'，,;；}\x60]+/gi)) set('address', value)
  if (!result.key) {
    for (const [, value] of text.matchAll(/(?:^|[\s"'：:=])(sk-[^\s"',，;；}\x60]+)/gi)) set('key', value)
  }
  if (result.address && !result.key) {
    const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
    if (lines.length === 2 && lines.includes(result.address)) {
      const other = lines.find(value => value !== result.address)
      if (other && /^[A-Za-z0-9._+/-]{12,}={0,2}$/.test(other)) set('key', other)
    }
  }
  return result
}

export function modelIDs(channel: Channel) {
  const ids = [...new Set([...channel.manual, ...channel.models])]
  if (channel.provider === 'local' && !ids.includes('')) ids.push('')
  return ids
}

export function choices(channels: Channel[]) {
  return channels.flatMap(channel => modelIDs(channel).map(model => ({ channel, id: channel.id, model })))
}

export const modelKey = ({ id, model }: ModelRef) => id + '\0' + model
export const modelTitle = (model: string) => model || '自动选择本地模型'
export function matches(channel: Channel, model: string, search: string) {
  const text = [channel.name, channel.baseURL, modelTitle(model)].join(' ').toLowerCase()
  return search.toLowerCase().trim().split(/\s+/).every(word => text.includes(word))
}
