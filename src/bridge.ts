// Only this module knows about WKWebView. Keep the UI host-independent.
import { productName } from '../package.json'
import { builtins, type ActionInput, type MemoryKind, type MicroAction, type Preview, type Trigger, type Tone } from './actions/types'
import type { Conversion, Format } from './actions/conversion'
import type { Shortcuts } from './shortcuts'
import type { APIFormat, ChannelDraft, CodingTool, Directory, ModelRef, ModelUse } from './models/catalog'
export type Language = 'auto' | 'zh' | 'en'
type Target = Exclude<Language, 'auto'>
export type Settings = {
  provider: 'local' | 'cloud'
  baseURL: string
  model: string
  hasKey: boolean
  selectionMode: 'button' | 'auto' | 'shortcut'
  target: Target
  fontPercent?: number
  menuOnly?: boolean
  shortcuts?: Shortcuts
  channelID?: string
  channelName?: string
  apiFormat?: APIFormat
}
export type Recognition = { paused: boolean; conflicts: string[] }
export type Configuration = { settings: Settings; actions: MicroAction[]; recognition: Recognition }
export type Draft = Settings & { apiKey?: string }
export type Permissions = { accessibility: boolean; screenCapture: boolean }
export type ShowEvent = {
  page: 'translate' | 'settings' | 'models' | 'modelHub' | 'ask' | 'actions' | 'memory' | 'refresh' | 'vault' | 'save'
  text?: string; result?: string; target?: Target; actionID?: string; trigger?: Trigger; tone?: Tone
  format?: Format; image?: string; revision?: Conversion
}
type HostEvent = { id: number; partial: string } | { show: ShowEvent; handoff?: boolean } | { change: 'settings' | 'actions' | 'vault' | 'memory' | 'usage' }
  | { recordedShortcut: string } | { recognition: Recognition } | { cancelHandoff: true }
type ShowHandler = (event: ShowEvent) => void | boolean | Promise<boolean>
type Update = (text: string) => void
declare global {
  interface Window {
    webkit?: { messageHandlers?: { toe?: { postMessage: <T = void>(message: object) => Promise<T> } } }
    toeToolPanel?: boolean
    toeReceive: (message: HostEvent) => void | boolean | Promise<boolean>
  }
}
const host = window.webkit?.messageHandlers?.toe
export const isNative = !!host
export const isToolPanel = isNative && !!window.toeToolPanel
export const setShortcutRecording = (enabled: boolean) =>
  host?.postMessage({ action: 'recordShortcut', payload: { enabled } })
const streams = new Map<number, Update>()
let nextID = 0
let listener: ShowHandler | undefined
let queued: ShowEvent | undefined
const aborted = () => new DOMException('已取消', 'AbortError')
window.toeReceive = event => {
  if ('partial' in event) return streams.get(event.id)?.(event.partial)
  if ('cancelHandoff' in event) {
    window.dispatchEvent(new Event('cancelhandoff'))
    return
  }
  if ('recordedShortcut' in event) {
    window.dispatchEvent(new CustomEvent('shortcutrecorded', { detail: event.recordedShortcut }))
    return
  }
  if ('recognition' in event) {
    window.dispatchEvent(new CustomEvent('recognitionchange', { detail: event.recognition }))
    return
  }
  if ('change' in event && (event.change === 'memory' || event.change === 'vault' || event.change === 'usage')) {
    window.dispatchEvent(new Event(event.change + 'change'))
    return
  }
  const show: ShowEvent = 'show' in event ? event.show : { page: 'refresh' }
  // The sending panel stays alive until the workbench accepts the transfer.
  if ('show' in event && event.handoff) return listener?.(show) ?? false
  if (listener) listener(show)
  else queued = show
}

export function onShow(callback: ShowHandler) {
  listener = callback
  if (queued) { listener(queued); queued = undefined }
  return () => { if (listener === callback) listener = undefined }
}

async function call<T>(action: string, payload: object = {}, signal?: AbortSignal, partial?: Update): Promise<T> {
  if (!host) throw new Error(`当前为网页预览，请在「${productName}」桌面应用中使用此功能。`)
  if (signal?.aborted) throw aborted()
  const id = ++nextID
  function cancel() {
    streams.delete(id)
    void host?.postMessage({ id, action: 'cancel' })
  }
  if (partial) streams.set(id, partial)
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    const value = await host.postMessage<T>({ id, action, payload })
    // A native picker cancelled with Esc also resolves without a value.
    if (signal?.aborted || value === undefined) throw aborted()
    return value
  } finally {
    streams.delete(id)
    signal?.removeEventListener('abort', cancel)
  }
}

// Browser preview keeps an in-memory profile, never a credential or a model connection.
let preview: Settings = {
  provider: 'local', baseURL: 'http://127.0.0.1:1234/v1', model: '', hasKey: false,
  selectionMode: 'button', target: 'zh',
}
let demoActions = builtins
const previews: Record<Settings['provider'], Settings> = {
  local: preview,
  cloud: { ...preview, provider: 'cloud', baseURL: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
}
export async function configuration(): Promise<Configuration> {
  return host ? call('configuration') : { settings: preview, actions: demoActions, recognition: { paused: false, conflicts: [] } }
}
export async function getSettings(provider: Settings['provider']) {
  if (host) return call<Settings>('getSettings', { provider })
  const { selectionMode, target, menuOnly, fontPercent, shortcuts } = preview
  return { ...previews[provider], selectionMode, target, menuOnly, fontPercent, shortcuts }
}
export async function saveSettings(draft: Draft): Promise<Settings> {
  if (host) return call('saveSettings', draft)
  const { apiKey: _, ...settings } = draft
  preview = { ...settings, hasKey: false }
  previews[preview.provider] = preview
  return { ...preview }
}
export const listModels = (draft: Draft) => call<string[]>('listModels', draft)
export const testConnection = (draft: Draft) => call<string>('testConnection', draft)

export type ModelState = { settings: Settings; directory: Directory; platformURL?: string }
export type Allowance = { quota: number; used: number; remaining: number; rpm: number }
export const modelHub = {
  state: async (): Promise<ModelState> => {
    if (host) return call('modelState')
    const { provider, model, baseURL } = preview
    const id = 'preview'
    return { settings: { ...preview, channelID: id }, directory: { channels: [{
      id, name: preview.channelName ?? (provider === 'local' ? 'LM Studio' : '网页预览'), baseURL, provider,
      apiFormat: preview.apiFormat ?? 'openai_chat', models: [], manual: model ? [model] : [], hasKey: false, platform: false,
    }], favorites: [], recent: [] } }
  },
  connect: (input: ChannelDraft, signal: AbortSignal) => call<ModelState>('modelConnect', input, signal),
  refresh: (id: string, signal: AbortSignal) => call<ModelState>('modelRefresh', { id }, signal),
  select: ({ id, model }: ModelRef, localOnly = false) => call<ModelState>('modelSelect', { id, model, localOnly }),
  favorite: ({ id, model }: ModelRef) => call<ModelState>('modelFavorite', { id, model }),
  remove: (id: string) => call<ModelState>('modelRemove', { id }),
  usage: async () => host ? call<ModelUse[]>('modelUsage') : [],
  allowance: (id: string, signal: AbortSignal) => call<Allowance>('modelAllowance', { id }, signal),
  clearUsage: () => call<boolean>('modelClearUsage'),
  availability: () => call<Record<CodingTool | 'ccswitch', boolean>>('modelTools'),
  send: ({ id, model }: ModelRef, tool: CodingTool) => call<boolean>('modelExport', { id, model, tool }),
}
export async function getPermissions(): Promise<Permissions> {
  return host ? call('getPermissions') : { accessibility: false, screenCapture: false }
}
export const requestPermission = (kind: keyof Permissions) => call<Permissions>('requestPermission', { kind })
export const copyText = (text: string) => host ? call<boolean>('copy', { text }) : navigator.clipboard.writeText(text)
export type ConversionSource = { text: string; image?: string }
export async function conversionSource(signal: AbortSignal, file?: File) {
  if (!file) return call<ConversionSource>('captureForConversion', {}, signal)
  if (file.size > 12 * 1024 * 1024) throw new Error('请粘贴不超过 12 MB 的图片。')
  const image = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(new Error('无法读取图片，请重新截图。'))
    reader.readAsDataURL(file)
  })
  return call<ConversionSource>('readConversionImage', { image }, signal)
}
export const closePanel = () => host?.postMessage({ action: 'closePanel' })
export const openWorkbench = (payload: Omit<ShowEvent, 'page'> & { text: string; result: string }) =>
  host?.postMessage({ action: 'openWorkbench', payload })
export const openModelSettings = () => host?.postMessage({ action: 'openModels' })

export const saveActions = async (actions: MicroAction[]) =>
  host ? call<MicroAction[]>('saveActions', { actions }) : (demoActions = actions)

export async function execute(settings: Settings, input: ActionInput, signal: AbortSignal,
  partial: Update, confirm: (preview: Preview) => Promise<boolean>, localOnly: boolean) {
  const { provider, baseURL, model, channelID, apiFormat = 'openai_chat' } = settings
  const payload = { provider, baseURL, model, channelID, apiFormat, input, localOnly }
  if (provider === 'cloud') {
    const confirmation = await call<Preview>('previewAction', payload, signal)
    if (signal.aborted || !await confirm(confirmation)) throw aborted()
    return call<string>('runAction', { ...payload, confirmation }, signal, partial)
  }
  return call<string>('runAction', payload, signal, partial)
}

// Layout is one-way. AppKit must be able to start a drag synchronously on mouse-down.
export function setWindowLayout(payload: {
  headerHeight: number; navigationInset: number; bottomInset: number; tabWidth: number
  homeLeft: number; homeRight: number
}) {
  host?.postMessage({ action: 'windowLayout', payload })
}

export type Folder = { id: string; name: string }
export type DocumentRef = { folder: string; file: string; version: string }
export type VaultDoc = DocumentRef & { body: string }
export type Clip = { source: string; result: string; action: string }
export const vault = {
  folders: async () => host ? call<Folder[]>('vaultFolders') : [],
  connect: () => call<Folder | null>('vaultConnect'),
  disconnect: (folder: string) => call<void>('vaultDisconnect', { folder }),
  search: (folder: string, query: string, signal: AbortSignal) => call<string[]>('vaultSearch', { folder, query }, signal),
  read: (folder: string, file: string) => call<VaultDoc>('vaultRead', { folder, file }),
  collect: (folder: string, clip: Clip, title: string, tags: string[]) =>
    call<boolean>('vaultCollect', { folder, ...clip, title, tags }),
  update: (doc: VaultDoc) => call<VaultDoc>('vaultUpdate', doc),
  create: (folder: string, file: string, body: string) => call<VaultDoc>('vaultCreate', { folder, file, body }),
  move: ({folder, file, version}: DocumentRef, destination: string, name: string) =>
    call<VaultDoc>('vaultMove', { folder, file, version, destination, name }),
  delete: ({folder, file, version}: DocumentRef) => call<void>('vaultDelete', {folder, file, version}),
}

export type Memory = { id: string; kind: MemoryKind; text: string; scope: MicroAction['memoryScope']; enabled: boolean }
let demoMemories: Memory[] = []
export const memories = {
  list: async () => host ? call<Memory[]>('getMemories') : demoMemories,
  suggest: (feedback: string, signal: AbortSignal) => call<string>('suggestMemory', { feedback }, signal),
  change: async (before?: Memory, after?: Memory) => {
    if (host) {
      const payload = { ...(before && { before }), ...(after && { after }) }
      await call<boolean>(before ? 'changeMemory' : 'addMemory', payload)
    } else {
      const remaining = demoMemories.filter(entry => entry.id !== before?.id)
      if (after && remaining.some(m => m.kind === after.kind && m.scope === after.scope && m.text === after.text)) {
        throw new Error('这条记忆已存在。')
      }
      if (after && remaining.length >= 300) throw new Error('最多保存 300 条记忆。')
      demoMemories = after ? [after, ...remaining] : remaining
    }
    window.dispatchEvent(new Event('memorychange'))
  },
}
