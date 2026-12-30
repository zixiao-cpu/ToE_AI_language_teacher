import type { Preview } from '../actions/types'
import type { Draft, ModelState, Settings } from '../bridge'
import { modelIDs, modelKey, resolveAddress, services, type Channel, type ChannelDraft, type ModelRef, type ModelUse, type Provider } from '../models/catalog'
import { deviceCall, embedded } from './device'
import { editPref, readPref } from './storage'
import { containsKey, discover, generate, quota, resemblesKey, validateService, validModel, type Service } from './network'

type SavedChannel = Omit<Channel, 'hasKey' | 'needsKey'> & { account?: string }
type Profile = {
  revision: number; channels: SavedChannel[]; favorites: ModelRef[]; recent: ModelRef[]
  active: Provider; local: ModelRef; cloud?: ModelRef; target: Settings['target']; fontPercent: number
  retired: string[]
}
const sessionKeys = new Map<string, Required<Pick<Service, 'baseURL' | 'apiFormat' | 'key'>>>()
const changed = () => new Error('渠道已变更，请重新打开模型页并选择。')
function localDefault(): SavedChannel {
  // A loopback launcher may point to a different local model on first use.
  // Never let a remote deployment choose which service receives local data.
  const advertised = !embedded && location.hostname === '127.0.0.1'
    ? document.querySelector('meta[name="snug-local"]')?.getAttribute('content') : ''
  const baseURL = advertised && /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1$/.test(advertised)
    ? advertised : services.local[0].url
  return { id: 'legacy-local', ...resolveAddress(baseURL), models: [], manual: [], platform: false }
}
function initial(): Profile {
  const local = localDefault()
  return { revision: 0, channels: [local], active: 'local', local: { id: local.id, model: '' },
    favorites: [], recent: [], target: 'zh', fontPercent: 100, retired: [] }
}
const profile = () => readPref('profile', initial())
function channel(p: Profile, id: string) {
  const entry = p.channels.find(c => c.id === id)
  if (!entry) throw changed()
  return entry
}
function sessionKey(c: SavedChannel) {
  const item = c.account ? sessionKeys.get(c.account) : undefined
  if (item?.baseURL === c.baseURL && item.apiFormat === c.apiFormat) return item.key
}
function publicChannel(c: SavedChannel): Channel {
  const { account, ...data } = c
  const hasKey = embedded ? !!account : !!sessionKey(c)
  return { ...data, hasKey, needsKey: !!account && !hasKey }
}
function settings(p: Profile, provider = p.active): Settings {
  const ref = p[provider]
  const conf: Settings = {
    provider, target: p.target, fontPercent: p.fontPercent, selectionMode: 'button', hasKey: false,
    baseURL: services.cloud[0].url, apiFormat: 'openai_chat', model: 'gpt-4o-mini',
    shortcuts: { run: !embedded && /Mac|iPad|iPhone/.test(navigator.platform) ? 'Meta+Enter' : 'Control+Enter' },
  }
  if (!ref) return conf
  const entry = publicChannel(channel(p, ref.id))
  return { ...conf, model: ref.model, channelID: ref.id, channelName: entry.name,
    baseURL: entry.baseURL, apiFormat: entry.apiFormat, hasKey: entry.hasKey, needsKey: entry.needsKey }
}
export async function getSettings(provider?: Provider) { return settings(await profile(), provider) }
function snapshot(p: Profile): ModelState {
  return { settings: settings(p), directory: { channels: p.channels.map(publicChannel), favorites: p.favorites, recent: p.recent } }
}
export async function state() { return snapshot(await profile()) }

function service(c: SavedChannel, secret?: string): Service {
  const { provider, baseURL, apiFormat } = c
  const key = secret === undefined ? sessionKey(c) : secret.trim() || undefined
  if (!embedded && secret === undefined && c.account && !key) {
    throw new Error('请先在「模型」中编辑该渠道并重新填写密钥。')
  }
  const account = embedded && secret === undefined ? c.account : undefined
  const value = { provider, baseURL, apiFormat, account, key }
  validateService(value)
  return value
}
function credentials(p: Profile, draft: Draft) {
  const address = resolveAddress(draft.baseURL, draft.apiFormat)
  if (address.provider !== draft.provider) throw new Error('地址与服务类型不匹配。')
  const old = p.channels.find(c => c.id === draft.channelID && c.baseURL === address.baseURL &&
    c.apiFormat === address.apiFormat && c.provider === address.provider)
  const entry: SavedChannel = old ?? { ...address, id: crypto.randomUUID(), platform: false, manual: [], models: [] }
  const connection = service(entry, draft.apiKey)
  if (draft.model && !validModel(draft.model, connection)) throw new Error('请填写有效对话模型 ID。本机模式禁止使用托管模型。')
  return { old, entry, connection }
}

async function erase(account: string) {
  sessionKeys.delete(account)
  if (embedded) await deviceCall('keyDelete', { account })
}
// Native rotations use a fresh account. Browser tabs share only a handle,
// so reconnecting one tab must not invalidate another tab's in-memory key.
async function cleanup(ids: string[]) {
  const removed = new Set<string>()
  for (const id of ids) {
    try { await erase(id); removed.add(id) } catch { /* retry on next launch */ }
  }
  if (removed.size) await editPref('profile', initial(), p => ({ ...p, retired: p.retired.filter(id => !removed.has(id)) }))
}
export async function retireKeys() {
  const p = await profile()
  if (p.retired.length) await cleanup(p.retired)
}
function includes(c: SavedChannel, model: string) { return modelIDs(publicChannel(c)).includes(model) }
function use(p: Profile, c: SavedChannel, model: string, activate = true) {
  const ref = { id: c.id, model }
  p[c.provider] = ref
  if (activate) p.active = c.provider
  p.recent = [ref, ...p.recent.filter(item => modelKey(item) !== modelKey(ref))].slice(0, 8)
}

async function commit(p: Profile, rotation?: { entry?: SavedChannel; key?: string; old?: SavedChannel }, signal?: AbortSignal) {
  const entry = rotation?.entry, old = rotation?.old
  const secret = rotation?.key?.trim()
  const account = secret && entry ? (!embedded && entry.account || crypto.randomUUID()) : undefined
  if (entry && rotation?.key !== undefined) entry.account = account
  if (old?.account && old.account !== entry?.account) p.retired.push(old.account)
  const valid = (ref: ModelRef) => p.channels.some(c => c.id === ref.id && includes(c, ref.model))
  p.favorites = p.favorites.filter(valid)
  p.recent = p.recent.filter(valid)
  if (new TextEncoder().encode(JSON.stringify(p)).length > 4_000_000) throw new Error('模型列表过大，请减少渠道或手动指定模型。')
  signal?.throwIfAborted()
  if (secret && entry && account) {
    const { baseURL, apiFormat } = entry
    if ([entry.name, ...entry.models, ...entry.manual].some(s => containsKey(s, secret))) {
      throw new Error('渠道名称或模型列表含密钥，请更改名称或仅使用手填模型。')
    }
    if (embedded) await deviceCall('keySet', { account, baseURL, format: apiFormat, key: secret })
  }
  let saved: Profile
  try {
    saved = await editPref('profile', initial(), current => {
      signal?.throwIfAborted()
      if (current.revision !== p.revision) throw changed()
      return { ...p, revision: p.revision + 1 }
    })
  } catch (error) {
    if (account && embedded) await erase(account)
    throw error
  }
  if (!embedded && entry && secret && account) {
    sessionKeys.set(account, { baseURL: entry.baseURL, apiFormat: entry.apiFormat, key: secret })
  }
  if (saved.retired.length) await cleanup(saved.retired).catch(() => {})
  return snapshot(saved)
}
function put(p: Profile, c: SavedChannel) {
  const index = p.channels.findIndex(row => row.id === c.id)
  const name = c.name.trim()
  const names = new Set(p.channels.filter(row => row.id !== c.id).map(row => row.name.toLowerCase()))
  c.name = name
  for (let n = 2; names.has(c.name.toLowerCase()); n++) {
    const suffix = ' (' + n + ')'
    c.name = name.slice(0, 48 - suffix.length) + suffix
  }
  if (index >= 0) p.channels[index] = c
  else {
    if (p.channels.length >= 64) throw new Error('已保存 64 个渠道，请先移除不再使用的渠道。')
    p.channels.push(c)
  }
}
export async function saveSettings(draft: Draft) {
  const p = await profile()
  const unchanged = settings(p)
  p.fontPercent = Math.min(140, Math.max(85, draft.fontPercent ?? 100))
  p.target = draft.target
  if (draft.apiKey === undefined && draft.channelID === unchanged.channelID &&
    draft.provider === unchanged.provider && draft.baseURL === unchanged.baseURL &&
    draft.apiFormat === unchanged.apiFormat && draft.model === unchanged.model) return (await commit(p)).settings
  const { old, entry } = credentials(p, draft)
  if (!draft.model && entry.provider === 'cloud') throw new Error('请先选择云端模型。')
  const next = { ...entry }
  if (draft.model && !includes(entry, draft.model)) next.manual = [draft.model, ...next.manual]
  put(p, next)
  use(p, next, draft.model)
  return (await commit(p, { entry: next, key: draft.apiKey, old })).settings
}

export async function connect(draft: ChannelDraft, signal: AbortSignal) {
  const p = await profile()
  const old = draft.id ? channel(p, draft.id) : undefined
  const address = resolveAddress(draft.baseURL, draft.apiFormat)
  if (address.provider !== draft.provider || (old && old.provider !== draft.provider)) throw changed()
  const same = old && old.baseURL === address.baseURL && old.apiFormat === address.apiFormat
  const entry: SavedChannel = {
    id: old?.id ?? crypto.randomUUID(), ...address, name: draft.name.trim() || address.name,
    manual: [...new Set(draft.manual)], models: same && !draft.manualOnly ? old.models : [], platform: draft.platform,
    account: same ? old.account : undefined,
  }
  const connection = service(entry, draft.apiKey)
  if (entry.platform && (entry.provider !== 'cloud' || entry.apiFormat !== 'openai_chat')) throw new Error('请检查中转地址和协议。')
  if (entry.name.length > 48 || /[\x00-\x1f]/.test(entry.name) || resemblesKey(entry.name) ||
    containsKey(entry.name, connection.key)) throw new Error('请检查渠道名称，名称不能包含密钥。')
  if (entry.manual.length > 100 || entry.manual.some(id => !validModel(id, connection))) {
    throw new Error('请检查模型 ID，手填模型最多 100 个，本机模式禁止使用托管模型。')
  }
  if (draft.discover) entry.models = await discover(connection, signal)
  const first = entry.manual[0] ?? entry.models[0]
  if (!first) throw new Error('请先读取模型列表或手动填写模型 ID。')
  const ref = p[entry.provider]
  put(p, entry)
  if (!old || ref?.id === entry.id) {
    const keep = ref?.id === entry.id && includes(entry, ref.model) && (ref.model || !entry.manual.length)
    use(p, entry, keep && ref ? ref.model : first, !old)
  }
  return commit(p, { entry, key: draft.apiKey, old }, signal)
}
export async function refresh(id: string, signal: AbortSignal) {
  const p = await profile(), c = channel(p, id)
  c.models = await discover(service(c), signal)
  const ref = p[c.provider]
  if (ref?.id === id && !includes(c, ref.model)) c.manual.unshift(ref.model)
  return commit(p, undefined, signal)
}
export async function select(ref: ModelRef, localOnly: boolean) {
  const p = await profile(), c = channel(p, ref.id)
  if (!includes(c, ref.model) || localOnly && c.provider !== 'local') throw changed()
  service(c)
  use(p, c, ref.model, !localOnly)
  return commit(p)
}
export async function favorite(ref: ModelRef) {
  const p = await profile()
  if (!includes(channel(p, ref.id), ref.model)) throw changed()
  const rows = p.favorites.filter(row => modelKey(row) !== modelKey(ref))
  p.favorites = rows.length === p.favorites.length ? [ref, ...rows] : rows
  return commit(p)
}
export async function remove(id: string) {
  const p = await profile(), old = channel(p, id)
  if (p[p.active]?.id === id) p.active = 'local'
  p.channels = p.channels.filter(c => c.id !== id)
  if (p.cloud?.id === id) delete p.cloud
  if (p.local.id === id) {
    const next = p.channels.find(c => c.provider === 'local') ?? localDefault()
    put(p, next)
    p.local = { id: next.id, model: next.manual[0] ?? next.models[0] ?? '' }
  }
  return commit(p, { old })
}

export async function allowance(id: string, signal: AbortSignal) {
  const c = channel(await profile(), id)
  if (!c.platform) throw changed()
  return quota(service(c), signal)
}
export async function listModels(draft: Draft) {
  const { connection } = credentials(await profile(), draft)
  return discover(connection, new AbortController().signal)
}

const records: ModelUse[] = []
export async function usage() { return records.slice() }
export async function clearUsage() { records.length = 0; return true }

async function complete(c: Service, name: string, requested: string, action: string, messages: Preview['messages'],
  image: string | undefined, signal: AbortSignal, partial: (text: string) => void) {
  const time = Date.now()
  let model = requested
  let status: ModelUse['status'] = 'failed'
  try {
    if (!model) model = (await discover(c, signal))[0]
    const output = await generate(c, model, messages, image, signal, partial)
    status = 'success'
    return output
  } finally {
    if (signal.aborted) status = 'cancelled'
    records.unshift({ time, name, model, action, elapsed: Date.now() - time, status })
    if (records.length > 200) records.pop()
    window.dispatchEvent(new Event('usagechange'))
  }
}
export async function testConnection(draft: Draft) {
  const { entry, connection } = credentials(await profile(), draft)
  if (entry.provider === 'cloud' && !draft.model) throw new Error('请选择要测试的云端模型。')
  await complete(connection, entry.name, draft.model, '测试连接', [
    { role: 'system', content: 'Translate into Simplified Chinese. Output only the translation.' },
    { role: 'user', content: 'Good morning.' },
  ], undefined, new AbortController().signal, () => {})
  return '连接成功，模型已返回内容。'
}

// Revalidate the selected profile immediately before dispatch, then keep the
// service immutable so switching models cannot retarget an in-flight request.
export async function prepare(expected: Settings, localOnly: boolean) {
  const p = await profile()
  const active = settings(p, localOnly ? 'local' : p.active)
  if (active.channelID !== expected.channelID || active.model !== expected.model || active.baseURL !== expected.baseURL ||
    active.apiFormat !== expected.apiFormat || active.provider !== expected.provider) throw changed()
  const c = channel(p, active.channelID!)
  return {
    account: c.account,
    send: (action: string, messages: Preview['messages'], image: string | undefined, signal: AbortSignal, partial: (text: string) => void) =>
      complete(service(c), c.name, active.model, action, messages, image, signal, partial),
  }
}
