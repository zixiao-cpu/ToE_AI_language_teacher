import type { WorkItem } from './common'

export type Recent = WorkItem & { historyID: number }
export const historyLimit = 30
const longTextBudget = 4 * 1024 * 1024

export function selectedText(item: WorkItem) {
  const part = item.passage
  return part ? item.text.slice(part.start, part.end) : item.text
}

// Session-only. Repeated passages share the same original text. Retain the
// newest document even if it alone is larger than the long-text budget.
export function addRecent(saved: Recent, previous: Recent[]) {
  const fields = ['actionID', 'tone', 'text', 'target', 'source', 'format', 'result'] as const
  const texts = new Map<string, string>()
  const records: Recent[] = []
  let remaining = longTextBudget
  for (const item of [saved, ...previous]) {
    if (records.length === historyLimit) break
    if (item !== saved && !item.revision && item.passage?.start === saved.passage?.start &&
      item.passage?.end === saved.passage?.end && fields.every(key => item[key] === saved[key])) continue
    if (!item.passage) {
      records.push(item)
      continue
    }
    const text = texts.get(item.text)
    if (text !== undefined) {
      records.push({ ...item, text })
    } else if (!texts.size || item.text.length <= remaining) {
      texts.set(item.text, item.text)
      remaining -= item.text.length
      records.push(item)
    }
  }
  return records
}
