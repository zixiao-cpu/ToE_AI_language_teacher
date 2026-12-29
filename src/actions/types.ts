import presets from '../../native/Resources/Actions.json'
import type { QuestionInput } from '../ask/conversation'
import type { Language, Settings } from '../bridge'
import type { Format } from './conversion'

export const entries = { workbench: '工作台', selection: '划词', capture: '截图' }
export const modes = { stream: '直接输出', diff: '改动对比', chat: '多轮问答' }
export const tones = { concise: '更简洁', email: '邮件礼貌版', english: '地道英文', academic: '学术书面化', correct: '仅纠错不改原意' }
export const scopes = { general: '通用', email: '邮件', writing: '写作' }
export const memoryKinds = { shortTerm: '短期记忆', personality: '个性记忆', longTerm: '长期记忆' }
export type MemoryKind = keyof typeof memoryKinds
export type Tone = keyof typeof tones
export type Trigger = keyof typeof entries
export type MicroAction = {
  id: string; name: string; enabled: boolean; triggers: Trigger[]; prompt: string
  memoryKinds: MemoryKind[]; memoryScope: keyof typeof scopes; outputMode: keyof typeof modes
}
export const builtins = presets as MicroAction[]
export type ActionInput = {
  id: string; text?: string; source?: Language; target?: Settings['target']; tone?: Tone; question?: QuestionInput
  format?: Format; image?: string
}
export type Preview = {
  baseURL: string; model: string; messages: { role: 'system' | 'user' | 'assistant'; content: string }[]
}
