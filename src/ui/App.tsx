import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import {
  ArrowLeft, ArrowUpRight, Boxes, Brain, History, FolderOpen, PanelsTopLeft, MessagesSquare, Settings as SettingsIcon, Trash2,
} from 'lucide-preact'
import { getSettings, isNative, onShow, setWindowLayout, type Configuration, type Recognition, type Settings } from '../bridge'
import { Brand, IconButton, historyLimit, languageLabels, type WorkItem } from './common'
import Workbench, { type WorkbenchHandle } from './Workbench'
import { markdown, type Conversion } from '../actions/conversion'
import Preferences, { type PreferenceSection } from './Preferences'
import './styles.css'
import Vault from '../vault/Vault'
import { MemoryPage } from '../actions/Manager'
import ChatWorkspace, { type ChatEntry } from '../ask/ChatWorkspace'
import ModelHub from '../models/ModelHub'
import ModelPicker from '../models/ModelPicker'

const workspaces = {
  ask: { label: '问答', icon: MessagesSquare },
  translate: { label: '工作台', icon: PanelsTopLeft },
  memory: { label: '记忆', icon: Brain },
  vault: { label: '箱子', icon: FolderOpen },
  modelHub: { label: '模型', icon: Boxes },
}
type Workspace = keyof typeof workspaces
const workspaceIDs = Object.keys(workspaces) as Workspace[]
type Page = Workspace | 'history' | PreferenceSection

type Recent = WorkItem & { historyID: number }

export default function App(initial: Configuration) {
  const [page, setPage] = useState<Page>('translate')
  const [settings, setSettings] = useState(initial.settings)
  const [recognition, setRecognition] = useState(initial.recognition)
  const [actions, setActions] = useState(initial.actions)
  const workbench = useRef<WorkbenchHandle>(null)
  const [chat, setChat] = useState<ChatEntry>()
  const [localSettings, setLocalSettings] = useState<Settings>()
  const [picker, setPicker] = useState<{ anchor: HTMLElement; localOnly: boolean }>()
  const [adding, setAdding] = useState(false)
  function manageModels(add = false) {
    setPicker(undefined)
    setAdding(add)
    setPage('modelHub')
  }
  function openModels(anchor?: HTMLElement, localOnly = false) {
    if (anchor) setPicker({ anchor, localOnly })
    else manageModels()
  }
  useLayoutEffect(() => {
    if (page !== 'modelHub') setAdding(false)
    setPicker(undefined)
  }, [page])
  function ask(text: string, id: string, local?: Settings) {
    if (local) setLocalSettings(local)
    setChat({ source: text, actionID: id, localOnly: !!local })
    setPage('ask')
  }
  function saved(next: Settings) {
    setSettings(next)
    if (localSettings) void getSettings('local').then(setLocalSettings)
  }
  const [history, setHistory] = useState<Recent[]>([])
  const origin = useRef<Workspace>('translate')
  const workspace = page in workspaces
  if (workspace) origin.current = page as Workspace
  const nextID = useRef(0)
  const container = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const update = (event: Event) => setRecognition((event as CustomEvent<Recognition>).detail)
    window.addEventListener('recognitionchange', update)
    return () => window.removeEventListener('recognitionchange', update)
  }, [])

  useEffect(() => {
    if (!isNative || !container.current) return
    const header = container.current.querySelector<HTMLElement>('.toe-header')
    const navigation = header?.querySelector('nav')
    const home = header?.querySelector<HTMLElement>('.toe-home')
    const tabs = header?.querySelector<HTMLElement>('.toe-tabs')
    const editor = container.current.querySelector<HTMLElement>('.toe-input')
    if (!header || !navigation || !editor || !tabs || !home) return
    const observer = new ResizeObserver(() => setWindowLayout({
      headerHeight: header.offsetHeight,
      tabWidth: tabs.offsetWidth,
      homeLeft: home.offsetLeft, homeRight: home.offsetLeft + home.offsetWidth,
      navigationInset: header.getBoundingClientRect().right - navigation.getBoundingClientRect().left,
      bottomInset: editor.offsetHeight ? parseFloat(getComputedStyle(editor).paddingBottom) : 0,
    }))
    for (const element of [header, home, navigation, tabs, editor]) observer.observe(element)
    return () => observer.disconnect()
  }, [])

  // Workbench history stays in memory.
  function remember(item: WorkItem) {
    const saved = { ...item, historyID: ++nextID.current }
    const fields = ['actionID', 'tone', 'text', 'target', 'source', 'format', 'result'] as const
    // Only collapse duplicate, unedited results. Rerunning the same source must keep prior corrections.
    setHistory(items => [saved, ...items.filter(other =>
      other.revision || fields.some(key => other[key] !== item[key]))].slice(0, historyLimit))
    return saved.historyID
  }

  function revise(historyID: number, revision: Conversion) {
    setHistory(items => items.map(item => item.historyID === historyID ? { ...item, revision } : item))
  }

  useEffect(() => onShow(event => {
    if (event.page === 'refresh' || event.page === 'save') return
    setPage(event.page === 'settings' ? 'general' : event.page)
    if (event.page === 'translate' && event.text !== undefined) {
      return workbench.current?.open({
        actionID: event.actionID ?? 'translate', tone: event.tone ?? 'concise',
        name: actions.find(a => a.id === event.actionID)?.name ?? '翻译',
        text: event.text, result: event.result ?? '',
        format: event.format, revision: event.revision, image: event.image,
        target: event.target ?? settings.target, source: 'auto',
      })
    }
  }), [settings.target, actions])

  const inSettings = !workspace && page !== 'history'
  return (
    <div class="toe-app" data-native={isNative} ref={container}>
      <header class="toe-header">
        <button class="toe-home" aria-label="返回工作台" onClick={() => setPage('translate')}><Brand /></button>
        <div class="toe-tabs" role="group" aria-label="功能">
          {workspaceIDs.map(id => {
            const { label, icon: Icon } = workspaces[id]
            return <button key={id} aria-pressed={page === id} onClick={() => setPage(id)} title={label}>
              <Icon size={16} />{label}
            </button>
          })}
        </div>
        <nav aria-label="主导航">
          {!workspace && (
            <button class="toe-text-button toe-back" onClick={() => setPage(origin.current)}>
              <ArrowLeft size={15} />返回{workspaces[origin.current].label}
            </button>
          )}
          <IconButton label="本次记录" icon={History} size={17} aria-current={page === 'history' ? 'page' : undefined}
            onClick={() => setPage(page === 'history' ? origin.current : 'history')} />
          <button class="toe-text-button" aria-label="设置" title="设置"
            aria-current={inSettings ? 'page' : undefined} onClick={() => setPage('general')}>
            <SettingsIcon size={17} />设置
          </button>
        </nav>
      </header>
      <main>
        <Workbench actions={actions} ask={ask} recognition={recognition}
          active={page === 'translate'} settings={settings} handle={workbench} revise={revise}
          openPreferences={openModels} openActions={() => setPage('actions')} remember={remember}
        />
        <Vault active={page === 'vault'} onAsk={async text => ask(text, 'ask', await getSettings('local'))} />
        <MemoryPage active={page === 'memory'} actions={actions} openActions={() => setPage('actions')} />
        <ChatWorkspace entry={chat} active={page === 'ask'} settings={settings} localSettings={localSettings}
          actions={actions} openModels={openModels} />
        {page === 'modelHub' && <ModelHub adding={adding} onSaved={saved} />}
        {picker && <ModelPicker {...picker} settings={picker.localOnly ? localSettings! : settings}
          close={() => setPicker(undefined)} manage={manageModels} saved={saved} />}
        {inSettings && <Preferences section={page as PreferenceSection} onSectionChange={setPage} settings={settings} onSaved={saved}
          actions={actions} onActionsChange={setActions} recognition={recognition} openModels={() => manageModels()} />}
        {page === 'history' && <section class="toe-history toe-scroll">
          <div class="toe-page-heading">
            <div><h1>本次记录</h1><p>仅保留最近 {historyLimit} 条工作台记录，退出应用时清除。</p></div>
            {!!history.length && <button class="toe-outlined" onClick={() => setHistory([])}><Trash2 size={15} />清空记录</button>}
          </div>
          {!history.length && <div class="toe-empty-history">
            <History size={42} strokeWidth={1.5} /><h2>暂无处理记录</h2>
            <button class="toe-link" onClick={() => setPage('translate')}>去工作台</button>
          </div>}
          {history.map(item => <article key={item.historyID} class="toe-record">
            <button class="toe-restore" aria-label={'查看记录 ' + item.text.slice(0, 64)}
              onClick={() => { void workbench.current?.open(item); setPage('translate') }}>
              <span>
                <small>{item.actionID === 'translate' ? languageLabels[item.source] + ' → ' + languageLabels[item.target] : item.name}</small>
                <strong>{item.text}</strong>
                <span>{item.revision ? markdown(item.revision) : item.result}</span>
              </span>
              <ArrowUpRight size={18} />
            </button>
            <IconButton label="删除记录" icon={Trash2} onClick={() => setHistory(items => items.filter(other => other.historyID !== item.historyID))} />
          </article>)}
        </section>}
      </main>
    </div>
  )
}
