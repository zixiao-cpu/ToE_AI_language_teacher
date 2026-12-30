import { useEffect, useRef, useState } from 'preact/hooks'
import type { MicroAction } from '../actions/types'
import { getSettings, modelHub, type Settings, type ShowEvent } from '../bridge'
import { Dialog } from '../ui/Dialog'
import { useTask } from '../ui/hooks'
import { watchIncoming, type Incoming } from './device'
import { validateImage } from './files'

type Props = {
  settings: Settings; actions: MicroAction[]; save: (next: Settings) => void
  onWaiting: (waiting: boolean) => void
  show: (event: ShowEvent, beforeOpen?: () => Promise<void>) => void | boolean | Promise<boolean>
}
export function NativeInput({ settings, actions, save, show, onWaiting }: Props) {
  const pending = useRef<Incoming[]>([])
  const [item, setItem] = useState<Incoming>()
  const [issue, setIssue] = useState('')
  const task = useTask()
  useEffect(() => {
    // A system share can arrive while the user is editing a note title or a
    // full text range, or before they have saved their model settings.
    const resume = () => {
      const editing = !!document.querySelector('form[data-defer-share]')
      onWaiting(editing)
      if (editing || document.querySelector('dialog[open]')) return
      observer.disconnect()
      setItem(pending.current[0])
    }
    const observer = new MutationObserver(resume)
    const stop = watchIncoming(event => {
      if (event.type === 'text' && !event.text.trim()) return
      if (event.type === 'image') {
        try { validateImage(event.image) } catch { setIssue('无法读取图片，请选择不超过 12 MB 的 PNG、JPEG 或 WebP。'); return }
      }
      const list = pending.current
      if (list.length >= 5 || (event.type === 'image' && list.filter(e => e.type === 'image').length >= 2)) {
        setIssue('等待处理的内容过多，请重新分享未接收的内容。')
        return
      }
      list.push(event)
      if (list.length !== 1) return
      observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'data-defer-share'] })
      resume()
    }, setIssue)
    return () => {
      stop?.()
      observer.disconnect()
    }
  }, [])

  if (issue && !item) return <Dialog title="无法接收分享" close={() => setIssue('')}><p role="alert">{issue}</p></Dialog>
  if (!item) return null
  const picture = item.type === 'image'
  const local = picture && settings.provider !== 'local'
  const actionID = picture ? 'ocr' : 'translate'
  const enabled = actions.some(a => a.id === actionID && a.enabled && a.triggers.includes('workbench'))
  const dismiss = () => {
    if (pending.current[0] !== item) return
    pending.current.shift()
    setItem(pending.current[0])
    task.setError('')
  }
  const activateLocal = async () => {
    const target = await getSettings('local')
    const next = await modelHub.select({ id: target.channelID!, model: target.model })
    save(next.settings)
  }
  const open = () => task.run(async () => {
    // A share opens the editable workbench. Only the user's Run gesture sends.
    await show({
      page: 'translate', actionID, text: item.type === 'text' ? item.text : '',
      image: item.type === 'image' ? item.image : undefined,
    }, local ? activateLocal : undefined)
  }, dismiss)

  return <Dialog title={picture ? '接收图片' : '接收文字'} busy={task.busy} close={dismiss} confirm={open}
    disabled={!enabled} submit={local ? '切到本机并打开' : '在工作台打开'}>
    {item.type === 'image' ? <img class="snug-incoming" src={item.image} alt="分享的图片" />
      : <blockquote class="qa-preview" dir="auto">{item.text.slice(0, 400)}{item.text.length > 400 && '…'}</blockquote>}
    <p>{local ? '原图仅限本机视觉模型。打开时会切换当前渠道。' : '在工作台核对内容后，点击执行才会请求模型。'}</p>
    {!enabled && <p role="alert">请先在设置里启用“{picture ? '公式与表格' : '翻译'}”动作。</p>}
    {task.error && <p role="alert">{task.error}</p>}
  </Dialog>
}
