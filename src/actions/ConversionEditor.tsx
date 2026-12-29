import { CopyButton } from '../ui/common'
import { markdown, type Conversion } from './conversion'

export function ConversionHeading({ value }: { value: Conversion }) {
  const label = value.kind === 'table' ? value.rows.length + ' 行 × ' + value.rows[0].length + ' 列'
    : value.kind === 'formula' ? 'LaTeX' : value.kind === 'text' ? '纯文本' : 'Markdown'
  return <>
    <strong>{label} <small>可编辑</small></strong>
    {(value.kind === 'table' || value.kind === 'formula') &&
      <CopyButton text={markdown(value)} label="复制 Markdown" />}
  </>
}

export function ConversionEditor({ value, change }: { value: Conversion; change: (value: Conversion) => void }) {
  if (value.kind !== 'table') return <textarea class="conversion-source" aria-label="可编辑结果"
    spellcheck={false} autocapitalize="off" autocorrect="off" value={value.text}
    onInput={e => change({ kind: value.kind, text: e.currentTarget.value })} />

  function update(row: number, column: number, text: string) {
    if (value.kind !== 'table') return
    const rows = value.rows.slice()
    rows[row] = rows[row].slice()
    rows[row][column] = text
    change({ kind: 'table', rows })
  }
  return <div class="conversion-grid">
    <table aria-label="可编辑表格"><tbody>
      {value.rows.map((cells, row) => <tr key={row}>{cells.map((cell, column) => <td key={column}>
        <input value={cell} title={cell} size={Math.min(30, Math.max(7, cell.length + 2))}
          aria-label={'第 ' + (row + 1) + ' 行第 ' + (column + 1) + ' 列'} spellcheck={false}
          onInput={e => update(row, column, e.currentTarget.value)} />
      </td>)}</tr>)}
    </tbody></table>
    <p>复制表格后，粘贴到 Excel 或 Numbers 即可分列。</p>
  </div>
}
