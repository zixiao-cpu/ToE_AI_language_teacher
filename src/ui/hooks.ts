import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'

export function messageFor(error: unknown) {
  return error instanceof Error && error.message ? error.message : '操作未完成，请重试。'
}

// One request per control. Stop releases the slot immediately, even when the
// native operation is still unwinding. Only the current request can commit.
export function useTask() {
  const current = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useLayoutEffect(() => () => current.current?.abort(), [])

  const stop = useCallback(() => {
    current.current?.abort()
    current.current = null
    setBusy(false)
    setError('')
  }, [])
  async function run<T>(work: (signal: AbortSignal) => Promise<T>, commit?: (value: T) => void) {
    if (current.current) return
    const controller = current.current = new AbortController()
    setBusy(true)
    setError('')
    try {
      const value = await work(controller.signal)
      if (!controller.signal.aborted) commit?.(value)
    } catch (e) {
      if (!controller.signal.aborted && !(e instanceof Error && e.name === 'AbortError')) setError(messageFor(e))
    } finally {
      if (current.current === controller) {
        current.current = null
        setBusy(false)
      }
    }
  }
  return { busy, error, setError, run, stop }
}

export function useFeedback(delay = 2000) {
  const [status, setStatus] = useState('')
  useEffect(() => {
    if (!status) return
    const timer = setTimeout(() => setStatus(''), delay)
    return () => clearTimeout(timer)
  }, [status, delay])
  return [status, setStatus] as const
}

export function useEscape(handle?: () => void) {
  useLayoutEffect(() => {
    if (!handle) return
    function key(e: KeyboardEvent) {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || document.querySelector('dialog[open]')) return
      e.preventDefault()
      handle?.()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [handle])
}

// Re-read on focus and on changes from other windows. Discard late reads.
export function useList<T>(load: () => Promise<T[]>, event: string, active = true) {
  const [items, setItems] = useState<T[]>([])
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision(n => n + 1), [])
  useEffect(() => {
    if (!active) return
    let stale = false
    load().then(list => {
      if (!stale) { setItems(list); setError('') }
    }, e => { if (!stale) setError(messageFor(e)) })
    window.addEventListener(event, refresh)
    window.addEventListener('focus', refresh)
    return () => {
      stale = true
      window.removeEventListener(event, refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [active, load, event, revision, refresh])
  return { items, error, refresh }
}
