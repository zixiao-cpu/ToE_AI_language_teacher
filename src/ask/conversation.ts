export type Turn = { question: string; answer: string }
export type QuestionInput = { source: string; history: Turn[]; question: string }

export const sourceLimit = 8000
export const questionLimit = 2000

// Offsets use the same half-open UTF-16 ranges as textarea.setSelectionRange.
export type Passage = { start: number; end: number }

function boundary(text: string, at: number) {
  return !(text[at - 1] === '\r' && text[at] === '\n')
    && !(text.charCodeAt(at - 1) >= 0xd800 && text.charCodeAt(at - 1) <= 0xdbff
      && text.charCodeAt(at) >= 0xdc00 && text.charCodeAt(at) <= 0xdfff)
}

export function validPassage(text: string, { start, end }: Passage) {
  return Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start < end
    && end <= text.length && end - start <= sourceLimit && boundary(text, start) && boundary(text, end)
}

// Keep every character, including paragraph separators. Prefer natural breaks
// in the latter half of a page, without making an unbounded scan on long notes.
export function splitSource(text: string): Passage[] {
  const parts: Passage[] = []
  let start = 0
  let clusters: Intl.Segments | undefined
  while (text.length - start > sourceLimit) {
    let end = start + sourceLimit
    const min = start + sourceLimit / 2
    let line = 0, sentence = 0, space = 0
    for (let i = end - 1; i >= min; i--) {
      const ch = text[i]
      if (ch === '\n') {
        line ||= i + 1
        if (text[i - 1] === '\n' || (text[i - 1] === '\r' && text[i - 2] === '\n')) {
          line = i + 1
          break
        }
      }
      if (!sentence && (/[。！？!?]/.test(ch) || (ch === '.' && /\s/.test(text[i + 1])))) sentence = i + 1
      if (!space && /\s/.test(ch)) space = i + 1
    }
    end = line || sentence || space || end
    if (typeof Intl.Segmenter === 'function') {
      clusters ??= new Intl.Segmenter().segment(text)
      const index = clusters.containing(end)?.index
      if (index && index > start) end = index
    }
    if (!boundary(text, end)) end--
    parts.push({ start, end })
    start = end
  }
  parts.push({ start, end: text.length })
  return parts
}

// The cloud preview and the native request use the exact same contiguous set of complete turns.
export function questionInput(source: string, turns: Turn[], question: string): QuestionInput {
  let remaining = 12000
  const history: Turn[] = []
  for (let i = turns.length - 1; i >= 0 && history.length < 6; i--) {
    const turn = turns[i]
    remaining -= turn.question.length + turn.answer.length
    if (remaining < 0) break
    // The transcript also has display-only metadata about which model answered.
    history.unshift({ question: turn.question, answer: turn.answer })
  }
  return { source: source.trim(), history, question: question.trim() }
}
