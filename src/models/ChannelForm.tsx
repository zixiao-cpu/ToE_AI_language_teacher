import { productName } from '../../package.json'
import type { JSX } from 'preact'
import { useRef, useState } from 'preact/hooks'
import { ChevronRight, Eye, EyeOff, KeyRound, ShieldCheck } from 'lucide-preact'
import { keyPolicy } from '../portable/device'
import { isMac, modelHub, type ModelState } from '../bridge'
import { Dialog } from '../ui/Dialog'
import { IconButton, Spinner } from '../ui/common'
import { messageFor, useTask } from '../ui/hooks'
import { formats, parsePaste, resolveAddress, services, type APIFormat, type Channel } from './catalog'

type Props = {
  channel?: Channel; platform?: boolean; platformURL?: string
  close: () => void; done: (state: ModelState) => void
}

export default function ChannelForm({ channel, platform = false, platformURL, close, done }: Props) {
  const [mode, setMode] = useState<'auto' | 'local' | 'cloud'>(channel?.provider ?? 'auto')
  const [address, setAddress] = useState(channel?.baseURL ?? (platform ? platformURL ?? '' : ''))
  const [secret, setSecret] = useState('')
  const enteringFirstAddress = useRef(false)
  const [clear, setClear] = useState(false)
  const [show, setShow] = useState(false)
  const [name, setName] = useState(channel?.name ?? (platform ? productName : ''))
  const [format, setFormat] = useState<APIFormat | ''>(channel?.apiFormat ?? '')
  const [models, setModels] = useState(channel?.manual.join('\n') ?? '')
  const [manual, setManual] = useState(!!channel?.manual.length && !channel.models.length)
  const [advanced, setAdvanced] = useState(!!channel)
  const [notice, setNotice] = useState('')
  const task = useTask()
  const picked = platform ? 'openai_chat' : format || undefined
  let resolved: ReturnType<typeof resolveAddress> | undefined
  try { resolved = resolveAddress(address, picked) } catch { /* Validate on submit. */ }
  const local = resolved?.provider === 'local' || mode === 'local'
  const fixed = platform && !!platformURL
  const same = channel && address.trim() === channel.baseURL && channel.apiFormat === resolved?.apiFormat
  const savedKey = same && channel.hasKey && !clear
  const checkList = !manual && (!same || !!secret || clear || !channel?.models.length)
  const title = channel ? '编辑渠道' : platform ? '接入 ' + productName : '添加渠道'
  const presets = services[mode === 'local' ? 'local' : 'cloud']

  function editKey(value: string, destination = address) {
    enteringFirstAddress.current = !!value && !destination.trim()
    setSecret(value)
    setClear(false)
    task.setError('')
  }

  function editAddress(next: string) {
    if (address.trim() && next !== address && (!enteringFirstAddress.current || !next.trim())) {
      enteringFirstAddress.current = false
      setSecret('')
      setShow(false)
    }
    if (next !== address && !channel) { setFormat(''); setModels('') }
    setAddress(next)
    setClear(false)
    setNotice('')
    task.setError('')
  }

  function paste(e: JSX.TargetedClipboardEvent<HTMLInputElement>) {
    const raw = e.clipboardData?.getData('text/plain') ?? ''
    if (!raw) return
    try {
      const data = parsePaste(raw)
      if (!data.address && !data.key && !data.model) {
        if (raw.trim().includes('\n')) throw new Error('未识别出配置信息，请分别粘贴地址和 API Key。')
        return
      }
      // Preserve normal editing of a plain URL after validating its shape.
      if (data.address === raw.trim() && !data.key && !data.model && e.currentTarget.id === 'channel-url') {
        resolveAddress(raw, picked)
        return
      }
      e.preventDefault()
      if (data.address) {
        const target = resolveAddress(data.address, platform ? 'openai_chat' : data.format)
        if (fixed && target.baseURL !== platformURL) throw new Error(`粘贴的地址与 ${productName} 服务不一致。`)
        if (channel && channel.provider !== target.provider) throw new Error('渠道类型不同，请新建渠道。')
        if (!fixed) editAddress(data.address)
        if (!channel && !platform) setMode('auto')
      }
      if (data.key) { editKey(data.key, data.address); setShow(false) }
      if (data.model) { setModels(data.model); setAdvanced(true) }
      if (data.format && !platform) setFormat(data.format)
      task.setError('')
      if (data.address || data.model) setNotice('已识别配置，请核对平台地址和模型。')
    } catch (error) {
      e.preventDefault()
      task.setError(messageFor(error))
    }
  }

  function submit() {
    void task.run(async signal => {
      const target = resolveAddress(address, picked)
      if ((mode === 'local' || mode === 'cloud') && target.provider !== mode) throw new Error('地址与渠道类型不一致，请检查地址或切换渠道类型。')
      if (platform && target.provider !== 'cloud') throw new Error(`${productName} 需要使用运营方提供的 HTTPS 地址。`)
      if (!local && !secret.trim() && !savedKey) throw new Error('请填写这个平台的 API Key。')
      const ids = models.split(/[\n,，]/).map(id => id.trim()).filter(Boolean)
      if (manual && !ids.length) {
        setAdvanced(true)
        throw new Error('请至少填写一个模型 ID。')
      }
      return modelHub.connect({
        ...target, id: channel?.id, name: name.trim() || target.name,
        manual: ids, apiKey: secret.trim() || (clear || (channel && !same) ? '' : undefined),
        discover: checkList, manualOnly: manual, platform,
      }, signal)
    }, done)
  }

  return <Dialog title={title} close={close} confirm={submit} disabled={!address.trim()}
    busy={task.busy} wide submit={task.busy ? <><Spinner />正在接入</> : channel ? '保存渠道' : manual ? '保存并使用' : '一键接入'}
    extra={task.busy && <button class="toe-link" onClick={task.stop}>停止</button>}>
    <fieldset class="model-form" disabled={task.busy}>
      {!platform && !channel && <div class="toe-segment" role="group" aria-label="接入方式">
        {(['auto', 'cloud', 'local'] as const).map((tab, i) => <button key={tab} type="button" aria-pressed={mode === tab}
          onClick={() => {
            if (mode === tab) return
            setMode(tab)
            editAddress(tab === 'auto' ? '' : services[tab][0].url)
            setName(''); setManual(false); editKey('')
          }}>{['自动识别', '常用平台', '本地模型'][i]}</button>)}
      </div>}
      {platform && <p>{fixed ? `使用 ${productName} 分配的 Key 读取可用模型。` : '请填写运营方提供的中转地址和专属 Key。请勿填写上游服务商的 Key。'}</p>}
      {!platform && !channel && mode !== 'auto' && <label>选择平台
        <select value={presets.find(item => item.url === address)?.url ?? ''} onChange={e => editAddress(e.currentTarget.value)}>
          {presets.map(p => <option key={p.url} value={p.url}>{p.name}</option>)}
          <option value="">自定义</option>
        </select>
      </label>}
      <label>平台地址
        <input id="channel-url" type="url" spellcheck={false} autocomplete="off" readonly={fixed}
          placeholder={local ? services.local[0].url : 'https://api.example.com/v1'} value={address}
          onPaste={paste} onInput={e => editAddress(e.currentTarget.value)}
          onKeyDown={e => {
            if (e.key !== 'Enter' || e.isComposing) return
            e.preventDefault()
            if (local || savedKey || secret.trim()) submit()
            else document.getElementById('channel-key')?.focus()
          }}
          onBlur={e => { if (e.currentTarget.value.trim()) enteringFirstAddress.current = false }} />
      </label>
      <label for="channel-key">API Key{local && '（可选）'}</label>
      <div class="model-secret">
        <KeyRound size={15} />
        <input id="channel-key" type={show ? 'text' : 'password'} autocomplete="new-password" spellcheck={false}
          value={secret} placeholder={savedKey ? (isMac ? '已存入钥匙串，留空保留原密钥' : '留空保留原密钥') : '粘贴 API Key'}
          onPaste={paste} onInput={e => editKey(e.currentTarget.value)}
          onKeyDown={e => {
            if (e.key !== 'Enter' || e.isComposing) return
            e.preventDefault()
            if (address.trim()) submit()
            else document.getElementById('channel-url')?.focus()
          }} />
        <IconButton icon={show ? EyeOff : Eye} label={show ? '隐藏密钥' : '显示密钥'} disabled={!secret} onClick={() => setShow(v => !v)} />
      </div>
      {local && same && (channel.hasKey || channel.needsKey) && !secret &&
        <button class="toe-link" onClick={() => setClear(!clear)}>{clear ? '保存后不再使用密钥，点击撤销'
          : channel.needsKey ? '改为无需密钥的本机连接' : '移除已保存的密钥'}</button>}
      {notice && <p class="model-note" role="status">{notice}</p>}
      {!notice && mode === 'auto' && !platform && !channel &&
        <p class="model-note">可直接粘贴含地址、Key 和模型的整段配置，或 CC Switch 供应商链接。</p>}
      <button class="model-advanced" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>
        <ChevronRight size={15} />高级设置
        {resolved && <span>{formats[resolved.apiFormat]}</span>}
      </button>
      {advanced && <div class="model-advanced-fields">
        {!platform && <div class="model-form-row">
          <label>渠道名称<input maxlength={48} value={name} placeholder={resolved?.name ?? '按地址自动命名'} onInput={e => setName(e.currentTarget.value)} /></label>
          {!local && <label>接口协议<select value={format} onChange={e => {
            setFormat(e.currentTarget.value as APIFormat | ''); task.setError('')
          }}>
            <option value="">自动识别</option>
            {Object.entries(formats).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select></label>}
        </div>}
        <label>模型 ID
          <textarea value={models} rows={2} onInput={e => setModels(e.currentTarget.value)}
            placeholder="每行一个或用逗号分隔，留空自动读取" spellcheck={false} />
        </label>
        <label class="model-check"><input type="checkbox" checked={manual} onChange={e => setManual(e.currentTarget.checked)} />
          只保留手填模型，跳过列表验证</label>
      </div>}
      {task.error && <div role="alert">{task.error}
        {!manual && <button class="toe-link" onClick={() => {
          setAdvanced(true); setManual(true); task.setError('')
        }}>手动指定模型</button>}
      </div>}
      <p class="model-privacy"><ShieldCheck size={15} /><span>
        {checkList ? '只向所填地址请求模型列表。' : manual ? '直接保存配置，不验证密钥和模型。' : '保留原有模型列表。'}
        {isMac ? 'Key 保存在本机钥匙串中。' : keyPolicy}
        {resolved && resolved.baseURL !== address.trim() && <small>实际地址为 {resolved.baseURL}</small>}
      </span></p>
    </fieldset>
  </Dialog>
}
