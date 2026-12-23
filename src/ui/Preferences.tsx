import { useState } from 'react'
import {
  Check, Cloud, KeyRound, Monitor, MousePointer2, RefreshCw, ScanLine, Unplug,
} from 'lucide-react'
import {
  getSettings, isNative, listModels, requestPermission, saveSettings, shortcuts, testConnection,
  type Draft, type Permissions, type Settings,
} from '../bridge'
import { messageFor, services, Spinner } from './common'

type Props = {
  settings: Settings
  permissions?: Permissions
  refreshPermissions: () => Promise<void>
  onSaved: (settings: Settings) => void
}
type Task = 'switch' | 'save' | 'test' | 'models'
type Notice = { text: string; error?: boolean }

const access = [
  { kind: 'accessibility', name: '辅助功能', text: '读取选中的文字', icon: MousePointer2 },
  { kind: 'screenCapture', name: '屏幕录制', text: '截取框选区域并在本机识别', icon: ScanLine },
] as const

function AccessPanel({ permissions, refreshPermissions }: Pick<Props, 'permissions' | 'refreshPermissions'>) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function check(kind?: keyof Permissions) {
    setBusy(true)
    setError('')
    try {
      if (kind) await requestPermission(kind)
      await refreshPermissions()
    } catch (failure) {
      setError(messageFor(failure))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="toe-panel toe-access">
      <h2>
        系统权限
        <button
          type="button" className="toe-icon" aria-label="重新检查权限" title="重新检查权限"
          disabled={busy || !isNative} onClick={() => check()}
        >
          <RefreshCw size={15} className={busy ? 'toe-spinner' : undefined} />
        </button>
      </h2>
      {access.map(({ kind, name, text, icon: Icon }) => (
        <div className="toe-permission" key={kind}>
          <Icon size={18} />
          <div><strong>{name}</strong><p>{text}</p></div>
          {!isNative ? <span>桌面版可用</span> : permissions?.[kind] ? (
            <span className="toe-granted"><Check size={14} />已授权</span>
          ) : (
            <button type="button" disabled={busy} className="toe-link" onClick={() => check(kind)}>去授权</button>
          )}
        </div>
      ))}
      {error && <p role="alert" className="toe-danger">{error}</p>}
    </section>
  )
}

function validate(draft: Draft) {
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
    if (!draft.model) return '请填写云端模型名称。'
    if (isNative && !draft.hasKey && !draft.apiKey) return '请填写云端 API Key。'
  }
}

export default function Preferences({ settings, permissions, refreshPermissions, onSaved }: Props) {
  const [models, setModels] = useState<string[]>([])
  const [lastSaved, setLastSaved] = useState(settings)
  const [draft, setDraft] = useState<Draft>(settings)
  const [notice, setNotice] = useState<Notice>()
  const [task, setTask] = useState<Task | null>(null)
  const local = draft.provider === 'local'
  const sameEndpoint = lastSaved.baseURL === draft.baseURL.trim() && lastSaved.provider === draft.provider
  const hasKey = sameEndpoint && lastSaved.hasKey && draft.apiKey !== ''
  const presets = services[draft.provider]

  function edit(values: Partial<Draft>) {
    setNotice(undefined)
    setDraft(current => ({ ...current, ...values }))
  }

  function changeURL(baseURL: string, model = draft.model) {
    // A new destination must never inherit a typed or previously stored credential.
    setModels([])
    edit({ baseURL, model, apiKey: undefined })
  }

  async function changeProvider(provider: Settings['provider']) {
    if (provider === draft.provider) return
    setModels([])
    setTask('switch')
    setNotice(undefined)
    try {
      const profile = await getSettings(provider)
      setLastSaved(profile)
      setDraft({
        ...profile, target: draft.target,
        selectionMode: provider === 'cloud' && draft.selectionMode === 'auto' ? 'button' : draft.selectionMode,
      })
    } catch (error) {
      setNotice({ text: messageFor(error), error: true })
    } finally {
      setTask(null)
    }
  }

  async function submit(action: 'test' | 'save' | 'models') {
    if (task) return
    const input: Draft = {
      ...draft, hasKey, baseURL: draft.baseURL.trim(), model: draft.model.trim(),
    }
    // WKScriptMessage accepts serializable values only. Omission means reuse,
    // while an empty string explicitly clears the credential.
    if (draft.apiKey === undefined && sameEndpoint) delete input.apiKey
    else input.apiKey = draft.apiKey?.trim() ?? ''
    const invalid = validate(input)
    if (invalid) {
      setNotice({ text: invalid, error: true })
      return
    }
    setTask(action)
    setNotice(undefined)
    try {
      if (action === 'models') {
        const available = await listModels(input)
        setModels(available)
        setNotice({ text: `找到 ${available.length} 个本机模型，请选择后保存。` })
      } else if (action === 'test') {
        setNotice({ text: await testConnection(input) })
      } else {
        const saved = await saveSettings(input)
        setLastSaved(saved)
        setDraft(saved)
        onSaved(saved)
        setNotice({ text: isNative ? '设置已保存' : '仅在本次网页预览中生效，不保存密钥。' })
      }
    } catch (error) {
      setNotice({ text: messageFor(error), error: true })
    } finally {
      setTask(null)
    }
  }

  return (
    <form className="toe-preferences" onSubmit={event => { event.preventDefault(); void submit('save') }}>
      <div className="toe-scroll">
        <div className="toe-settings-grid">
          <fieldset className="toe-panel toe-service" disabled={!!task}>
            <h2>翻译服务</h2>
            <div className="toe-segment" role="group" aria-label="服务类型">
              <button type="button" aria-pressed={local} onClick={() => changeProvider('local')}>
                <Monitor size={15} />本地模型
              </button>
              <button type="button" aria-pressed={!local} onClick={() => changeProvider('cloud')}>
                <Cloud size={16} />云端 API
              </button>
            </div>
            <p className="toe-help">{local
              ? '请先启动本机模型服务。连接失败不会自动切换至云端。'
              : '翻译时，原文会发送至该服务。截图只发送在本机识别出的文字。'
            }</p>
            <label className="toe-field">
              服务预设
              <select
                value={presets.find(item => item.url === draft.baseURL)?.url ?? ''}
                onChange={event => {
                  const url = event.currentTarget.value
                  changeURL(url, url === services.cloud[0].url ? 'gpt-4o-mini' : '')
                }}
              >
                {presets.map(item => <option value={item.url} key={item.name}>{item.name}</option>)}
                <option value="">自定义</option>
              </select>
            </label>
            <label className="toe-field">
              API 地址
              <input
                spellCheck={false} autoComplete="off" value={draft.baseURL}
                placeholder={local ? 'http://127.0.0.1:1234/v1' : 'https://api.example.com/v1'}
                onChange={event => changeURL(event.target.value)}
              />
              <small>使用 OpenAI 兼容接口，地址末尾无需填写 /chat/completions。</small>
            </label>
            <div className="toe-field">
              <div className="toe-model-line">
                <label htmlFor="toe-model">模型名称</label>
                {local && isNative && (
                  <button type="button" className="toe-link" onClick={() => {
                    if (models.length) setModels([])
                    else void submit('models')
                  }}>
                    {task === 'models' && <Spinner />}
                    {models.length ? '手动填写' : '读取本地模型'}
                  </button>
                )}
              </div>
              {models.length ? (
                <select id="toe-model" value={draft.model} onChange={event => edit({ model: event.target.value })}>
                  <option value="">自动选择第一个可用模型</option>
                  {draft.model && !models.includes(draft.model) && <option value={draft.model}>{draft.model}</option>}
                  {models.map(model => <option value={model} key={model}>{model}</option>)}
                </select>
              ) : (
                <input
                  id="toe-model" spellCheck={false} autoComplete="off" value={draft.model}
                  placeholder={local ? '留空时使用第一个可用模型' : '填写服务商提供的模型 ID'}
                  onChange={event => edit({ model: event.target.value })}
                />
              )}
            </div>
            <div className="toe-field">
              <label htmlFor="toe-api-key">API Key{local ? '（可选）' : ''}</label>
              <div className="toe-key">
                <KeyRound size={15} />
                <input
                  id="toe-api-key" type="password" autoComplete="new-password" spellCheck={false}
                  value={draft.apiKey ?? ''}
                  placeholder={hasKey ? '已保存，输入新密钥可替换' : '输入密钥'}
                  onChange={event => edit({ apiKey: event.target.value || undefined })}
                />
              </div>
              {local && sameEndpoint && lastSaved.hasKey && (
                <button
                  type="button" className="toe-link" onClick={() => edit({ apiKey: hasKey ? '' : undefined })}
                >
                  {hasKey ? '移除已保存的密钥' : '保存后移除密钥，点击撤销'}
                </button>
              )}
              {!isNative && <small>当前为网页预览，请勿输入真实密钥。</small>}
            </div>
          </fieldset>

          <div className="toe-settings-side">
            <fieldset className="toe-panel" disabled={!!task}>
              <h2>划词与截图</h2>
              <label className="toe-field">
                划词方式
                <select
                  value={draft.selectionMode}
                  onChange={event => edit({ selectionMode: event.target.value as Settings['selectionMode'] })}
                >
                  <option value="button">显示悬浮按钮</option>
                  <option value="auto" disabled={!local}>自动翻译{!local && '（仅本地）'}</option>
                  <option value="shortcut">仅使用快捷键</option>
                </select>
              </label>
              <label className="toe-field">
                默认译文语言
                <select
                  value={draft.target} onChange={event => edit({ target: event.target.value as Settings['target'] })}
                >
                  <option value="zh">简体中文</option>
                  <option value="en">英语</option>
                </select>
              </label>
              <div className="toe-shortcuts">
                <span>划词翻译<kbd>{shortcuts.selection}</kbd></span>
                <span>截图翻译<kbd>{shortcuts.capture}</kbd></span>
              </div>
            </fieldset>
            <AccessPanel permissions={permissions} refreshPermissions={refreshPermissions} />
          </div>
        </div>
      </div>

      <footer className="toe-actions">
        <div className={notice?.error ? 'toe-danger' : ''} role="status">
          {notice?.text || '更改将在保存后生效。'}
        </div>
        <button type="button" disabled={!!task || !isNative} className="toe-outlined" onClick={() => submit('test')}>
          {task === 'test' ? <Spinner /> : <Unplug size={15} />}测试连接
        </button>
        <button type="submit" disabled={!!task} className="toe-primary">
          {task === 'save' && <Spinner />}保存设置
        </button>
      </footer>
    </form>
  )
}
