import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Check, Plus, Search, SlidersHorizontal, Star, X } from 'lucide-preact'
import { modelHub, type ModelState, type Settings } from '../bridge'
import { IconButton, Spinner } from '../ui/common'
import { messageFor, useTask } from '../ui/hooks'
import { choices, matches, modelTitle, modelKey, type ModelRef } from './catalog'

export function useDirectory() {
  const [state, update] = useState<ModelState>()
  const [error, fail] = useState('')
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let cancelled = false
    fail('')
    modelHub.state().then(next => { if (!cancelled) update(next) }, e => { if (!cancelled) fail(messageFor(e)) })
    return () => { cancelled = true }
  }, [reload])
  const loading = <div class="model-loading">{error ? <>
    <p role="alert">{error}</p><button class="toe-link" onClick={() => setReload(n => n + 1)}>重试</button>
  </> : <Spinner />}</div>
  return { state, update, loading }
}

export function ModelSearch({ value, set, placeholder = '搜索模型或渠道' }: {
  value: string; set: (value: string) => void; placeholder?: string
}) {
  return <div class="model-search">
    <Search size={15} />
    <input aria-label={placeholder} value={value} placeholder={placeholder} spellcheck={false} autocomplete="off"
      onInput={e => set(e.currentTarget.value)} />
    {value && <IconButton label="清除搜索" icon={X} size={13} onClick={() => set('')} />}
  </div>
}

type Props = {
  anchor: HTMLElement; localOnly: boolean; settings: Settings
  close: () => void; manage: (add: boolean) => void; saved: (settings: Settings) => void
}

export default function ModelPicker({ anchor, localOnly, settings, close, manage, saved }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(60)
  const { state, loading } = useDirectory()
  const { run, busy, error } = useTask()
  useLayoutEffect(() => {
    const dialog = ref.current!
    // showModal focuses the first input by default. On touch devices this
    // would summon the keyboard over the list before the user starts a search.
    const touch = matchMedia('(pointer: coarse)').matches
    const search = dialog.querySelector('input')!
    if (touch) search.disabled = true
    dialog.showModal()
    if (touch) {
      dialog.focus()
      search.disabled = false
    }
    function place() {
      const rect = anchor.getBoundingClientRect()
      const below = innerHeight - rect.bottom
      const room = rect.top - (document.querySelector('.toe-header')?.getBoundingClientRect().bottom ?? 0)
      const above = room > below
      const max = Math.min(innerHeight - 16, Math.max(210, (above ? room : below) - 16))
      const left = Math.min(rect.x, innerWidth - dialog.offsetWidth - 12)
      dialog.style.maxHeight = max + 'px'
      dialog.style.left = Math.max(12, left) + 'px'
      dialog.style.top = above ? 'auto' : Math.min(innerHeight - max - 8, rect.bottom + 6) + 'px'
      dialog.style.bottom = above ? Math.min(innerHeight - max - 8, innerHeight - rect.top + 6) + 'px' : 'auto'
    }
    place()
    if (!touch) search.focus()
    window.addEventListener('resize', place)
    return () => { window.removeEventListener('resize', place); dialog.close() }
  }, [anchor])

  const directory = state?.directory
  const all = choices(directory?.channels.filter(c => !localOnly || c.provider === 'local') ?? [])
  const index = new Map(all.map(item => [modelKey(item), item]))
  const resolve = (refs: ModelRef[]) => refs.flatMap(ref => index.get(modelKey(ref)) ?? [])
  const favorite = resolve(directory?.favorites ?? [])
  const grouped = new Set(favorite)
  const recent = resolve(directory?.recent ?? []).filter(item => !grouped.has(item))
  recent.forEach(item => grouped.add(item))
  const groups: [string, typeof all][] = query.trim()
    ? [['搜索结果', all.filter(item => matches(item.channel, item.model, query))]]
    : [['收藏', favorite], ['最近使用', recent],
      ['所有模型', all.filter(item => !grouped.has(item))]]

  function choose(item: ModelRef) {
    void run(() => modelHub.select(item, localOnly), next => { saved(next.settings); close() })
  }

  return <dialog ref={ref} class="model-picker" aria-label="切换模型"
    onCancel={e => { e.preventDefault(); if (!busy) close() }} onClick={e => { if (!busy && e.target === ref.current) close() }}
    onKeyDown={e => {
      if (e.isComposing || e.keyCode === 229) return
      const node = ref.current!
      const search = node.querySelector('input')!
      const items = [search, ...node.querySelectorAll<HTMLButtonElement>('.model-pick-item:enabled')]
      const index = items.indexOf(document.activeElement as HTMLInputElement)
      if (index < 0) return
      if (e.key === 'Enter' && index === 0) { e.preventDefault(); items[1]?.click() }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        items[(index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
      }
    }}>
    <div>
      <ModelSearch value={query} set={value => { setQuery(value); setLimit(60) }} placeholder={localOnly ? '仅搜索本地模型' : '搜索模型或渠道'} />
      <div class="model-pick-list">
        {!directory ? loading : groups.every(([, items]) => !items.length) ? <p>没有匹配的模型</p>
          : groups.map(([name, items]) => !!items.length && <section key={name}>
            <h2>{name === '收藏' && <Star size={12} />}{name}</h2>
            {items.slice(0, limit).map(item => {
              const current = item.id === (settings.channelID || state?.settings.channelID) && item.model === settings.model
              return <button key={modelKey(item)} class="model-pick-item"
                title={modelTitle(item.model) + ' · ' + item.channel.name} aria-pressed={current}
                disabled={busy} onClick={() => choose(item)}>
                <span>{modelTitle(item.model)}</span>
                <small>{item.channel.name}</small>
                {current && <Check size={14} />}
              </button>
            })}
            {items.length > limit && <button class="toe-link model-more" onClick={() => setLimit(limit + 60)}>查看更多模型</button>}
          </section>)}
      </div>
      {error && <p class="toe-danger" role="alert">{error}</p>}
      <footer>
        <button class="toe-text-button" disabled={busy} onClick={() => manage(true)}><Plus size={15} />添加渠道</button>
        <button class="toe-text-button" disabled={busy} onClick={() => manage(false)}><SlidersHorizontal size={14} />管理模型</button>
      </footer>
    </div>
  </dialog>
}
