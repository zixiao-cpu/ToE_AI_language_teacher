import { useEffect, useState } from 'preact/hooks'
import { Check, ChevronDown, MousePointer2, RefreshCw, ScanLine } from 'lucide-preact'
import { device, keyPolicy } from '../portable/device'
import { getPermissions, isMac, requestPermission, type Permissions, type Recognition, type Settings } from '../bridge'
import { defaults, shortcutLabel } from '../shortcuts'
import ShortcutEditor from './ShortcutEditor'
import { useTask } from './hooks'
import { Choice, targets, TextSize } from './common'
import logoURL from './logo.png'
import { productName, version } from '../../package.json'
import license from '../../LICENSE?raw'

const access = [
  { kind: 'accessibility', name: '辅助功能', text: '读取你在其他应用中选中的文字', icon: MousePointer2 },
  { kind: 'screenCapture', name: '屏幕录制', text: '在本机识别截图中的文字', icon: ScanLine },
] as const

export function AccessPanel() {
  const [permissions, setPermissions] = useState<Permissions>()
  const { busy, error, run } = useTask()
  const check = () => void run(getPermissions, setPermissions)
  useEffect(() => {
    check()
    window.addEventListener('focus', check)
    return () => window.removeEventListener('focus', check)
  }, [])

  return <section class="toe-access">
    <h2>授权状态
      {isMac && <button type="button" class="toe-icon" aria-label="重新检查权限" title="重新检查权限" disabled={busy} onClick={check}>
        <RefreshCw size={15} class={busy ? 'toe-spinner' : undefined} />
      </button>}
    </h2>
    {access.map(({ kind, name, text, icon: Icon }) =>
      <div class="toe-setting-row toe-permission" key={kind}>
        <Icon size={18} /><div>{name}<p>{text}</p></div>
        {!isMac ? <span>桌面版可用</span> : permissions?.[kind]
          ? <span class="toe-granted"><Check size={14} />已授权</span>
          : <button type="button" disabled={busy} class="toe-link" aria-label={'去授权' + name}
            onClick={() => run(() => requestPermission(kind), setPermissions)}>去授权</button>}
      </div>)}
    {error && <p role="alert" class="toe-danger">{error}</p>}
  </section>
}

export function GeneralPage({ draft, edit, recognition }: {
  draft: Settings
  recognition: Recognition
  edit: (values: Partial<Settings>) => void
}) {
  const local = draft.provider === 'local'
  const selection = shortcutLabel(draft.shortcuts?.selection ?? defaults.selection)
  const description = {
    button: '选中文字后，在浮动工具条中选择动作',
    auto: '选中文字后，直接用本机模型翻译',
    shortcut: selection ? `选中文字后，按 ${selection} 选择动作` : '请设置“划词动作”快捷键，或从菜单栏处理选中文字',
  }
  return (
    <>
      <section aria-label="通用">
        {isMac && <label class="toe-setting-row">
          <div>仅在菜单栏运行<p>隐藏程序坞图标，启动时不打开工作台</p></div>
          <input type="checkbox" checked={!!draft.menuOnly} onChange={e => edit({ menuOnly: e.currentTarget.checked })} />
        </label>}
        <label class="toe-setting-row">默认译文语言
          <Choice id="toe-target" value={draft.target} options={targets} onChange={target => edit({ target })} />
        </label>
        <div class="toe-setting-row">
          <div>默认字号<p>同步调整原文和结果的大小</p></div>
          <TextSize showValue value={draft.fontPercent ?? 100} onChange={fontPercent => edit({ fontPercent })} />
        </div>
        {isMac && <div class="toe-setting-row">
          <div><label for="toe-selection">划词方式</label><p>{description[draft.selectionMode]}</p></div>
          <select id="toe-selection" value={draft.selectionMode}
            onChange={e => edit({ selectionMode: e.currentTarget.value as Settings['selectionMode'] })}>
            <option value="button">显示动作条</option>
            <option value="auto" disabled={!local}>自动翻译{!local && '（仅本地）'}</option>
            <option value="shortcut">仅使用快捷键</option>
          </select>
        </div>}
      </section>
      {isMac ? <ShortcutEditor value={draft.shortcuts} change={shortcuts => edit({ shortcuts })} recognition={recognition} /> :
        <section>
          <h2>在此设备上使用</h2>
          <div class="toe-setting-row"><div>快速输入<p>{device === 'windows'
            ? '按 Ctrl + Enter 执行动作。默认可用 Ctrl + Alt + D 读取选区，Ctrl + Alt + S 框选截图。托盘菜单可管理快捷键。'
            : device === 'android' ? `在其他应用中选中文字或图片，分享给 ${productName}。核对内容后再点执行。`
              : '工作台按 ' + (draft.shortcuts?.run === 'Meta+Enter' ? '⌘' : 'Ctrl') + ' + Enter 执行动作。支持粘贴图片和文字。'}</p></div></div>
          <div class="toe-setting-row"><div>本机数据<p>笔记、动作、长期和个性记忆保存在此设备。清除应用或站点数据前，请导出重要笔记。</p></div></div>
          <div class="toe-setting-row"><div>模型连接<p>{keyPolicy}{device === 'web' ? '直接连接的 API 需允许此页面跨域访问。' : ''}</p></div></div>
        </section>}
    </>
  )
}

export function AboutPage() {
  return (
    <>
      <div class="toe-profile">
        <img src={logoURL} alt="" width="64" height="64" />
        <div><strong>{productName}</strong><p>本机 AI 助手</p></div>
      </div>
      <section>
        <div class="toe-setting-row">版本<span>{version}</span></div>
        <details class="toe-license">
          <summary class="toe-setting-row">开源许可<span>MIT <ChevronDown size={15} /></span></summary>
          <pre lang="en">{license}</pre>
        </details>
      </section>
      <section>
        <h2>模型与隐私</h2>
        <div class="toe-setting-row">
          <div>本地模型<p>“公式与表格”可把原图交给本机看图模型。连接失败时不会自动切换到云端。</p></div>
        </div>
        <div class="toe-setting-row">
          <div>云端 API<p>{isMac ? '截图在本机识别，云端只接收你预览确认后的文字。' : '云端只接收你预览确认后的文字。' + keyPolicy}</p></div>
        </div>
      </section>
    </>
  )
}
