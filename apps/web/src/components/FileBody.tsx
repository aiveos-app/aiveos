import { useEffect, useMemo, useRef } from 'react'
import type { FileContent } from '@aiveos/protocol'
import { formatBytes } from '../lib/format'
import type { FileRef } from '../lib/fileLink'
import { parentPath } from '../lib/workspace'
import { highlightFileRows } from '../lib/fileSyntax'
import { isSvgImage } from '../lib/fileImage'
import Markdown from './Markdown'
import ImageFilePreview from './ImageFilePreview'
import './file-source.css'

/**
 * How many lines a file is rendered as. Not a reading limit — a rendering one:
 * one row per line is what the gutter and the wrapping cost, and past a few
 * thousand rows the phone spends more time building them than the reader
 * spends on the file. The server's 512 KB read cap sits above this.
 */
const MAX_ROWS = 5000

/** Documents that can also be shown rendered instead of as source. */
const MARKDOWN = /\.(md|markdown)$/i
const HTML = /\.(html|htm)$/i

export function isHtmlFile(path: string): boolean {
  return HTML.test(path)
}

/** Whether a file has a rendered form to switch to. */
export function isRenderable(path: string): boolean {
  return MARKDOWN.test(path) || isSvgImage(path) || isHtmlFile(path)
}

/**
 * The source/rendered switch, shared so both places that show a file label it
 * the same way, and neither has to know what "rendered" means for a file type.
 */
export function SourcePreviewToggle({ preview, onChange }: { preview: boolean; onChange: (preview: boolean) => void }) {
  return (
    <div className="flex shrink-0 items-center rounded-lg bg-secondary p-0.5">
      {([false, true] as const).map((mode) => (
        <button
          key={String(mode)}
          type="button"
          aria-pressed={mode === preview}
          onClick={() => onChange(mode)}
          className={`min-h-11 rounded-md px-2 py-1 text-xs transition-colors ${
            mode === preview ? 'bg-raised text-foreground' : 'text-muted-foreground'
          }`}
        >
          {mode ? '预览' : '源码'}
        </button>
      ))}
    </div>
  )
}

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
  const shown = preview && MARKDOWN.test(path)

  // `\r?\n`, not `\n`: these are Windows files, and a lone `\r` left at the end
  // of every row is an invisible character that survives a copy — or, under
  // `pre-wrap`, a second break that would double every row's height.
  const lines = useMemo(() => content.text.split(/\r?\n/), [content.text])
  const rows = useMemo(() => lines.slice(0, MAX_ROWS), [lines])
  const highlighted = useMemo(() => (shown ? null : highlightFileRows(path, rows)), [shown, path, rows])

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

  const source = useMemo(
    () =>
      shown ? null : (
        <div
          className={`file-source py-2 font-mono text-[13px] leading-[1.7] text-foreground/90 ${wrap ? '' : 'w-max min-w-full'}`}
        >
          {rows.map((text, index) => {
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
          {rows.length < lines.length && (
            <div className="px-4 py-2 text-[12px] text-warning">
              文件较长，仅显示前 {MAX_ROWS} 行（共 {lines.length} 行）
            </div>
          )}
        </div>
      ),
    [desktop, highlighted, line, lines.length, rows, shown, wrap],
  )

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
