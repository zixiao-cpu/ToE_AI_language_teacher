import { useEffect, useState } from 'preact/hooks'
import { Bookmark, Check, FolderPlus } from 'lucide-preact'
import { closePanel, isMac, vault, type Clip } from '../bridge'
import { useList, useFeedback, useTask } from '../ui/hooks'
import { Dialog } from '../ui/Dialog'

function ClipForm({ clip, done, close }: { clip: Clip; done: (folder: string) => void; close: () => void }) {
  const { items: folders, error: loadError, refresh } = useList(vault.folders, 'vaultchange')
  const [selected, select] = useState('')
  const folder = folders.find(f => f.id === selected) ?? folders[0]
  const [title, setTitle] = useState(() => Array.from((clip.source || clip.result).trim().split('\n')[0]).slice(0, 36).join(''))
  const [tags, setTags] = useState('')
  const { busy, error, run } = useTask()
  function connect() {
    void run(vault.connect, next => {
      if (next) { select(next.id); refresh() }
    })
  }
  function save() {
    if (!folder || !title.trim()) return
    const labels = tags.split(/[,，]/).map(t => t.trim()).filter(Boolean)
    void run(() => vault.collect(folder.id, clip, title.trim(), labels), () => done(folder.name))
  }
  return <Dialog title="存到箱子" close={close} busy={busy} confirm={save} disabled={!folder || !title.trim()} submit="存入">
    <label>标题<input maxlength={60} value={title} disabled={busy} onInput={e => setTitle(e.currentTarget.value)} /></label>
    {!!folders.length && <label>存入箱子<select disabled={busy} value={folder?.id} onChange={e => select(e.currentTarget.value)}>
      {folders.map(f => <option value={f.id} key={f.id}>{f.name}</option>)}
    </select></label>}
    <button class="toe-link" disabled={busy} onClick={connect}><FolderPlus size={15} />{isMac ? '选择或新建文件夹' : '新建箱子'}</button>
    <label>标签<input value={tags} disabled={busy} placeholder="用逗号分隔，可留空" onInput={e => setTags(e.currentTarget.value)} /></label>
    {(error || loadError) && <p role="alert">{error || loadError}</p>}
  </Dialog>
}

export function SavePanel({ source, trigger }: { source: string; trigger?: string }) {
  const clip = { source, result: '', action: trigger === 'capture' ? '截图 OCR' : '划词摘录' }
  return <ClipForm clip={clip} done={closePanel} close={closePanel} />
}

export function SaveButton({ clip, compact }: { clip: Clip; compact?: boolean }) {
  const [open, setOpen] = useState(false)
  const [saved, setSaved] = useFeedback(2600)
  useEffect(() => { setSaved('') }, [clip.source, clip.result])
  return <>
    <button class="toe-text-button save-clip" aria-label="存到箱子" title={saved ? '已存到' + saved : '存到箱子'} onClick={() => setOpen(true)}>
      {saved ? <Check size={15} /> : <Bookmark size={15} />}{!compact && (saved ? '已存入' : '存到箱子')}
    </button>
    {open && <ClipForm clip={clip} close={() => setOpen(false)} done={name => { setSaved(name); setOpen(false) }} />}
  </>
}
