import { Fragment, type ReactNode } from 'react'

// Sellers paste descriptions written in Markdown (### headings, "- " lists, **bold**). Rendered as
// plain React elements — never as HTML — so nothing a seller types can inject markup.
function inline(text: string, key: string): ReactNode[] {
  // **bold** and *italic*; a lone ** or * left over (bold that wrapped onto another line) is dropped.
  const parts = text.split(/(\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/g)
  return parts.map((part, i) => {
    if (/^\*\*[^*]+\*\*$/.test(part)) return <strong key={`${key}-${i}`}>{part.slice(2, -2)}</strong>
    if (/^\*[^*\s][^*]*\*$/.test(part)) return <em key={`${key}-${i}`}>{part.slice(1, -1)}</em>
    return <Fragment key={`${key}-${i}`}>{part.replace(/\*\*?/g, '')}</Fragment>
  })
}

export function stripMarkdown(text: string): string {
  return text
    .split('\n')
    .map((line) => line.replace(/^\s{0,3}#{1,6}\s+/, '').replace(/^\s*[-*•]\s+/, '').replace(/\*\*?/g, ''))
    .join('\n')
}

export default function RichText({ text, className, cards = false }: { text: string; className?: string; cards?: boolean }) {
  const blocks: ReactNode[] = []
  let list: string[] = []
  let para: string[] = []
  const flushList = () => {
    if (!list.length) return
    const k = `l${blocks.length}`
    blocks.push(
      <ul key={k}>
        {list.map((item, i) => (
          <li key={i}>{inline(item, `${k}-${i}`)}</li>
        ))}
      </ul>,
    )
    list = []
  }
  const flushPara = () => {
    if (!para.length) return
    const k = `p${blocks.length}`
    blocks.push(
      <p key={k}>
        {para.map((line, i) => (
          <Fragment key={i}>
            {i > 0 && <br />}
            {inline(line, `${k}-${i}`)}
          </Fragment>
        ))}
      </p>,
    )
    para = []
  }
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trimEnd()
    // "### Title", or a line that is only **bold** and ends with ":" (how sellers / staff write titles).
    const boldTitle = /^\s*(\S{1,3}\s+)?\*\*([^*]{2,80}):?\*\*:?\s*$/.exec(line)
    const heading = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line) ?? (boldTitle && /:\s*(\*\*)?\s*$/.test(line) ? [line, `${boldTitle[1] ?? ''}${boldTitle[2]}`] : null)
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line)
    if (!line.trim()) {
      flushList()
      flushPara()
    } else if (heading) {
      flushList()
      flushPara()
      blocks.push(<h3 key={`h${blocks.length}`}>{inline(heading[1], `h${blocks.length}`)}</h3>)
    } else if (bullet) {
      flushPara()
      list.push(bullet[1])
    } else {
      flushList()
      para.push(line)
    }
  }
  flushList()
  flushPara()
  const cls = `rich-text${cards ? ' rich-cards' : ''}${className ? ` ${className}` : ''}`
  if (!cards) return <div className={cls}>{blocks}</div>
  // Card mode: each heading starts its own card (tournament "About", owner round 10).
  const groups: ReactNode[][] = [[]]
  for (const block of blocks) {
    const isHeading = (block as { type?: unknown }).type === 'h3'
    if (isHeading && groups[groups.length - 1].length) groups.push([])
    groups[groups.length - 1].push(block)
  }
  return (
    <div className={cls}>
      {groups.map((g, i) => (
        <section key={i} className="rt-card">
          {g}
        </section>
      ))}
    </div>
  )
}
