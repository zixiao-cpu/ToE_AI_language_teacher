import { ChevronDown, LoaderCircle } from 'lucide-react'
import type { Language, Settings } from '../bridge'
import logoURL from './logo.svg'

export type Target = Settings['target']

export type Translation = {
  text: string
  result: string
  source: Language
  target: Target
}

export const languageLabels = {
  auto: '自动检测',
  zh: '简体中文',
  en: '英语',
} satisfies Record<Language, string>

export const services = {
  local: [
    { name: 'LM Studio', url: 'http://127.0.0.1:1234/v1' },
    { name: 'Ollama', url: 'http://127.0.0.1:11434/v1' },
  ],
  cloud: [
    { name: 'OpenAI', url: 'https://api.openai.com/v1' },
    { name: 'DeepSeek', url: 'https://api.deepseek.com/v1' },
  ],
}

export function serviceName(settings: Settings) {
  const url = settings.baseURL.replace(/\/+$/, '')
  return services[settings.provider].find(item => item.url === url)?.name
    ?? (settings.model || '自定义服务')
}

export function messageFor(error: unknown) {
  return error instanceof Error && error.message ? error.message : '操作未完成，请重试。'
}

export function Spinner() {
  return <LoaderCircle className="toe-spinner" aria-hidden="true" size={17} />
}

export function Brand() {
  return (
    <div className="toe-brand">
      <img src={logoURL} alt="" width="34" height="34" />
      ToE
    </div>
  )
}

export function LanguageMenu({
  value, onChange, source = false,
}: {
  value: Language
  onChange: (language: Language) => void
  source?: boolean
}) {
  return (
    <div className="toe-language">
      <select
        aria-label={source ? '原文语言' : '译文语言'}
        value={value}
        onChange={event => onChange(event.currentTarget.value as Language)}
      >
        {source && <option value="auto">自动检测</option>}
        <option value="zh">简体中文</option>
        <option value="en">英语</option>
      </select>
      <ChevronDown size={15} aria-hidden="true" />
    </div>
  )
}

export function EmptyTranslation() {
  return (
    <svg viewBox="0 0 140 104" width="128" height="96" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="toe-back-paper" x1="15" y1="10" x2="64" y2="80" gradientUnits="userSpaceOnUse">
          <stop stopColor="#B2BAFF" />
          <stop offset="1" stopColor="#828BE6" />
        </linearGradient>
        <linearGradient id="toe-front-paper" x1="95" y1="30" x2="95" y2="88" gradientUnits="userSpaceOnUse">
          <stop stopColor="#FFF" />
          <stop offset="1" stopColor="#F4F5FF" />
        </linearGradient>
      </defs>
      <circle cx="70" cy="51" r="45" fill="#ECEDFC" />
      <g transform="rotate(-11 51 43)">
        <rect x="23" y="16" width="56" height="59" rx="11" fill="#D6DAFA" />
        <rect x="23" y="13" width="56" height="59" rx="11" fill="url(#toe-back-paper)" />
        <path d="M38 55 48 30h3l10 25m-18-9h13" stroke="#fff" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      </g>
      <g transform="rotate(10 92 64)">
        <rect x="63" y="34" width="55" height="57" rx="10" fill="#DBDEFA" />
        <rect x="63" y="31" width="55" height="57" rx="10" fill="url(#toe-front-paper)" stroke="#C5CCF7" strokeWidth="1.5" />
        <path d="M89 44l2 4m-14 4h27m-6 0c-3 10-10 17-21 21m6-16c4 8 10 13 21 16" stroke="#7D89E7" strokeWidth="3.3" strokeLinecap="round" strokeLinejoin="round" />
      </g>
      <path d="M119 17v11m-5.5-5.5h11M24 79v7m-3.5-3.5h7" stroke="#B7BEF9" strokeWidth="2.3" strokeLinecap="round" />
      <circle cx="10" cy="45" r="2.4" fill="#C5CCF6" />
      <circle cx="130" cy="68" r="2.3" fill="#C5CCF6" />
    </svg>
  )
}
