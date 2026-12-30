import assert from 'node:assert/strict'
import { changes } from '../src/actions/diff.ts'
import { alreadyStructured, convert, markdown, spreadsheet } from '../src/actions/conversion.ts'
import { questionInput, sourceLimit, splitSource, validPassage } from '../src/ask/conversation.ts'
import { addRecent, historyLimit, selectedText } from '../src/ui/history.ts'

const passageTexts = [
  'a'.repeat(8000),
  'x'.repeat(8493),
  'a'.repeat(7999) + '🚀tail',
  'a'.repeat(7999) + '\r\ntail',
  'a'.repeat(7999) + 'e\u0301tail',
  '👩🏽‍🚀'.repeat(3000),
  '长段落。末尾！\r\n\r\n'.repeat(6000),
  '\t'.repeat(16_010) + '终点',
]
for (const value of passageTexts) {
  const parts = splitSource(value)
  assert.equal(parts.length > 1, value.length > sourceLimit)
  assert.ok(parts.every(p => validPassage(value, p)))
  assert.equal(parts.map(({ start, end }) => value.slice(start, end)).join(''), value)
}
assert.deepEqual(splitSource('a'.repeat(8493)), [{ start: 0, end: 8000 }, { start: 8000, end: 8493 }])
assert.equal(splitSource('a'.repeat(4400) + '\n\n' + 'b。'.repeat(2250))[0].end, 4402)
assert.equal(splitSource('a'.repeat(6200) + '！' + 'X'.repeat(2400))[0].end, 6201)
assert.equal(splitSource(passageTexts[4])[0].end, 7999)
for (const [start, end] of [[1, 2], [0, 1], [-1, 3], [3, 2], [0, 8], [0.2, 3]]) {
  assert.equal(validPassage('🚀a', { start, end }), false)
}
assert.equal(validPassage('🚀a', { start: 0, end: 2 }), true)
assert.equal(validPassage('a\r\nb', { start: 0, end: 2 }), false)
assert.equal(validPassage('x'.repeat(8493), { start: 0, end: 8001 }), false)
assert.deepEqual(questionInput('test', [{question: 'q', answer: 'a', generatedBy: { key: 'private endpoint' }}], 'now').history,
  [{question: 'q', answer: 'a'}])
const longRecord = (historyID, text, start = 0) => ({
  historyID, text, passage: { start, end: start + 50 }, actionID: 'translate', result: '相同的译文',
})
const documents = ['甲','乙','丙','丁','戊'].map(ch => ch.repeat(1024 * 1024))
let recent = []
for (const [i, document] of documents.entries()) recent = addRecent(longRecord(i, document), recent)
assert.deepEqual(recent.map(item => item.historyID), [4, 3, 2, 1])
recent = addRecent(longRecord(5, documents[4], 8000), recent)
assert.equal(selectedText(recent[0]), '戊'.repeat(50))
assert.deepEqual(recent.map(item => item.historyID), [5, 4, 3, 2, 1])
recent = addRecent(longRecord(6, documents[4], 8000), recent)
assert.deepEqual(recent.map(item => item.historyID), [6, 4, 3, 2, 1])
for (let i = 0; i < historyLimit + 2; i++) recent = addRecent(longRecord(7 + i, documents[4], i), recent)
assert.equal(recent.length, historyLimit)
const originalSegmenter = Intl.Segmenter
try {
  Intl.Segmenter = undefined
  const { changes: fallback } = await import('../src/actions/diff.ts?fallback')
  const parts = fallback('🚀A', '🚀乙')
  assert.equal(parts.filter(p => p.kind !== 'remove').map(p => p.text).join(''), '🚀乙')
  assert.equal(parts.filter(p => p.kind !== 'add').map(p => p.text).join(''), '🚀A')
  assert.equal(splitSource(passageTexts[2])[0].end, 7999)
  assert.equal(splitSource(passageTexts[3])[0].end, 7999)
} finally {
  Intl.Segmenter = originalSegmenter
}
console.log('PASS lossless long passages, paragraph and sentence boundaries, Unicode, CRLF and manual range guards')

for (const [a,b] of [['Dear Alex, please reply.','Alex, please reply today.'], ['提高文档质量。', '改善文档质量！'], ['', '文字'],
  ['🙂👍🏻A\n', '👍🏻A\n'], ['a b '.repeat(1800), 'c d '.repeat(1800)], ['keep', 'keep'], ['删除','']]) {
  const diff = changes(a,b)
  assert.equal(diff.filter(p => p.kind !== 'add').map(p => p.text).join(''),a)
  assert.equal(diff.filter(p => p.kind !== 'remove').map(p => p.text).join(''),b)
}
assert.ok(changes('Before text','After text').some(p => p.kind === 'keep' && p.text.includes('text')))
console.log('PASS English, Chinese, Unicode, reversible diffs and bounded long input')

const fenced = text => '\x60\x60\x60markdown\n' + text + '\n\x60\x60\x60'
const expression = 'B<sub>×</sub>L<sub>×</sub>D = B<sub>×</sub>L<sub>×</sub>h ×<sub>d</sub> → D = h · d'
const formula = convert(fenced(expression))
assert.ok(alreadyStructured(fenced(expression)))
assert.ok(!alreadyStructured('x2+X2=R2'))
assert.ok(!alreadyStructured('B×L×D', 'text'))
assert.deepEqual(formula, { kind: 'formula', text: 'B \\times L \\times D = B \\times L \\times h \\times d \\to D = h \\cdot d' })
assert.deepEqual(convert(markdown(formula)), formula)
assert.equal(convert('$$\\frac{x_{i}}{y^{2}}$$').text, '\\frac{x_{i}}{y^{2}}')
assert.equal(convert('x₁² + y<sup>2</sup> = z<sub>i</sub>').text, 'x_{1}^{2} + y^{2} = z_{i}')
assert.equal(convert('a=b', 'text').text, 'a=b')
const data = [['项目', '值', '单位'], ['A|B', '42', 'kg'], ['C', '', 'kg']]
const grid = convert(fenced('| 项目 | 值 | 单位 |\n| :--- | ---: | :---: |\n| A\\|B | 42 | kg |\n| C | | kg |'))
assert.deepEqual(grid, { kind: 'table', rows: data })
assert.deepEqual(convert(markdown(grid)), grid)
assert.deepEqual(convert(spreadsheet(data)), grid)
assert.deepEqual(convert('A\tB', 'table'), { kind: 'table', rows: [['A', 'B']] })
assert.equal(spreadsheet([['-12.5', '001', '=2+3', 'a\tb']]), "-12.5\t001\t'=2+3\ta b")
assert.equal(convert('a\tb\tc\n\t1\t').rows[1].length, 3)
for (const text of ['| a | b |\n|---|---|\n| broken |', '说明\n\n' + markdown(grid), '符号 $a=b$ 保持不变']) {
  assert.deepEqual(convert(text), { kind: 'markdown', text })
}
console.log('PASS editable formula, Unicode, escaped cells, tabs, empty cells, spreadsheet safety and mixed Markdown')

for (const text of [
  '## Results\n\nThe estimator is \\frac{a}{b}.\n\nAccuracy improved by 10%.',
  'We assume x<sub>i</sub> are independent.',
  'The ratio is \\frac{a}{b}', 'Let x=3', 'x=3 is the solution.',
  '## Results\n\\frac{a}{b}', '- \\sqrt{x}\n- \\sqrt{y}', '1. \\sqrt{x}', '\\frac{a}{b} is 2.',
  '\\[x=1\\]\n\n\\[y=2\\]', '\\(a\\) and \\(b\\)', '$$x=1$$\n\n$$y=2$$',
  '\\begin{aligned}x &= 1\\end{aligned}\nMore text follows.',
  fenced('a=b') + '\n\n' + fenced('c=d'),
]) {
  assert.deepEqual(convert(text), {kind: 'markdown', text})
  assert.equal(alreadyStructured(text), false)
}
for (const text of [
  '\\frac{a}{b}', 'E = mc²', 'x_{max} = \\sqrt{y}', '\\[x=1\\]', '\\(a+b\\)',
  '\\begin{aligned}\nx &= 1 \\\\\ny &= 2\n\\end{aligned}', '$$\n\\frac{x}{y}\n$$',
]) assert.equal(convert(text).kind, 'formula', text)
for (const text of ['\\frac{a}{b}', '\\dfrac{x}{y}', '\\sum_{i=1}^{n} x_i', '\\int_0^1 x^2 dx']) {
  assert.equal(alreadyStructured(text), true, text)
}
assert.equal(convert('The ratio is \\frac{a}{b}', 'formula').kind, 'formula')
console.log('PASS mixed English prose, lists and separate math blocks stay Markdown, standalone formulas still convert')
