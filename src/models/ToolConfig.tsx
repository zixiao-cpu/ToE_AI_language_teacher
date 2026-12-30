import { productName } from '../../package.json'
import { useEffect, useState } from 'preact/hooks'
import { ArrowUpRight, CircleHelp, CodeXml, RefreshCw, Terminal } from 'lucide-preact'
import { isNative, modelHub, type ModelState } from '../bridge'
import { CopyButton, IconButton, Spinner } from '../ui/common'
import { Dialog } from '../ui/Dialog'
import { useFeedback, useTask } from '../ui/hooks'
import { formats, modelIDs, tools, type CodingTool } from './catalog'

const guides = {
  ccswitch: 'https://github.com/farion1231/cc-switch/releases/latest',
  claude: 'https://code.claude.com/docs/zh-CN/quickstart',
  codex: 'https://developers.openai.com/codex/cli/',
  gemini: 'https://github.com/google-gemini/gemini-cli',
  opencode: 'https://opencode.ai/docs/',
}
const clients = Object.keys(tools) as CodingTool[]

export default function ToolConfig({ state, add }: { state: ModelState; add: () => void }) {
  const { settings, directory } = state
  const channels = directory.channels.filter(c => c.hasKey && (c.models.length || c.manual.length))
  const [id, setID] = useState(settings.channelID)
  const channel = channels.find(c => c.id === id) ?? channels[0]
  const ids = channel ? modelIDs(channel).filter(Boolean) : []
  const [selected, setSelected] = useState(settings.model)
  const model = ids.includes(selected) ? selected : ids[0]
  const [availability, setAvailability] = useState<Record<CodingTool | 'ccswitch', boolean>>()
  const [target, setTarget] = useState<CodingTool>()
  const [guide, setGuide] = useState<CodingTool | 'ccswitch'>()
  const [notice, notify] = useFeedback(6000)
  const check = useTask()
  const send = useTask()
  const refresh = () => { if (isNative) void check.run(modelHub.availability, setAvailability) }
  useEffect(() => {
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [])
  const needsRouting = (tool: CodingTool) => channel && (
    tool === 'claude' && channel.apiFormat !== 'anthropic' || tool === 'codex' && channel.apiFormat !== 'openai_responses')
  const cc = availability?.ccswitch
  return <section class="model-tools">
    <div class="model-heading"><h1>工具配置</h1>
      <button class="toe-outlined" onClick={refresh} disabled={check.busy || !isNative}>
        {check.busy ? <Spinner /> : <RefreshCw size={14} />}重新检测
      </button>
    </div>
    <div class="model-tool-host">
      <span class="model-glyph"><CodeXml size={20} /></span>
      <div><strong>CC Switch</strong>
        <p>{!isNative ? '在桌面应用中检测工具。' : cc ? '已安装，可导入所选渠道和模型。' : check.busy ? '正在检测…' : '未检测到，请先安装并运行一次。'}</p></div>
      <button class="toe-link" onClick={() => setGuide('ccswitch')}>安装指南</button>
    </div>
    {check.error && <p class="toe-danger" role="alert">{check.error}</p>}
    {channel ? <div class="model-form-row">
      <label class="toe-field">服务渠道
        <select value={channel.id} onChange={e => { setID(e.currentTarget.value); setSelected('') }}>
          {channels.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      <label class="toe-field">默认模型
        <select value={model} onChange={e => setSelected(e.currentTarget.value)}>
          {ids.map(m => <option key={m} value={m}>{m}</option>)}
        </select>
      </label>
    </div> : <div class="model-tool-empty">
      <p>先添加带有 API Key 和模型 ID 的渠道，再为工具配置模型。</p>
      <button class="toe-link" onClick={add}>添加渠道</button>
    </div>}
    {channel && <p class="model-endpoint">{formats[channel.apiFormat]} · {channel.baseURL}</p>}
    <h2>编程工具</h2>
    {clients.map(tool => {
      const unsupported = channel && tool === 'gemini' && channel.apiFormat !== 'gemini_native'
      return <div class="model-tool-row" key={tool}>
        <Terminal size={17} />
        <div><strong>{tools[tool]}</strong>
          <p>{unsupported ? '需要 Gemini 原生协议' : needsRouting(tool) ? '需要开启 CC Switch 本地路由' : '通过 CC Switch 导入'}</p></div>
        <span>{availability ? availability[tool] ? '已检测到' : '未检测到' : '—'}</span>
        <IconButton label={tools[tool] + ' 安装指南'} icon={CircleHelp} size={15} onClick={() => setGuide(tool)} />
        <button class="toe-outlined" disabled={!cc || !model || unsupported}
          aria-label={'配置 ' + tools[tool]} onClick={() => { send.setError(''); setTarget(tool) }}>一键配置<ArrowUpRight size={13} /></button>
      </div>
    })}
    <p class="model-explain" role="status">{notice || `仅检测常用安装路径。导入后在 CC Switch 确认是否切换，${productName} 不直接修改工具配置。`}</p>
    {guide && <Dialog title={(guide === 'ccswitch' ? 'CC Switch' : tools[guide]) + ' 安装指南'} close={() => setGuide(undefined)}>
      <p>{guide === 'ccswitch' ? '从官方发布页下载适合这台 Mac 的版本，移入“应用程序”并打开一次。'
        : '按照官方指南安装命令行工具，完成后回到这里点“重新检测”。自定义路径下的工具可以直接在 CC Switch 中导入。'}</p>
      <p class="model-endpoint">{guides[guide]}</p>
      <CopyButton text={guides[guide]} label="复制官方地址" />
    </Dialog>}
    {target && channel && <Dialog title={'配置 ' + tools[target]} close={() => setTarget(undefined)} busy={send.busy}
      submit={send.busy ? <Spinner /> : '交给 CC Switch'} confirm={() => void send.run(
        () => modelHub.send({ id: channel.id, model }, target),
        () => { setTarget(undefined); notify('已打开 CC Switch，请在导入窗口中确认。') })}>
      <p>将通过系统导入链接，把以下配置和保存在钥匙串中的 API Key 交给本机 CC Switch。</p>
      <p><strong>{channel.name}</strong><br />{channel.baseURL}<br />{model}</p>
      {needsRouting(target) && <p>此协议需要在 CC Switch 开启本地路由。</p>}
      {send.error && <p role="alert">{send.error}</p>}
    </Dialog>}
  </section>
}
