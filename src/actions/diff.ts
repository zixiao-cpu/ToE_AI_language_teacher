type Part = { kind: 'keep' | 'add' | 'remove'; text: string }
// A WebView may ship without ICU segmentation. Fall back to code points
// instead of preventing the whole workspace from loading.
const segmenter = typeof Intl.Segmenter === 'function' && new Intl.Segmenter('zh', { granularity: 'word' })
const words = (text: string) => segmenter ? Array.from(segmenter.segment(text), item => item.segment) : Array.from(text)

// Bound the LCS table for long, unrelated inputs. Unchanged edges are free.
export function changes(before: string, after: string) {
  const parts: Part[] = []
  function emit(kind: Part['kind'], text: string) {
    if (!text) return
    const last = parts.at(-1)
    if (last?.kind === kind) last.text += text
    else parts.push({ kind, text })
  }
  if (after.length > 32000) return [{kind:'remove', text:before}, {kind:'add', text:after}] as Part[]
  const a = words(before), b = words(after)
  let i = 0, end = a.length, limit = b.length
  while (i < end && a[i] === b[i]) emit('keep', a[i++])
  let j = i
  while (end > i && limit > j && a[end - 1] === b[limit - 1]) { end--; limit-- }
  if ((end - i + 1) * (limit - j + 1) <= 2_000_000) {
    const width = limit - j + 1
    const table = new Uint16Array((end - i + 1) * width)
    const index = (x: number, y: number) => (end - x) * width + limit - y
    for (let x = end - 1; x >= i; x--) for (let y = limit - 1; y >= j; y--) {
      const k = index(x, y)
      table[k] = a[x] === b[y] ? table[k - width - 1] + 1 : Math.max(table[k - width], table[k - 1])
    }
    while (i < end && j < limit) {
      const k = index(i, j)
      if (a[i] === b[j]) { emit('keep', a[i++]); j++ }
      else if (table[k - width] >= table[k - 1]) emit('remove', a[i++])
      else emit('add', b[j++])
    }
  }
  emit('remove', a.slice(i, end).join(''))
  emit('add', b.slice(j, limit).join(''))
  emit('keep', a.slice(end).join(''))
  return parts
}
