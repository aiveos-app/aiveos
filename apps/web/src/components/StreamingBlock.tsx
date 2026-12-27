import { useMemo } from 'react'
import type { Stream } from '../lib/store'
import Markdown, { type MarkdownProps } from './Markdown'

const FENCE_OPEN = /^[ ]{0,3}(`{3,}|~{3,})/
const FRONTMATTER_OPEN = /^---[ \t]*$/
const FRONTMATTER_CLOSE = /^(?:---|\.\.\.)[ \t]*$/

/**
 * Split streaming markdown into a stable prefix of completed blocks (before the
 * last blank-line boundary outside open code fences and YAML frontmatter) and
 * the active trailing tail. The memoized prefix avoids re-parsing the whole
 * message on every animation frame while tokens stream into the tail.
 */
export function splitStreamingMarkdown(text: string): { stable: string; tail: string } {
  let pos = 0
  let lineIndex = 0
  let inFrontmatter = false
  let fenceChar = ''
  let fenceLen = 0
  let lastSplit = -1
  let sawContentBeforeBlank = false

  while (pos < text.length) {
    const nl = text.indexOf('\n', pos)
    const lineEnd = nl === -1 ? text.length : nl
    const rawLine = text.slice(pos, lineEnd)
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    const nextPos = nl === -1 ? text.length : nl + 1

    if (lineIndex === 0 && FRONTMATTER_OPEN.test(line.charCodeAt(0) === 0xfeff ? line.slice(1) : line)) {
      inFrontmatter = true
    } else if (inFrontmatter) {
      if (FRONTMATTER_CLOSE.test(line)) {
        inFrontmatter = false
        sawContentBeforeBlank = true
      }
    } else if (fenceChar) {
      const closeMatch = FENCE_OPEN.exec(line)
      if (
        closeMatch &&
        closeMatch[1][0] === fenceChar &&
        closeMatch[1].length >= fenceLen &&
        line.slice(closeMatch[0].length).trim() === ''
      ) {
        fenceChar = ''
        fenceLen = 0
      }
    } else {
      const openMatch = FENCE_OPEN.exec(line)
      if (openMatch && !(openMatch[1][0] === '`' && line.slice(openMatch[0].length).includes('`'))) {
        fenceChar = openMatch[1][0]
        fenceLen = openMatch[1].length
        sawContentBeforeBlank = true
      } else if (/^[ \t]*$/.test(line)) {
        if (sawContentBeforeBlank && nextPos < text.length) {
          lastSplit = pos
        }
      } else {
        sawContentBeforeBlank = true
      }
    }

    pos = nextPos
    lineIndex += 1
  }

  if (lastSplit <= 0) return { stable: '', tail: text }
  const stable = text.slice(0, lastSplit).trimEnd()
  const tail = text.slice(lastSplit).replace(/^(?:[ \t]*\r?\n)+/, '')
  if (!stable || !tail) return { stable: '', tail: text }
  return { stable, tail }
}

/** Renders the live delta buffer for an item that is still streaming. */
export default function StreamingBlock({
  stream,
  cwd,
  onOpenFile,
}: {
  stream: Stream
} & Pick<MarkdownProps, 'cwd' | 'onOpenFile'>) {
  const split = useMemo(
    () => (stream.channel === 'text' ? splitStreamingMarkdown(stream.text) : null),
    [stream.channel, stream.text],
  )

  // Only agent prose is Markdown. Reasoning is prose too, but it is rendered
  // verbatim today; command output never is — shell output is full of `#`,
  // `*` and `<`, which Markdown would silently reformat or swallow.
  if (stream.channel === 'commandOutput') {
    return (
      <pre className="scroll-x max-h-80 px-3 py-2 font-mono text-[12px] leading-relaxed whitespace-pre text-foreground/90">
        {stream.text}
      </pre>
    )
  }

  if (stream.channel === 'reasoning') {
    return (
      <div className="text-[13px] text-muted-foreground italic">
        <pre className="scroll-x whitespace-pre-wrap">{stream.text}</pre>
      </div>
    )
  }

  return (
    <div className="caret space-y-[0.85rem] text-foreground">
      {split?.stable && <Markdown text={split.stable} cwd={cwd} onOpenFile={onOpenFile} />}
      <Markdown text={split ? split.tail : stream.text} cwd={cwd} onOpenFile={onOpenFile} />
    </div>
  )
}
