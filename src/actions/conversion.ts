export const formats = {
  auto: '自动识别', formula: '公式 · LaTeX', table: '表格 · Excel', markdown: '混排 · Markdown', text: '整理文字',
}
export type Format = keyof typeof formats
export type Conversion = { kind: 'table'; rows: string[][] } | { kind: 'formula' | 'markdown' | 'text'; text: string }

// Parse a whole table only. Never discard surrounding paragraphs or misaligned cells.
function table(text: string, explicit: boolean) {
  const lines = text.split('\n')
  if (lines.length < 2 && !explicit) return
  const tabs = lines.every(line => line.includes('\t'))
  if (!tabs && !lines.every(line => line.includes('|'))) return
  const rows = lines.map(line => tabs ? line.split('\t') : line.trim()
    .replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map(cell => cell.trim().replace(/\\\|/g, '|')))
  const width = rows[0].length
  if (width < 2 || width * rows.length > 5000 || !rows.every(row => row.length === width)) return
  if (!tabs && rows[1]?.every(cell => /^:?-+:?$/.test(cell))) rows.splice(1, 1)
  else if (!tabs && !lines.every(line => line.trim().startsWith('|'))) return
  return rows
}

const operators: Record<string, string> = {
  '×': 'times', '·': 'cdot', '⋅': 'cdot', '•': 'cdot', '→': 'to', '±': 'pm', '÷': 'div',
  '≤': 'le', '≥': 'ge', '≠': 'ne', '≈': 'approx', '∞': 'infty', '∈': 'in', '∑': 'sum', '∫': 'int', 'π': 'pi',
}
function latex(text: string) {
  return text
    .replace(/<(sub|sup)>\s*([×·⋅→=])\s*<\/\1>/gi, '$2')
    .replace(/([×·⋅→=])\s*<sub>([^<>]+)<\/sub>/gi, '$1$2')
    .replace(/<(sub|sup)>([^<>]*)<\/\1>/gi, (_, tag, body) => (tag.toLowerCase() === 'sub' ? '_' : '^') + '{' + body + '}')
    .replace(/[₀-₉₊₋₌₍₎]+/g, s => '_{' + s.normalize('NFKC') + '}')
    .replace(/[⁰¹²³⁴-⁹⁺⁻⁼⁽⁾ⁿ]+/g, s => '^{' + s.normalize('NFKC') + '}')
    .replace(/[×·⋅•→±÷≤≥≠≈∞∈∑∫π]/g, s => ' \\' + operators[s] + ' ')
    .replace(/−/g, '-').replace(/[ \t]+/g, ' ').trim()
}

// Only strip delimiters enclosing one expression. Adjacent displays are Markdown.
function unwrapMath(value: string) {
  for (const [left, right] of [['$$', '$$'], ['$', '$'], ['\\[', '\\]'], ['\\(', '\\)']]) {
    if (!value.startsWith(left) || !value.endsWith(right)) continue
    const body = value.slice(left.length, -right.length)
    if (body.trim() && !/\$|\\[\])]/.test(body)) return body
  }
}

const mathMarkup = /\\(?:d?frac|sqrt|sum|int|times|cdot)(?![a-z])|<su[bp]>/i
function standaloneMath(value: string) {
  const environment = value.match(/^\\begin\{(align\*?|aligned|equation\*?|gather\*?|multline\*?|[pbvBV]?matrix|cases|array)\}([\s\S]+)\\end\{\1\}$/)
  if (environment) return !environment[2].includes('\\end{' + environment[1] + '}')
  if (/[\n$]|\\[\[\]()]|\p{Script=Han}|^(?:#{1,6}|[-*+>]|\d+[.)])\s/u.test(value)) return false
  if (!mathMarkup.test(value) && !/[=×∫∑₀-₉⁰¹²³⁴-⁹]/.test(value)) return false
  // A LaTeX command inside an English sentence does not make the sentence math.
  const plain = value.replace(/<\/?su[bp]>/gi, '').replace(/\\(?:text|mathrm|operatorname)\{[^{}]*\}/g, 'x')
    .replace(/\\[a-z]+|[_^]\{[a-z]+\}|\b(?:log|sin|cos|tan|lim|max|min|exp)\b/gi, ' ')
  return !/[a-z]{3,}|\b[a-z]{2}\s+[a-z\d{]/i.test(plain)
}

export function convert(source: string, format: Format = 'auto'): Conversion {
  const normalized = source.replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '')
  const fenced = normalized.trim().match(/^\x60{3}(\w*)[^\S\n]*\n([\s\S]*?)\n\x60{3}$/)
  const block = fenced && !/\x60{3}/.test(fenced[2]) ? fenced : undefined
  const text = block?.[2] ?? normalized
  if (format === 'text') return { kind: 'text', text }
  if (format === 'auto' || format === 'table') {
    const rows = table(text, format === 'table')
    if (rows) return { kind: 'table', rows }
  }
  const value = text.trim()
  const wrapped = unwrapMath(value)
  const math = wrapped || /^(latex|tex|math)$/i.test(block?.[1] ?? '') || standaloneMath(value)
  if (format === 'formula' || (format === 'auto' && math)) {
    return { kind: 'formula', text: latex(wrapped ?? value) }
  }
  return { kind: 'markdown', text }
}

export function alreadyStructured(text: string, format?: Format) {
  const result = convert(text, format)
  return result.kind === 'table' || (result.kind === 'formula' &&
    (mathMarkup.test(text) || /\\begin\b|^\s*(?:\$|\\\[|\\\()/.test(text)))
}

export function markdown(value: Conversion) {
  if (value.kind === 'formula') return '$$\n' + value.text + '\n$$'
  if (value.kind !== 'table') return value.text
  const lines = value.rows.map(row => '| ' + row.map(cell => cell.replace(/\|/g, '\\|')).join(' | ') + ' |')
  lines.splice(1, 0, '| ' + value.rows[0].map(() => '---').join(' | ') + ' |')
  return lines.join('\n')
}

export function spreadsheet(rows: string[][]) {
  return rows.map(row => row.map(cell => {
    // Keep untrusted OCR strings literal in spreadsheet apps. Preserve signed numbers.
    const value = cell.replace(/[\t\r\n]/g, ' ')
    return /^\s*[=+@-]/.test(value) && !/^[+-]\d+(?:[.,]\d+)*%?$/.test(value) ? "'" + value : value
  }).join('\t')).join('\n')
}
