import { useLayoutEffect, useRef } from 'preact/hooks'
import type { ComponentChildren } from 'preact'
import { createPortal } from 'preact/compat'
import { X } from 'lucide-preact'
import { IconButton } from './common'

type Props = {
  title: string; children: ComponentChildren; close: () => void; wide?: boolean
  confirm?: () => void; submit?: ComponentChildren; extra?: ComponentChildren
  busy?: boolean; disabled?: boolean; destructive?: boolean
}

export function Dialog({ title, children, close, wide, confirm, submit, extra, busy, disabled, destructive }: Props) {
  const dismiss = () => { if (!busy) close() }
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const node = ref.current!
    node.showModal()
    if (!matchMedia('(pointer: coarse)').matches) {
      node.querySelector<HTMLElement>('input:enabled:not([readonly]), textarea:enabled:not([readonly])')?.focus()
    }
    return () => node.close()
  }, [])
  const node = <dialog ref={ref} aria-label={title} class={'toe-dialog' + (wide ? ' toe-wide' : '')}
    onCancel={e => { e.preventDefault(); dismiss() }}
    onClick={e => { if (e.target === e.currentTarget) dismiss() }}>
    <div>
      <header><h2>{title}</h2><IconButton label="关闭" icon={X} disabled={busy} onClick={dismiss} /></header>
      {children}
      {confirm && <footer>
        {extra}
        <button type="button" class="toe-outlined" disabled={busy} onClick={dismiss}>取消</button>
        <button type="button" class={destructive ? 'toe-primary toe-destructive' : 'toe-primary'}
          disabled={busy || disabled} onClick={confirm}>{submit ?? '确认'}</button>
      </footer>}
    </div>
  </dialog>
  const root = document.querySelector('.toe-app')
  return root ? createPortal(node, root) : node
}
