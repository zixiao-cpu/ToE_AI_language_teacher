import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { cacheNativeDraft, isMac, type VaultDoc } from '../bridge'
import { device } from './device'
import { noteLimit } from './files'
import { discardDraft, writeDraft } from './storage'

const desktop = isMac || device === 'windows'
const nativeLimit = isMac ? 4_000_000 : noteLimit
const nativeSuccess = isMac ? '尚未保存 · 草稿仅在本次运行中暂存' : ''

export function useNoteRecovery(doc: VaultDoc | undefined, body: string, busy: boolean, recovered: boolean, active: boolean) {
  const [status, setStatus] = useState(recovered ? (isMac ? '已恢复未保存的修改，退出前请保存' : '已恢复上次的草稿') : '')
  const previous = useRef(recovered ? doc : undefined)
  const initial = useRef(recovered ? body : undefined)
  const last = useRef<{ doc: VaultDoc; body: string; at: number; complete: boolean }>()
  const visible = desktop ? active : true
  useLayoutEffect(() => {
    if ((!desktop && device !== 'android') || busy) return
    let stale = false
    if (!doc || doc.body === body) {
      const old = previous.current
      previous.current = undefined
      initial.current = undefined
      last.current = undefined
      setStatus('')
      // Covers manually undoing all edits, including a recovered draft.
      if (!desktop && old && old.version === doc?.version) void discardDraft(old).catch(() => {
        if (!stale) setStatus('未能清除旧草稿，请检查可用空间。')
      })
      return () => { stale = true }
    }
    previous.current = doc
    if (initial.current === body) return
    initial.current = undefined
    const saved = last.current
    if (saved?.complete && saved.doc === doc && saved.body === body) {
      setStatus(nativeSuccess)
      return
    }
    // Post the first edit immediately. A long note must keep getting snapshots
    // while typing, so throttle from the previous send instead of debouncing.
    const large = desktop && saved?.doc === doc && doc.body.length + Math.min(body.length, saved.body.length) > 64 * 1024
    const wait = !desktop ? 320 : large && visible
      ? Math.max(0, saved.at + 250 - performance.now()) : 0
    if (wait && device !== 'windows') setStatus('正在暂存…')
    let sent = false
    let timeout: ReturnType<typeof setTimeout> | undefined
    function flush() {
      if (stale || sent || !doc) return
      sent = true
      if (desktop) {
        if (body.length > nativeLimit || (body.length > nativeLimit / 3 && new TextEncoder().encode(body).length > nativeLimit)) {
          setStatus(isMac ? '草稿太大，最新修改无法暂存。请复制内容并分段保存。'
            : '草稿超过 2 MiB，最新修改无法暂存或保存。请复制内容并分段保存。')
          return
        }
        if (device === 'windows' && body.includes('\0')) {
          setStatus('笔记含空字符，最新修改无法暂存或保存，请先移除空字符。')
          return
        }
        const snapshot = { doc, body, at: performance.now(), complete: false }
        last.current = snapshot
        const failed = () => { if (!stale) setStatus('最新修改暂存失败，请尽快保存或另存副本。') }
        timeout = setTimeout(failed, 5000)
        void cacheNativeDraft(doc, body).then(() => {
          if (stale || last.current !== snapshot) return
          snapshot.complete = true
          setStatus(nativeSuccess)
        }, failed).finally(() => clearTimeout(timeout))
        return
      }
      void writeDraft(doc, body).then(() => { if (!stale) setStatus('草稿已暂存到手机') },
        () => { if (!stale) setStatus('暂存失败，请保存或导出') })
    }
    function hidden() { if (document.hidden) flush() }
    const timer = wait ? setTimeout(flush, wait) : undefined
    if (!wait) flush()
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', flush)
    return () => {
      stale = true
      clearTimeout(timer)
      clearTimeout(timeout)
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', flush)
    }
  }, [doc, body, busy, visible])
  return status
}
