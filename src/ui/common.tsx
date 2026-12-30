import { useLayoutEffect } from 'preact/hooks'
import type { ComponentProps } from 'preact'
import { Check, ChevronDown, Cloud, Copy, LoaderCircle, Minus, Monitor, Plus, type LucideIcon } from 'lucide-preact'
import { copyText, type Language, type Settings } from '../bridge'
import type { Conversion, Format } from '../actions/conversion'
import type { Passage } from '../ask/conversation'
import { useFeedback } from './hooks'
import { services } from '../models/catalog'
import { productName } from '../../package.json'
import logoURL from './logo.png'

export type Target = Settings['target']

export type WorkItem = {
  actionID: string
  name: string
  tone: import('../actions/types').Tone
  format?: Format
  revision?: Conversion
  text: string
  passage?: Passage
  result: string
  source: Language
  target: Target
}

export const targets = { zh: '简体中文', en: '英语' }
export const languageLabels = { auto: '自动检测', ...targets }

export { services }

function serviceName(settings: Settings) {
  const url = settings.baseURL.replace(/\/+$/, '')
  return services[settings.provider].find(item => item.url === url)?.name
    ?? '自定义服务'
}

export function IconButton({ label, icon: Icon, size = 16, ...props }: {
  label: string; icon: LucideIcon; size?: number
} & ComponentProps<'button'>) {
  return <button type="button" class="toe-icon" aria-label={label} title={label} {...props}><Icon size={size} /></button>
}

export function CopyButton({ text, answer = false, label = '复制', title }: { text: string; answer?: boolean; label?: string; title?: string }) {
  const [status, setStatus] = useFeedback()
  useLayoutEffect(() => setStatus(''), [text])
  const Icon = status === '已复制' ? Check : Copy
  return <button class={answer ? 'toe-text-button' : 'toe-text-button toe-copy'}
    aria-label={answer ? '复制回答' : undefined} disabled={!text} title={title}
    onClick={() => copyText(text).then(() => setStatus('已复制'), () => setStatus('复制失败'))}>
    <Icon size={answer ? 14 : 16} /><span aria-live="polite">{status || label}</span>
  </button>
}

export type OpenModels = (anchor?: HTMLElement, localOnly?: boolean) => void

export function ModelButton({ settings, open, compact, localOnly }: {
  settings: Settings; open: OpenModels; compact?: boolean; localOnly?: boolean
}) {
  const cloud = settings.provider === 'cloud'
  const Icon = cloud ? Cloud : Monitor
  const name = settings.channelName || serviceName(settings)
  return <button class={compact ? undefined : 'toe-text-button action-provider'} aria-haspopup="dialog"
    onClick={e => open(e.currentTarget, localOnly)} title={name + ' · ' + (settings.model || '自动选择') + '，点击切换模型'}>
    <Icon size={compact ? 14 : 15} /><span>{cloud ? '云端' : compact ? '本地' : '本机'} · {settings.model || name}</span><ChevronDown size={13} />
  </button>
}

export function Spinner() {
  return <LoaderCircle class="toe-spinner" aria-hidden="true" size={17} />
}

export function Brand() {
  return <span class="toe-brand"><img src={logoURL} alt="" width="26" height="26" />{productName}</span>
}

export function TextSize({ value, onChange, resetTo = 100, showValue }: {
  value: number; onChange: (value: number) => void; resetTo?: number; showValue?: boolean
}) {
  return <div class="toe-zoom" role="group" aria-label="正文字号">
    <IconButton label="缩小字号" icon={Minus} size={14} disabled={value <= 85} onClick={() => onChange(value - 5)} />
    <button type="button" class="toe-icon" title="恢复默认字号" aria-label={'恢复默认字号，当前 ' + value + '%'}
      onClick={() => onChange(resetTo)}>{showValue ? value + '%' : 'Aa'}</button>
    <IconButton label="放大字号" icon={Plus} size={14} disabled={value >= 140} onClick={() => onChange(value + 5)} />
  </div>
}

export function Choice<T extends string>({ value, options, onChange, ...props }: {
  value: T; options: Partial<Record<T, string>>; onChange: (value: T) => void
  id?: string; class?: string; disabled?: boolean; 'aria-label'?: string
}) {
  return <select {...props} value={value} onChange={e => onChange(e.currentTarget.value as T)}>
    {(Object.keys(options) as T[]).map(key => <option key={key} value={key}>{options[key]}</option>)}
  </select>
}

export function LanguageMenu({ value, onChange, source }: {
  value: Language; onChange: (language: Language) => void; source?: boolean
}) {
  return <div class="toe-language">
    <span aria-hidden="true">{languageLabels[value]}</span>
    <Choice aria-label={source ? '原文语言' : '译文语言'} value={value}
      options={source ? languageLabels : targets} onChange={onChange} />
    <ChevronDown size={13} aria-hidden="true" />
  </div>
}
