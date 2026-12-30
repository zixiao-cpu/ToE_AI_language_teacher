import { productName } from '../../package.json'
import { useState } from 'preact/hooks'
import {
  ArrowRight, Boxes, Check, ChevronRight, Cloud, Heart, History, Monitor, PencilLine, Plus,
  RefreshCw, SlidersHorizontal, Star, Trash2, Unplug, X,
} from 'lucide-preact'
import { device, keyPolicy } from '../portable/device'
import { isMac, isNative, modelHub, testConnection, type Allowance, type ModelState, type Settings } from '../bridge'
import { CopyButton, IconButton, Spinner } from '../ui/common'
import { Dialog } from '../ui/Dialog'
import { useFeedback, useTask } from '../ui/hooks'
import { choices, formats, matches, modelIDs, modelTitle, modelKey, type Channel, type ModelRef } from './catalog'
import ChannelForm from './ChannelForm'
import { ModelSearch, useDirectory } from './ModelPicker'
import ToolConfig from './ToolConfig'
import Usage from './Usage'
import logo from '../ui/logo.png'
import './models.css'

const sections = {
  service: { label: '模型服务', icon: Boxes },
  tools: { label: '工具配置', icon: SlidersHorizontal },
  usage: { label: '使用记录', icon: History },
}
type Section = keyof typeof sections
type Form = { channel?: Channel; platform?: boolean }
type Props = { onSaved: (settings: Settings) => void; adding: boolean }

function ChannelIcon({ channel }: { channel: Channel }) {
  if (channel.platform) return <img width={20} height={20} src={logo} alt="" />
  return channel.provider === 'local' ? <Monitor size={16} /> : <Cloud size={16} />
}

function PlatformAllowance({ channel }: { channel: Channel }) {
  const [limit, setLimit] = useState<Allowance>()
  const { run, busy, error } = useTask()
  return <div class="model-quota" role="status">
    {limit && <span>剩余 <b>{limit.remaining}</b> / {limit.quota} 次，最多每分钟 {limit.rpm} 次</span>}
    <button class="toe-link" disabled={busy} onClick={() => void run(signal => modelHub.allowance(channel.id, signal), setLimit)}>
      {busy && <Spinner />}{limit ? '更新额度' : '查询剩余额度'}
    </button>
    {error && <span class="toe-danger">{error}</span>}
  </div>
}

export default function ModelHub({ onSaved, adding }: Props) {
  const { state, update, loading } = useDirectory()
  const [section, setSection] = useState<Section>('service')
  const [channelID, filter] = useState('')
  const [favorites, showFavorites] = useState(false)
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(80)
  const [form, setForm] = useState<Form | undefined>(adding ? {} : undefined)
  const [removing, remove] = useState<Channel>()
  const [testing, test] = useState<{ channel: Channel; model: string }>()
  const [notice, notify] = useFeedback(3500)
  const task = useTask()
  if (!state) return loading
  const { directory, settings, platformURL } = state
  const active = directory.channels.find(c => c.id === settings.channelID)
  const channel = directory.channels.find(c => c.id === channelID)
  const all = choices(channel ? [channel] : directory.channels)
  const pinnedModels = new Set(directory.favorites.map(modelKey))
  const isFavorite = (ref: ModelRef) => pinnedModels.has(modelKey(ref))
  const visible = all.filter(item => (!favorites || isFavorite(item)) && matches(item.channel, item.model, query))
  const current = (ref: ModelRef) => ref.id === settings.channelID && ref.model === settings.model
  visible.sort((a, b) => Number(current(b)) - Number(current(a)) || Number(isFavorite(b)) - Number(isFavorite(a)))

  function go(page: Section, id = '') {
    setSection(page)
    filter(id)
    setQuery('')
    showFavorites(false)
    setLimit(80)
    notify('')
    task.setError('')
  }

  function apply(next: ModelState) {
    update(next)
    onSaved(next.settings)
  }

  function refresh(target: Channel) {
    void task.run(signal => modelHub.refresh(target.id, signal), next => {
      update(next)
      const count = next.directory.channels.find(c => c.id === target.id)?.models.length
      notify('已从 ' + target.name + ' 读取 ' + count + ' 个模型')
    })
  }

  function activate(choice: ModelRef) {
    void task.run(() => modelHub.select(choice), next => {
      apply(next)
      notify('已切换到 ' + (choice.model || '自动选择本地模型'))
    })
  }

  function check(target: Channel, model: string) {
    void task.run(() => testConnection({
      ...settings, provider: target.provider, model, baseURL: target.baseURL, hasKey: target.hasKey,
      channelID: target.id, apiFormat: target.apiFormat, channelName: target.name,
      selectionMode: target.provider === 'cloud' && settings.selectionMode === 'auto' ? 'button' : settings.selectionMode,
    }), text => { test(undefined); notify(text) })
  }

  const disabled = task.busy
  return <section class="model-hub" aria-label="模型中心">
    <aside>
      <nav aria-label="模型功能">
        {(Object.keys(sections) as Section[]).filter(id => isMac || id !== 'tools').map(page => {
          const { label, icon: Icon } = sections[page]
          return <button key={page} data-tab={page} aria-current={!channel && section === page ? 'page' : undefined}
            onClick={() => go(page)}><Icon size={17} />{label}</button>
        })}
      </nav>
      <div class="model-side-heading"><h2>我的渠道</h2>
        <IconButton label="新建渠道" icon={Plus} size={15} onClick={() => setForm({})} /></div>
      <div class="model-side-list">
        {directory.channels.map(c => <button key={c.id} aria-current={channel === c ? 'page' : undefined}
          title={c.name + ' · ' + c.baseURL} onClick={() => go('service', c.id)}>
          <ChannelIcon channel={c} /><span>{c.name}</span>
          {active === c ? <i aria-label="当前渠道" /> : <small>{modelIDs(c).filter(Boolean).length || '自动'}</small>}
        </button>)}
      </div>
      {active && <button class="model-side-current" title={'管理 ' + active.name} onClick={() => go('service', active.id)}>
        <span>当前使用<strong>{settings.model || active.name}</strong></span><ChevronRight size={14} />
      </button>}
    </aside>
    <div key={section + channelID} class="model-scroll"><div>
      {section === 'tools' ? <ToolConfig state={state} add={() => setForm({})} />
        : section === 'usage' ? <Usage /> : <>
          <div class="model-heading">
            <h1>{channel?.name || '模型服务'}</h1>
            <button class="toe-primary" onClick={() => setForm({})}><Plus size={15} />添加渠道</button>
          </div>
          {!isNative && active && (active.needsKey || active.provider === 'cloud' && !active.hasKey) && !channel &&
            <p class="model-reconnect">当前渠道需要重新填写密钥。<button class="toe-link" onClick={() => setForm({ channel: active, platform: active.platform })}>编辑 {active.name}</button></p>}
          {channel ? <div class="model-detail">
            <div><ChannelIcon channel={channel} />
              <strong>{channel.provider === 'local' ? '本地' : '云端'}</strong>
              <span>{formats[channel.apiFormat]}</span>
              <span>{channel.needsKey ? '请重新填写密钥' : channel.hasKey ? (isNative ? '密钥已保存' : '密钥仅本页有效') : '无密钥'}</span>
            </div>
            <div class="model-endpoint"><span>{channel.baseURL}</span><CopyButton text={channel.baseURL} label="" title="复制平台地址" /></div>
            {channel.platform && <PlatformAllowance channel={channel} />}
            <div class="model-actions">
              <button class="toe-outlined" disabled={disabled} onClick={() => refresh(channel)}>
                <RefreshCw size={14} />刷新模型</button>
              <button class="toe-outlined" disabled={task.busy} onClick={() => setForm({ channel, platform: channel.platform })}>
                <PencilLine size={14} />编辑渠道</button>
              <button class="toe-text-button" disabled={disabled} onClick={() => { task.setError(''); remove(channel) }}>
                <Trash2 size={14} />移除</button>
            </div>
          </div> : !directory.channels.some(c => c.platform) && <div class="model-snug">
            <img src={logo} width={44} height={44} alt="" />
            <div><strong>{productName} 中转站</strong>
              <p>{platformURL ? '使用一个 Key 接入多个模型。' : '已有中转地址和专属 Key？在这里统一接入。'}</p>
            </div>
            <button class="toe-outlined" onClick={() => setForm({ platform: true })}>接入 {productName} <ArrowRight size={14} /></button>
          </div>}
          <div class="model-list-heading">
            <h2>可用模型</h2>
            <button class="toe-text-button" aria-pressed={favorites} onClick={() => { showFavorites(!favorites); setLimit(80) }}>
              <Star size={14} fill={favorites ? 'currentColor' : 'none'} />收藏
            </button>
            <ModelSearch value={query} set={value => { setQuery(value); setLimit(80) }} />
          </div>
          {!!visible.length && <div class="model-table">
            <div class="model-columns model-head"><span>模型名称</span><span>渠道</span><span>操作</span></div>
            {visible.slice(0, limit).map(item => {
              const { channel: c, model } = item
              const pinned = isFavorite(item)
              return <div class="model-columns model-row" key={modelKey(item)}>
                <div><IconButton label={(pinned ? '取消收藏 ' : '收藏 ') + modelTitle(model)} icon={Star}
                  size={15} aria-pressed={pinned} disabled={disabled} onClick={() => void task.run(() => modelHub.favorite(item), update)} />
                  <span title={modelTitle(model)}>{modelTitle(model)}</span>
                  {model && <CopyButton text={model} label="" title="复制模型 ID" />}
                </div>
                <button class="model-source" title={c.baseURL} onClick={() => go('service', c.id)}>
                  <ChannelIcon channel={c} /><span>{c.name}</span>
                </button>
                <div>
                  {!model && !c.models.length ?
                    <IconButton label="读取本地模型" icon={RefreshCw} size={14} disabled={disabled} onClick={() => refresh(c)} />
                    : <IconButton label={'测试连接 ' + modelTitle(model)} icon={Unplug} size={14} disabled={disabled}
                      onClick={() => { task.setError(''); test(item) }} />}
                  {current(item) ? <strong><Check size={14} />使用中</strong> :
                    <button class="toe-outlined" disabled={disabled} onClick={() => activate(item)}>使用</button>}
                </div>
              </div>
            })}
            {limit < visible.length && <button class="toe-link model-more" onClick={() => setLimit(limit + 80)}>
              继续显示，剩余 {visible.length - limit} 个模型
            </button>}
          </div>}
          {!visible.length ? <div class="model-empty">
            {favorites ? <Heart size={27} /> : <Boxes size={29} />}
            <strong>{query ? '没有匹配的模型' : '还没有收藏模型'}</strong>
            <button class="toe-link" onClick={() => { showFavorites(false); setQuery('') }}>查看全部模型</button>
          </div> : visible.length === 1 && !visible[0].model && <div class="model-local-tip">
            <span>{!isMac && device === 'android' ? '本地地址指向这台手机。请先在手机上运行模型服务。' : '启动本地服务后，可以读取已下载的模型。'}</span>
            <button class="toe-link" disabled={disabled} onClick={() => refresh(visible[0].channel)}>读取模型列表</button>
          </div>}
          {!isNative && <p class="model-explain">{keyPolicy}直接连接的服务需允许此页面跨域访问。</p>}
        </>}
    </div></div>
    {!testing && !removing && (task.error || task.busy || notice) &&
      <div class="model-toast" role={task.error ? 'alert' : 'status'}>
        {task.busy ? <><Spinner />正在处理…</> : task.error || notice}
        {!task.busy && <IconButton label="关闭提示" icon={X} size={14} onClick={() => { notify(''); task.setError('') }} />}
      </div>}
    {form && <ChannelForm {...form} platformURL={platformURL} close={() => setForm(undefined)} done={next => {
      apply(next)
      setForm(undefined)
      if (section !== 'tools') go('service', form.channel?.id ?? next.settings.channelID)
      notify(form.channel ? '渠道已更新' : '已接入并启用 ' + next.settings.channelName)
    }} />}
    {removing && <Dialog title="移除渠道？" destructive submit="移除" busy={task.busy}
      close={() => { remove(undefined); task.setError('') }}
      confirm={() => void task.run(() => modelHub.remove(removing.id), next => { apply(next); remove(undefined); go('service') })}>
      <p>将从本机移除“{removing.name}”及其模型、收藏和已保存的密钥。</p>
      {active === removing && <p>当前将切回本地模型。没有其他本地渠道时，恢复默认 LM Studio 地址。</p>}
      {task.error && <p role="alert">{task.error}</p>}
    </Dialog>}
    {testing && <Dialog title="测试模型连接" busy={task.busy} submit={task.busy ? <Spinner /> : '确认发送'}
      close={() => { test(undefined); task.setError('') }} confirm={() => check(testing.channel, testing.model)}>
      <p>将使用 {testing.channel.baseURL} 的 {modelTitle(testing.model)} 翻译以下短句。{testing.channel.provider === 'cloud' && '服务商可能计费。'}</p>
      <blockquote>Good morning.</blockquote>
      {task.error && <p role="alert">{task.error}</p>}
    </Dialog>}
  </section>
}
