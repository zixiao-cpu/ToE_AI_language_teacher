import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowUpRight, ChevronRight, Cloud, History, Languages, Monitor, Settings2, Trash2,
} from 'lucide-react'
import {
  getPermissions, getSettings, onShow, type Permissions, type Settings,
} from '../bridge'
import { Brand, Spinner, languageLabels, messageFor, serviceName, type Translation } from './common'
import Translator from './Translator'
import Preferences from './Preferences'
import './styles.css'

const pages = [
  { id: 'translate', title: '翻译', icon: Languages },
  { id: 'history', title: '本次记录', icon: History },
  { id: 'settings', title: '设置', icon: Settings2 },
] as const
type Page = typeof pages[number]['id']

const historyLimit = 30
type Recent = Translation & { id: number }

export default function App() {
  const [page, setPage] = useState<Page>('translate')
  const [settings, setSettings] = useState<Settings>()
  const [permissions, setPermissions] = useState<Permissions>()
  const [error, setError] = useState('')
  const [entry, setEntry] = useState<Translation>()
  const [history, setHistory] = useState<Recent[]>([])
  const nextID = useRef(0)

  // No disk storage. Each desktop session starts with an empty translation history.
  const remember = useCallback((item: Translation) => {
    const saved = { ...item, id: ++nextID.current }
    setHistory(items => [saved, ...items.filter(other =>
      other.text !== item.text || other.target !== item.target || other.source !== item.source
    )].slice(0, historyLimit))
  }, [])

  const loadSettings = useCallback(async () => {
    setError('')
    try {
      setSettings(await getSettings())
    } catch (failure) {
      setError(messageFor(failure))
    }
  }, [])

  const refreshPermissions = useCallback(async () => {
    try {
      setPermissions(await getPermissions())
    } catch {
      // Translation is still available if the OS cannot report capture permissions.
      setPermissions(undefined)
    }
  }, [])

  useEffect(() => {
    void loadSettings()
    void refreshPermissions()
    window.addEventListener('focus', refreshPermissions)
    return () => window.removeEventListener('focus', refreshPermissions)
  }, [loadSettings, refreshPermissions])

  useEffect(() => onShow(event => {
    void refreshPermissions()
    setPage(event.page)
    if (event.text !== undefined) {
      setEntry({
        text: event.text, result: event.result ?? '',
        target: event.target ?? settings?.target ?? 'zh', source: 'auto',
      })
    }
  }), [settings?.target, refreshPermissions])

  if (!settings) {
    return (
      <div className="toe-app toe-loading">
        {error ? (
          <>
            <p role="alert">{error}</p>
            <button className="toe-primary" onClick={loadSettings}>重新加载</button>
          </>
        ) : <Spinner />}
      </div>
    )
  }

  const local = settings.provider === 'local'
  const ProviderIcon = local ? Monitor : Cloud
  const openPreferences = () => setPage('settings')

  return (
    <div className="toe-app">
      <header className="toe-header">
        <Brand />
        <nav aria-label="主导航">
          {pages.map(({ id, icon: Icon, title }) => (
            <button
              key={id} aria-current={page === id ? 'page' : undefined}
              onClick={() => setPage(id)}
            >
              <Icon size={17} />{title}
            </button>
          ))}
        </nav>
        <button
          onClick={openPreferences} className="toe-provider"
          title={settings.model || '配置翻译服务'}
        >
          <ProviderIcon size={16} />
          <span>{local ? '本地' : '云端'} · {serviceName(settings)}</span>
          <ChevronRight size={14} />
        </button>
      </header>
      <main>
        <Translator
          active={page === 'translate'} settings={settings} entry={entry}
          openPreferences={openPreferences} remember={remember}
          permissions={permissions}
        />
        {page === 'settings' && (
          <Preferences
            settings={settings} permissions={permissions}
            refreshPermissions={refreshPermissions} onSaved={setSettings}
          />
        )}
        {page === 'history' && (
          <section className="toe-history toe-scroll">
            <div className="toe-page-heading">
              <div>
                <h1>本次记录</h1>
                <p>仅保留最近 {historyLimit} 条主窗口翻译记录，退出 ToE 时清除。</p>
              </div>
              {history.length > 0 && (
                <button className="toe-outlined" onClick={() => setHistory([])}>
                  <Trash2 size={15} />清空记录
                </button>
              )}
            </div>
            {history.length === 0 ? (
              <div className="toe-empty-history">
                <History size={42} strokeWidth={1.5} />
                <h2>暂无翻译记录</h2>
                <button className="toe-link" onClick={() => setPage('translate')}>去翻译</button>
              </div>
            ) : history.map(item => (
              <article key={item.id} className="toe-record">
                <button
                  className="toe-restore" aria-label={'查看翻译 ' + item.text.slice(0, 64)}
                  onClick={() => { setEntry({ ...item }); setPage('translate') }}
                >
                  <span>
                    <small>{languageLabels[item.source]} → {languageLabels[item.target]}</small>
                    <strong>{item.text}</strong>
                    <span>{item.result}</span>
                  </span>
                  <ArrowUpRight size={18} />
                </button>
                <button
                  aria-label="删除记录" title="删除记录" className="toe-icon"
                  onClick={() => setHistory(items => items.filter(other => other.id !== item.id))}
                >
                  <Trash2 size={16} />
                </button>
              </article>
            ))}
          </section>
        )}
      </main>
    </div>
  )
}
