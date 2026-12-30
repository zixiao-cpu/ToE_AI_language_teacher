import { useState } from 'preact/hooks'
import type { JSX } from 'preact'
import { ShieldCheck, Cloud, Cpu, Info, KeyRound, Monitor, SlidersHorizontal, Unplug, Zap } from 'lucide-preact'
import { ActionSettings } from '../actions/Manager'
import type { MicroAction } from '../actions/types'
import { device, keyPolicy } from '../portable/device'
import { getSettings, isMac, listModels, saveSettings, testConnection, type Draft, type Recognition, type Settings } from '../bridge'
import { sameShortcuts } from '../shortcuts'
import { Dialog } from './Dialog'
import { messageFor } from './hooks'
import { services, Spinner } from './common'
import { formats, type APIFormat } from '../models/catalog'
import { AboutPage, AccessPanel, GeneralPage } from './PreferencePages'

const sections = {
  general: { title: '常规', icon: SlidersHorizontal },
  models: { title: '模型设置', icon: Cpu },
  actions: { title: '微动作', icon: Zap },
  access: { title: '系统权限', icon: ShieldCheck },
  about: { title: '关于', icon: Info },
}
export type PreferenceSection = keyof typeof sections
type Props = {
  section: PreferenceSection; onSectionChange: (section: PreferenceSection) => void
  recognition: Recognition
  settings: Settings; onSaved: (settings: Settings) => void
  actions: MicroAction[]; onActionsChange: (actions: MicroAction[]) => void
  openModels: () => void
  shareWaiting: boolean
}
type Task = Settings['provider'] | 'save' | 'test' | 'models'
type Notice = { text: string; error?: boolean; section: PreferenceSection }

function validate(draft: Draft, discovery: boolean) {
  const local = draft.provider === 'local'
  let url: URL
  try { url = new URL(draft.baseURL) } catch { return '请输入完整的 API 地址。' }
  if (url.search || url.hash || url.username || url.password) return 'API 地址不能含密钥、账号、查询参数或片段。'
  if (local) {
    if (!['http:', 'https:'].includes(url.protocol)
      || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
      return '本地服务只支持 127.0.0.1、localhost 或 [::1]。'
    }
  } else {
    if (url.protocol !== 'https:') return '云端服务需要 HTTPS 地址。'
    if (!discovery && !draft.model) return '请填写云端模型名称。'
    if (!draft.hasKey && !draft.apiKey) return '请填写云端 API Key。'
  }
}

export default function Preferences({ section, onSectionChange, settings, onSaved, recognition, actions, onActionsChange, openModels, shareWaiting }: Props) {
  const [previewTest, setPreviewTest] = useState(false)
  const [models, setModels] = useState<string[]>([])
  const [lastSaved, setLastSaved] = useState(settings)
  const [draft, setDraft] = useState<Draft>(settings)
  const [notice, setNotice] = useState<Notice>()
  const [task, setTask] = useState<Task | null>(null)
  const local = draft.provider === 'local'
  const sameEndpoint = lastSaved.baseURL === draft.baseURL.trim() && lastSaved.provider === draft.provider
    && (lastSaved.apiFormat ?? 'openai_chat') === (draft.apiFormat ?? 'openai_chat')
  const hasKey = sameEndpoint && lastSaved.hasKey && draft.apiKey !== ''
  const presets = services[draft.provider]
  const feedback = notice?.section === section ? notice : undefined
  const editable = section === 'general' || section === 'models'
  const changed = draft.provider !== settings.provider || draft.baseURL !== settings.baseURL
    || draft.apiFormat !== settings.apiFormat
    || draft.model !== settings.model || draft.apiKey !== undefined || draft.target !== settings.target
    || !sameShortcuts(draft.shortcuts, settings.shortcuts)
    || !!draft.menuOnly !== !!settings.menuOnly || draft.selectionMode !== settings.selectionMode || (draft.fontPercent ?? 100) !== (settings.fontPercent ?? 100)

  function edit(values: Partial<Draft>) {
    setNotice(undefined)
    setDraft(current => ({ ...current, ...values }))
  }

  function changeURL(baseURL: string, model = draft.model, apiFormat = draft.apiFormat) {
    // A new destination must never inherit a typed or previously stored credential.
    setModels([])
    edit({ baseURL, model, apiFormat, apiKey: undefined })
  }

  async function submit(action: Task, confirmed = false) {
    if (task || action === draft.provider) return
    setNotice(undefined)
    setTask(action)
    try {
      if (action === 'local' || action === 'cloud') {
        const profile = await getSettings(action)
        const { menuOnly = false, fontPercent = 100, target, selectionMode, shortcuts } = draft
        setModels([])
        setLastSaved(profile)
        setDraft({ ...profile, menuOnly, target, fontPercent, shortcuts,
          selectionMode: action === 'cloud' && selectionMode === 'auto' ? 'button' : selectionMode })
        return
      }
      // Omit the key to reuse it only at the saved endpoint. An empty key clears it.
      const { apiKey, ...profile } = draft
      const input: Draft = { ...profile, hasKey, baseURL: draft.baseURL.trim(), model: draft.model.trim() }
      if (apiKey !== undefined || !sameEndpoint) input.apiKey = apiKey?.trim() ?? ''
      const onlyGeneral = action === 'save' && !isMac && sameEndpoint && draft.channelID === settings.channelID &&
        draft.model === settings.model && draft.apiKey === undefined
      const invalid = onlyGeneral ? undefined : validate(input, action === 'models')
      if (invalid) {
        onSectionChange('models')
        setNotice({ section: 'models', text: invalid, error: true })
        return
      }
      if (action === 'test' && !local && !confirmed) return setPreviewTest(true)
      if (action === 'models') {
        const available = await listModels(input)
        setModels(available)
        setNotice({ section, text: `找到 ${available.length} 个模型，请选择后保存。` })
      } else if (action === 'test') {
        setNotice({ section, text: await testConnection(input) })
      } else {
        const saved = await saveSettings(input)
        setLastSaved(saved)
        setDraft(saved)
        onSaved(saved)
        setNotice({ section, text: '设置已保存' })
      }
    } catch (error) {
      setNotice({ section, text: messageFor(error), error: true })
    } finally {
      setTask(null)
    }
  }

  const modelField = { id: 'toe-model', value: draft.model }
  const changeModel = (e: JSX.TargetedEvent<HTMLInputElement | HTMLSelectElement>) => edit({ model: e.currentTarget.value })
  const deferShare = device === 'windows' && (changed || !!task)
  const unsaved = section === 'actions' ? '常规或模型设置有未保存的更改' : '有未保存的更改'
  const waiting = task ? '设置操作完成后可预览分享内容。' : '已暂存分享内容，保存设置后可预览。'
  const status = feedback?.text || (changed ? unsaved : '更改将在保存后生效。')
  return <form class="toe-preferences" data-defer-share={deferShare ? 'true' : undefined}
    onSubmit={e => { e.preventDefault(); void submit('save') }}>
    {previewTest && <Dialog title="测试云端连接" close={() => setPreviewTest(false)}
      confirm={() => { setPreviewTest(false); void submit('test', true) }} submit="确认发送">
      <p>将请求 {draft.baseURL} 的 {draft.model} 翻译以下测试短句，服务商可能计费。</p>
      <blockquote>Good morning.</blockquote>
    </Dialog>}
    <nav aria-label="设置分类" class="toe-settings-nav">
      {Object.entries(sections).filter(([id]) => isMac || id !== 'access').map(([id, { title, icon: Icon }]) =>
        <button key={id} type="button" data-section={id} aria-current={section === id ? 'page' : undefined}
          onClick={() => onSectionChange(id as PreferenceSection)}><Icon size={17} />{title}</button>)}
    </nav>
    <div key={section} class="toe-scroll">
      <fieldset class="toe-panel" disabled={!!task}>
        {section === 'actions' ? <ActionSettings actions={actions} onChange={onActionsChange} /> : <h1>{sections[section].title}</h1>}
        {section === 'general' && <GeneralPage draft={draft} edit={edit} recognition={recognition} />}
        {section === 'access' && <AccessPanel />}
        {section === 'about' && <AboutPage />}
        {section === 'models' && <section class="toe-service">
          <div class="toe-segment" role="group" aria-label="服务类型">
            <button type="button" aria-pressed={local} onClick={() => submit('local')}><Monitor size={15} />本地模型</button>
            <button type="button" aria-pressed={!local} onClick={() => submit('cloud')}><Cloud size={16} />云端 API</button>
          </div>
          <p class="toe-help">{local ? '请先启动本机模型服务。连接失败不会自动切换至云端。'
            : '发送前会展示内容。' + (isMac ? 'API Key 保存在本机钥匙串中。' : keyPolicy)}
            <button class="toe-link" type="button" onClick={openModels}>管理全部渠道</button></p>
          <label class="toe-field">服务预设
            <select value={presets.find(item => item.url === draft.baseURL)?.url ?? ''} onChange={e => {
              const url = e.currentTarget.value
              changeURL(url, url === services.cloud[0].url ? 'gpt-4o-mini' : '',
                presets.find(item => item.url === url)?.format ?? 'openai_chat')
            }}>
              {presets.map(item => <option value={item.url} key={item.name}>{item.name}</option>)}
              <option value="">自定义</option>
            </select>
          </label>
          <label class="toe-field">API 地址
            <input spellcheck={false} autocomplete="off" value={draft.baseURL} onInput={e => changeURL(e.currentTarget.value)}
              placeholder={local ? services.local[0].url : 'https://api.example.com/v1'} />
            <small>{local ? '地址末尾无需填写 /chat/completions。' : '更改地址或协议会新建渠道，原有渠道会保留。'}</small>
          </label>
          {!local && <label class="toe-field">接口协议
            <select value={draft.apiFormat ?? 'openai_chat'}
              onChange={e => changeURL(draft.baseURL, draft.model, e.currentTarget.value as APIFormat)}>
              {Object.entries(formats).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </select>
          </label>}
          <div class="toe-field">
            <div class="toe-model-line">
              <label for="toe-model">模型名称</label>
              <button type="button" class="toe-link"
                onClick={() => models.length ? setModels([]) : submit('models')}>
                {task === 'models' && <Spinner />}{models.length ? '手动填写' : local ? '读取本地模型' : '读取云端模型'}
              </button>
            </div>
            {models.length ? <select {...modelField} onChange={changeModel}>
              <option value="">{local ? '自动选择第一个可用模型' : '请选择模型'}</option>
              {draft.model && !models.includes(draft.model) && <option value={draft.model}>{draft.model}</option>}
              {models.map(model => <option key={model} value={model}>{model}</option>)}
            </select> : <input {...modelField} onInput={changeModel} spellcheck={false} autocomplete="off"
              placeholder={local ? '留空时使用第一个可用模型' : '填写服务商提供的模型 ID'} />}
          </div>
          <div class="toe-field">
            <label for="toe-api-key">API Key{local && '（可选）'}</label>
            <div class="toe-key">
              <KeyRound size={15} />
              <input id="toe-api-key" type="password" autocomplete="new-password" spellcheck={false}
                value={draft.apiKey ?? ''} onInput={e => edit({ apiKey: e.currentTarget.value || undefined })}
                placeholder={hasKey ? '已设置，输入新密钥可替换' : '输入密钥'} />
            </div>
            {local && sameEndpoint && lastSaved.hasKey &&
              <button type="button" class="toe-link" onClick={() => edit({ apiKey: hasKey ? '' : undefined })}>
                {hasKey ? '移除已保存的密钥' : '保存后移除密钥，点击撤销'}
              </button>}
          </div>
        </section>}
      </fieldset>
    </div>
    {(editable || changed || task) && <footer class="toe-actions">
      <div class={feedback?.error ? 'toe-danger' : ''} role="status">
        {shareWaiting && deferShare && !feedback?.error ? waiting : status}
      </div>
      {section === 'models' && <button type="button" class="toe-outlined" disabled={!!task} onClick={() => submit('test')}>
        {task === 'test' ? <Spinner /> : <Unplug size={15} />}测试连接
      </button>}
      <button type="submit" disabled={!!task} class="toe-primary">{task === 'save' && <Spinner />}保存设置</button>
    </footer>}
  </form>
}
