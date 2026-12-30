import { useLayoutEffect, useState } from 'preact/hooks'
import { Check, Download, FilePlus2, Upload } from 'lucide-preact'
import { isMac, vault, type VaultDoc } from '../bridge'
import { IconButton } from '../ui/common'
import { Dialog } from '../ui/Dialog'
import { useFeedback, useTask } from '../ui/hooks'
import { exportNote, importNote } from './files'

type Answer = (name: string | null) => void
export function FolderDialog() {
  const [answer, setAnswer] = useState<Answer>()
  const [name, setName] = useState('')
  useLayoutEffect(() => {
    const open = (e: Event) => { setName(''); setAnswer(() => (e as CustomEvent<Answer>).detail) }
    window.addEventListener('snugcreatefolder', open)
    return () => window.removeEventListener('snugcreatefolder', open)
  }, [])
  if (!answer) return null
  const done = (value: string | null) => { setAnswer(undefined); answer(value) }
  return <Dialog title="新建箱子" close={() => done(null)} confirm={() => done(name.trim())} disabled={!name.trim()} submit="新建">
    <label>箱子名称<input value={name} maxlength={48} placeholder="例如 读书笔记" onInput={e => setName(e.currentTarget.value)}
      onKeyDown={e => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 && name.trim()) done(name.trim()) }} /></label>
    <p>笔记只存放在此设备，清除应用或站点数据前请先导出。</p>
  </Dialog>
}

type Props = {
  folder: string; locked: boolean; refresh: () => void; doc?: VaultDoc; body?: string; open?: (doc: VaultDoc) => void
}
export function VaultTools(props: Props) {
  return isMac ? null : <PortableTools {...props} />
}
function PortableTools({ folder, locked, refresh, doc, body, open }: Props) {
  const [pending, setPending] = useState<{ name: string; body: string; importing?: boolean }>()
  const [status, feedback] = useFeedback()
  const { run, busy, error, setError } = useTask()
  const disabled = busy || locked
  const close = () => { setPending(undefined); setError('') }
  const save = () => {
    if (!pending || disabled || !pending.name.trim()) return
    void run(() => vault.create(folder, pending.name, pending.body), next => {
      close()
      refresh()
      open?.(next)
    })
  }
  if (doc) return <>
    <IconButton label={status || '导出 Markdown'} icon={status ? Check : Download} disabled={disabled}
      onClick={() => run(() => exportNote(doc.file, body ?? doc.body), saved => { if (saved) feedback('已导出') })} />
    {error && <Dialog title="导出未完成" close={close}><p role="alert">{error}</p></Dialog>}
  </>
  return <div class="vault-tools">
    <button class="toe-text-button" disabled={disabled} onClick={() => setPending({ name: '', body: '' })}><FilePlus2 size={15} />新建笔记</button>
    <button class="toe-text-button" disabled={disabled} onClick={() => run(importNote, file => {
      if (file) setPending({ name: file.name.replace(/\.(md|markdown)$/i, ''), body: file.body, importing: true })
    })}><Upload size={15} />导入</button>
    {pending ? <Dialog title={pending.importing ? '导入 Markdown' : '新建笔记'} close={close} busy={busy} confirm={save}
      disabled={disabled || !pending.name.trim()} submit={pending.importing ? '导入' : '新建'}>
      <label>文件名<input maxlength={100} value={pending.name} placeholder="输入笔记标题"
        onInput={e => setPending({ ...pending, name: e.currentTarget.value })}
        onKeyDown={e => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) save() }} /></label>
      <p>保存为 .md 文件，已有同名文件会保留。</p>
      {error && <p role="alert">{error}</p>}
    </Dialog> : error && <Dialog title="导入未完成" close={close}><p role="alert">{error}</p></Dialog>}
  </div>
}
