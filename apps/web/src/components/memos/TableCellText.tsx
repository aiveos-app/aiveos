import type { Text } from '@codemirror/state'
import { memo, useLayoutEffect, useRef } from 'react'
import type { MarkdownNode } from './memoTable'

const inlineTags: Record<string, string> = {
  StrongEmphasis: 'strong',
  Emphasis: 'em',
  Strikethrough: 's',
  InlineCode: 'code',
  Link: 'span',
  Autolink: 'span',
  URL: 'span',
}

// Render only the parsed Markdown nodes. Never inject raw HTML or fetch external resources.
function inline(parent: HTMLElement, node: MarkdownNode, doc: Text) {
  const text = (from: number, to: number) => doc.sliceString(from, to)
  let pos = node.from
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.from > pos) parent.append(text(pos, child.from))
    const raw = text(child.from, child.to)
    const tag = inlineTags[child.name]
    if (tag) {
      const el = document.createElement(tag)
      if (child.name === 'Link' || child.name === 'Autolink' || child.name === 'URL') {
        const url = child.getChild('URL') ?? child
        const href = text(url.from, url.to)
        el.className = 'memo-cm-link'
        if (/^https?:\/\//i.test(href)) el.dataset.href = href
      }
      if (child.name === 'InlineCode' && child.firstChild && child.lastChild) {
        el.textContent = text(child.firstChild.to, child.lastChild.from).replaceAll('\\|', '|')
      } else inline(el, child, doc)
      parent.append(el)
    } else if (child.name === 'Escape') parent.append(raw.slice(1))
    else if (child.name === 'HTMLTag' && /^<br\s*\/?>$/i.test(raw)) parent.append(document.createElement('br'))
    else if (child.name === 'LinkMark' && raw === ']') return
    else if (!['EmphasisMark', 'StrikethroughMark', 'LinkMark'].includes(child.name)) parent.append(raw)
    pos = child.to
  }
  if (pos < node.to) parent.append(text(pos, node.to))
}

export const TableCellText = memo(
  function TableCellText({ node, doc }: { node?: MarkdownNode; doc: Text; raw: string }) {
    const ref = useRef<HTMLSpanElement>(null)
    useLayoutEffect(() => {
      const el = ref.current
      if (!el) return
      el.replaceChildren()
      if (node) inline(el, node, doc)
    }, [node, doc])
    return <span ref={ref} />
  },
  (a, b) => a.raw === b.raw,
)
