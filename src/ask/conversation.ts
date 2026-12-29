export type Turn = { question: string; answer: string }
export type QuestionInput = { source: string; history: Turn[]; question: string }

export const sourceLimit = 8000
export const questionLimit = 2000

// The cloud preview and the native request use the exact same contiguous set of complete turns.
export function questionInput(source: string, turns: Turn[], question: string): QuestionInput {
  let remaining = 12000
  const history: Turn[] = []
  for (let i = turns.length - 1; i >= 0 && history.length < 6; i--) {
    const turn = turns[i]
    remaining -= turn.question.length + turn.answer.length
    if (remaining < 0) break
    history.unshift(turn)
  }
  return { source: source.trim(), history, question: question.trim() }
}
