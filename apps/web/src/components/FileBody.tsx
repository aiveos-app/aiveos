import { useEffect, useMemo, useRef, useState } from 'react'
import type { FileContent } from '@aiveos/protocol'
import { formatBytes } from '../lib/format'
import type { FileRef } from '../lib/fileLink'
import { parentPath } from '../lib/workspace'
import type { SourceToken } from '../lib/fileSyntax'
import { highlightFileRowsSync, requestHighlightRows } from '../lib/fileSyntaxClient'
import { isSvgImage } from '../lib/fileImage'
import { isHtmlFile, isRenderable, MARKDOWN_FILE, SourcePreviewToggle } from './filePreviewUtils'
import Markdown from './Markdown'
import ImageFilePreview from './ImageFilePreview'
import './file-source.css'

export { isHtmlFile, isRenderable, SourcePreviewToggle }

/**
 * How many lines a file is rendered as. Not a reading limit — a rendering one:
 * one row per line is what the gutter and the wrapping cost, and past a few
 * thousand rows the phone spends more time building them than the reader
 * spends on the file. The server's 512 KB read cap sits above this.
 */
const MAX_ROWS = 5000

/** Rows grouped per `content-visibility: auto` block for smooth scrolling on large files. */
const CHUNK_ROWS = 50

/**
 * The text of a file, as source or rendered.
 *
 * Shared by the two places that show one — the overlay a transcript link opens
 * and the file browser — because they are the same job, and the second copy
 * had already drifted: it was still 11px with a horizontal scrollbar and no
 * line numbers.
 *
 * `line` is the line a link pointed at: that row is marked and scrolled to.
 * It applies to the source view only; a rendered document has no lines.
 */
interface FileBodyProps {
  content: FileContent
  path: string
  line?: number | null
  preview?: boolean
  desktop?: boolean
  visible?: boolean
  wrap?: boolean
  onOpenFile?: (ref: FileRef) => void
}

function HtmlFilePreview({ path, html, rev }: { path: string; html: string; rev?: string }) {
  const name = path.split(/[\\/]/).at(-1) || path
  return (
    <div className="flex h-full min-h-[320px] w-full flex-col bg-white">
      <iframe
        key={`${path}:${rev}`}
        title={`预览 ${name}`}
        srcDoc={html}
        // Opaque origin only: never add allow-same-origin, so untrusted workspace
        // HTML cannot read AiveOS cookies, localStorage, or the parent DOM.
        sandbox="allow-scripts allow-forms"
        referrerPolicy="no-referrer"
        className="isolate h-full min-h-0 w-full flex-1 border-0 bg-white"
      />
    </div>
  )
}

export default function FileBody(props: FileBodyProps) {
  const { content, path, preview, desktop } = props
  if (preview && isSvgImage(path) && !content.truncated) {
    return <ImageFilePreview key={`${path}:${content.rev}`} path={path} svgText={content.text} desktop={desktop} />
  }
  if (preview && isHtmlFile(path) && !content.truncated) {
    return <HtmlFilePreview path={path} html={content.text} rev={content.rev} />
  }
  return <TextFileBody {...props} />
}

function TextFileBody({
  content,
  path,
  line = null,
  preview = false,
  desktop = false,
  visible = true,
  wrap = !desktop,
  onOpenFile,
}: FileBodyProps) {
  const shown = preview && MARKDOWN_FILE.test(path)

  // `\r?\n`, not `\n`: these are Windows files, and a lone `\r` left at the end
  // of every row is an invisible character that survives a copy — or, under
  // `pre-wrap`, a second break that would double every row's height.
  const lines = useMemo(() => content.text.split(/\r?\n/), [content.text])
  const rows = useMemo(() => lines.slice(0, MAX_ROWS), [lines])

  // Synchronous fallback only in Vitest/SSR; browsers tokenize asynchronously in the Web Worker.
  const syncHighlighted = useMemo(() => (shown ? null : highlightFileRowsSync(path, rows)), [shown, path, rows])
  const [asyncHighlight, setAsyncHighlight] = useState<{
    path: string
    rows: string[]
    tokens: SourceToken[][] | null
  } | null>(null)

  useEffect(() => {
    if (shown || syncHighlighted !== null) return
    const text = rows.join('\n')
    return requestHighlightRows(path, text, (tokens) => {
      setAsyncHighlight({ path, rows, tokens })
    })
  }, [shown, syncHighlighted, path, rows])

  const highlighted =
    syncHighlighted ?? (asyncHighlight?.path === path && asyncHighlight.rows === rows ? asyncHighlight.tokens : null)

  // Links inside a document are relative to the document, not to the session's
  // working directory — the two are the same only for a link in a transcript.
  const folder = useMemo(() => (/[\\/]/.test(path) ? parentPath(path).replace(/\\/g, '/') : ''), [path])

  const targetRef = useRef<HTMLDivElement>(null)

  const lastAddressedLine = useRef<{ path: string; line: number } | null>(null)
  useEffect(() => {
    if (shown || !line) {
      lastAddressedLine.current = null
      return
    }
    if (!visible || line > rows.length || !targetRef.current) return
    const previous = lastAddressedLine.current
    if (previous?.path === path && previous.line === line) return
    targetRef.current.scrollIntoView({ block: 'center' })
    lastAddressedLine.current = { path, line }
  }, [line, path, rows.length, shown, visible])

  const source = useMemo(() => {
    if (shown) return null
    const chunks: { start: number; items: string[] }[] = []
    for (let start = 0; start < rows.length; start += CHUNK_ROWS) {
      chunks.push({ start, items: rows.slice(start, start + CHUNK_ROWS) })
    }
    return (
      <div
        className={`file-source py-2 font-mono text-[13px] leading-[1.7] text-foreground/90 ${wrap ? '' : 'w-max min-w-full'}`}
      >
        {chunks.map((chunk) => {
          const containsTarget = line !== null && line > chunk.start && line <= chunk.start + chunk.items.length
          return (
            <div
              key={chunk.start}
              className={containsTarget ? undefined : '[content-visibility:auto] [contain-intrinsic-size:auto_1105px]'}
            >
              {chunk.items.map((text, offset) => {
                const index = chunk.start + offset
                const number = index + 1
                const target = number === line
                const tokens = highlighted?.[index]
                return (
                  <div
                    key={number}
                    ref={target ? targetRef : undefined}
                    className={`flex ${target ? (desktop ? 'bg-primary/12' : 'bg-warning/20') : ''}`}
                  >
                    <span
                      aria-hidden="true"
                      className={`w-11 shrink-0 select-none pr-2.5 text-right ${!wrap ? 'sticky left-0 z-1 border-r border-border bg-background' : ''} ${desktop ? 'text-muted-foreground/80' : 'text-muted-foreground/75'}`}
                    >
                      {number}
                    </span>
                    <span
                      className={`min-w-0 flex-1 pr-3 ${desktop ? 'pl-3' : ''} ${wrap ? 'wrap-break-word whitespace-pre-wrap' : 'whitespace-pre'}`}
                    >
                      {tokens?.length
                        ? tokens.map((token) =>
                            token.className ? (
                              <span className={token.className} key={token.offset}>
                                {token.text}
                              </span>
                            ) : (
                              token.text
                            ),
                          )
                        : text || ' '}
                    </span>
                  </div>
                )
              })}
            </div>
          )
        })}
        {rows.length < lines.length && (
          <div className="px-4 py-2 text-[12px] text-warning">
            文件较长，仅显示前 {MAX_ROWS} 行（共 {lines.length} 行）
          </div>
        )}
      </div>
    )
  }, [desktop, highlighted, line, lines.length, rows, shown, wrap])

  return (
    <>
      {content.truncated && (
        <div className="bg-warning/15 px-4 py-1.5 text-[11px] text-warning">
          文件较大，仅显示前 {Math.round(content.text.length / 1024)} KB（共 {formatBytes(content.bytes)}）
        </div>
      )}
      {shown ? (
        /* The same renderer the transcript uses, so a document looks the same
           whether the agent wrote it or wrote a link to it. */
        <div className={desktop ? 'mx-auto max-w-4xl px-6 py-6' : 'px-4 py-3'}>
          <Markdown text={content.text} cwd={folder} onOpenFile={onOpenFile} />
        </div>
      ) : (
        source
      )}
    </>
  )
}
