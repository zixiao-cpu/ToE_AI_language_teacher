// Only this module knows about WKWebView. Keep the UI host-independent.
import { device, deviceCall, embedded, guardChanges } from './portable/device'
import { pickImage } from './portable/files'
import * as client from './portable/models'
import * as data from './portable/storage'
import { runAction, suggestMemory } from './portable/actions'
import { type ActionInput, type MemoryKind, type MicroAction, type Preview, type Trigger, type Tone } from './actions/types'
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
  needsKey?: boolean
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
export type Configuration = { settings: Settings; actions: MicroAction[]; recognition: Recognition; recovery?: data.Recovery }
export type Draft = Settings & { apiKey?: string }
export type Permissions = { accessibility: boolean; screenCapture: boolean }
export type ShowEvent = {
  page: 'translate' | 'settings' | 'models' | 'modelHub' | 'ask' | 'actions' | 'memory' | 'refresh' | 'vault' | 'save'
  text?: string; result?: string; target?: Target; actionID?: string; trigger?: Trigger; tone?: Tone
  format?: Format; image?: string; revision?: Conversion; passage?: { start: number; end: number }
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
export const isMac = !!host
export const isNative = isMac || embedded
export function setVaultDirty(dirty: boolean) {
  if (host) void host.postMessage({ action: 'vaultDirty', payload: { dirty } })
  else guardChanges(dirty)
}
export async function cacheNativeDraft(doc: VaultDoc, body: string) {
  const accepted = host ? await host.postMessage<boolean>({ action: 'vaultDraft', payload: { doc, body } })
    : device === 'windows' && await deviceCall<boolean>('vaultDraft', { name: doc.file, body })
  if (!accepted) throw new Error('无法暂存当前草稿，请尽快保存或另存副本。')
}
export const isToolPanel = isMac && !!window.toeToolPanel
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
  if (!host) throw new Error('此功能仅限 macOS 客户端。')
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

export async function configuration(): Promise<Configuration> {
  if (host) return call('configuration')
  const [settings, actions, recovery] = await Promise.all([client.getSettings(), data.getActions(), data.recoverDraft()])
  return { settings, actions, recovery, recognition: { paused: false, conflicts: [] } }
}
export const getSettings = (provider: Settings['provider']) =>
  host ? call<Settings>('getSettings', { provider }) : client.getSettings(provider)
export const saveSettings = (draft: Draft) =>
  host ? call<Settings>('saveSettings', draft) : client.saveSettings(draft)
export const listModels = (draft: Draft) =>
  host ? call<string[]>('listModels', draft) : client.listModels(draft)
export const testConnection = (draft: Draft) =>
  host ? call<string>('testConnection', draft) : client.testConnection(draft)

export type ModelState = { settings: Settings; directory: Directory; platformURL?: string }
export type Allowance = { quota: number; used: number; remaining: number; rpm: number }
export const modelHub = {
  state: () => host ? call<ModelState>('modelState') : client.state(),
  connect: (input: ChannelDraft, signal: AbortSignal) =>
    host ? call<ModelState>('modelConnect', input, signal) : client.connect(input, signal),
  refresh: (id: string, signal: AbortSignal) =>
    host ? call<ModelState>('modelRefresh', { id }, signal) : client.refresh(id, signal),
  select: ({ id, model }: ModelRef, localOnly = false) =>
    host ? call<ModelState>('modelSelect', { id, model, localOnly }) : client.select({ id, model }, localOnly),
  favorite: ({ id, model }: ModelRef) =>
    host ? call<ModelState>('modelFavorite', { id, model }) : client.favorite({ id, model }),
  remove: (id: string) => host ? call<ModelState>('modelRemove', { id }) : client.remove(id),
  usage: () => host ? call<ModelUse[]>('modelUsage') : client.usage(),
  allowance: (id: string, signal: AbortSignal) =>
    host ? call<Allowance>('modelAllowance', { id }, signal) : client.allowance(id, signal),
  clearUsage: () => host ? call<boolean>('modelClearUsage') : client.clearUsage(),
  availability: () => call<Record<CodingTool | 'ccswitch', boolean>>('modelTools'),
  send: ({ id, model }: ModelRef, tool: CodingTool) => call<boolean>('modelExport', { id, model, tool }),
}
export async function getPermissions(): Promise<Permissions> {
  return host ? call('getPermissions') : { accessibility: false, screenCapture: false }
}
export const requestPermission = (kind: keyof Permissions) => call<Permissions>('requestPermission', { kind })
export async function copyText(text: string) {
  if (host) return call<boolean>('copy', { text })
  if (embedded) return deviceCall<boolean>('copy', { text })
  return navigator.clipboard.writeText(text)
}
export type ConversionSource = { text: string; image?: string }
export async function conversionSource(signal: AbortSignal, file?: File) {
  if (!host) {
    if ((await client.getSettings()).provider !== 'local') throw new Error('原图仅限本机模型。请先切换到本地视觉模型，或直接输入文字。')
    return { text: '', image: await pickImage(signal, file) }
  }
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
  host ? call<MicroAction[]>('saveActions', { actions }) : data.saveActions(actions)

export async function execute(settings: Settings, input: ActionInput, signal: AbortSignal,
  partial: Update, confirm: (preview: Preview) => Promise<boolean>, localOnly: boolean) {
  if (!host) return runAction(settings, input, signal, partial, confirm, localOnly)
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
  folders: () => host ? call<Folder[]>('vaultFolders') : data.folders(),
  connect: async () => {
    if (host) return call<Folder | null>('vaultConnect')
    const name = await new Promise<string | null>(resolve => {
      window.dispatchEvent(new CustomEvent('snugcreatefolder', { detail: resolve }))
    })
    return name ? data.createFolder(name) : null
  },
  disconnect: (folder: string) => host ? call<void>('vaultDisconnect', { folder }) : data.removeFolder(folder),
  search: (folder: string, query: string, signal: AbortSignal) =>
    host ? call<string[]>('vaultSearch', { folder, query }, signal) : data.search(folder, query, signal),
  read: (folder: string, file: string) =>
    host ? call<VaultDoc>('vaultRead', { folder, file }) : data.read(folder, file),
  collect: (folder: string, clip: Clip, title: string, tags: string[]) =>
    host ? call<boolean>('vaultCollect', { folder, ...clip, title, tags }) : data.collect(folder, clip, title, tags),
  update: (doc: VaultDoc) => host ? call<VaultDoc>('vaultUpdate', doc) : data.update(doc),
  create: (folder: string, file: string, body: string, copiedFrom?: VaultDoc) =>
    host ? call<VaultDoc>('vaultCreate', { folder, file, body }) : data.create(folder, file, body, copiedFrom),
  move: ({folder, file, version}: DocumentRef, destination: string, name: string) =>
    host ? call<VaultDoc>('vaultMove', { folder, file, version, destination, name })
      : data.move({ folder, file, version }, destination, name),
  delete: ({folder, file, version}: DocumentRef) =>
    host ? call<void>('vaultDelete', {folder, file, version}) : data.deleteNote({ folder, file, version }),
}

export type Memory = { id: string; kind: MemoryKind; text: string; scope: MicroAction['memoryScope']; enabled: boolean }
export const memories = {
  list: () => host ? call<Memory[]>('getMemories') : data.getMemories(),
  suggest: (feedback: string, signal: AbortSignal) =>
    host ? call<string>('suggestMemory', { feedback }, signal) : suggestMemory(feedback, signal),
  change: async (before?: Memory, after?: Memory) => {
    if (host) {
      const payload = { ...(before && { before }), ...(after && { after }) }
      await call<boolean>(before ? 'changeMemory' : 'addMemory', payload)
    } else await data.changeMemory(before, after)
    window.dispatchEvent(new Event('memorychange'))
  },
}
