import { Fragment, type ComponentChildren } from 'preact'
import { memo } from 'preact/compat'

// Local notes are untrusted. Render common Markdown as text-only nodes,
// including for links, raw HTML and image URLs. Never load external resources.
function inline(s: string) {
  return s.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((part, i) =>
    part.startsWith('**') && part.endsWith('**') ? <strong key={i}>{part.slice(2, -2)}</strong>
      : part.startsWith('`') && part.endsWith('`') ? <code key={i}>{part.slice(1,-1)}</code> : part)
}

export default memo(function Markdown({ text }: { text: string }) {
  const lines = text.length <= 120_000 ? text.split(/\r?\n/, 3001) : null
  if (!lines || lines.length > 3000) return <div class="md-body">{text}</div>
  const meta = lines[0] === '---' ? lines.indexOf('---', 1) : -1
  const blocks: ComponentChildren[] = []
  if (meta > 0) blocks.push(<details key="meta"><summary>文件信息</summary><pre>{lines.slice(1, meta).join('\n')}</pre></details>)
  for (let i = meta + 1; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim()) continue
    let node: ComponentChildren
    const heading = line.match(/^(#{1,6})\s+(.+)/)
    if (line.startsWith('```')) {
      const start = i + 1
      while (++i < lines.length && !lines[i].startsWith('```')) { /* code */ }
      node = <pre>{lines.slice(start, i).join('\n')}</pre>
    } else if (heading) node = heading[1].length < 3 ? <h2>{inline(heading[2])}</h2> : <h3>{inline(heading[2])}</h3>
    else if (/^[-*+] /.test(line)) node = <div>• {inline(line.slice(2))}</div>
    else if (line.startsWith('> ')) node = <blockquote>{inline(line.slice(2))}</blockquote>
    else if (line === '---') node = <hr />
    else node = <p>{inline(line)}</p>
    blocks.push(<Fragment key={i}>{node}</Fragment>)
  }
  return <div class="md-body">{blocks}</div>
})
