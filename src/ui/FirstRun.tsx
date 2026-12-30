import { ArrowRight, Cable } from 'lucide-preact'
import { isMac, type Settings } from '../bridge'
import { device, keyPolicy } from '../portable/device'
import type { OpenModels } from './common'

export function FirstRun({ settings, openModels }: { settings: Settings; openModels: OpenModels }) {
  const needsKey = settings.needsKey || settings.provider === 'cloud' && !settings.hasKey
  const initial = settings.provider === 'local' && !settings.model && !settings.hasKey &&
    (!settings.channelID || settings.channelID === 'legacy-local')
  if (!needsKey && !initial) return <div class="toe-placeholder">译文将在这里显示</div>
  return <div class="snug-start">
    <span><Cable size={20} /></span>
    <h2>{needsKey ? '重新填写渠道密钥' : '连接你的模型'}</h2>
    <p>{needsKey ? '请在模型页编辑当前渠道。' + (isMac ? '' : keyPolicy) :
      !isMac && device === 'android' ? '可接入云端服务，或使用运行在这台手机上的模型。发送到云端前会请你确认。'
        : settings.baseURL === 'http://127.0.0.1:1234/v1' ? '已默认指向本机 LM Studio。也可以使用 Ollama，或接入自己的云端服务。'
          : '当前使用本机服务 ' + settings.baseURL + '。启动服务后即可尝试翻译。'}</p>
    <button class="toe-link" onClick={() => openModels()}>管理模型<ArrowRight size={15} /></button>
  </div>
}
