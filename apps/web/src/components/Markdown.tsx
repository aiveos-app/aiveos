import { useRunnerId } from '../lib/runnerScope'
import { useWorkbenchStore } from '../lib/workbench'
import { PreviewContext, openMobilePreview, previewAddress, previewTarget, rememberService } from '../lib/preview'
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  isValidElement,
  memo,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react'
import ReactMarkdown, { defaultUrlTransform, type Components, type ExtraProps } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Nodes, Root } from 'mdast'
import { parseFileRef } from '../lib/fileLink'
import { splitFrontmatter, type FrontmatterEntry } from '../lib/frontmatter'
import MarkdownImage from './MarkdownImage'
import { ImageScope, InsideLink, type MarkdownProps } from './markdownShared'
import CopyButton from './CopyButton'
import Mermaid from './Mermaid'

function CodeBlock({ language, code }: { language: string; code: string }) {
  /** Mermaid renders by default; the source stays one tap away for debugging. */
  const [source, setSource] = useState(false)
  const diagram = language.toLowerCase() === 'mermaid'

  return (
    <div
      className={`group relative my-3 overflow-hidden rounded-xl border border-border bg-card ${diagram ? 'md-diagram-block' : ''}`}
    >
      <div className="flex items-center justify-between border-b border-border bg-secondary px-3 py-1.5 font-mono text-[11px] text-muted-foreground">
        <span>{language || 'text'}</span>
        <div className="flex items-center gap-1.5">
          {diagram && (
            <button
              type="button"
              onClick={() => setSource(!source)}
              className="rounded-md bg-raised px-2 py-1 text-[11px] text-foreground/90 transition-colors active:bg-raised-hover"
            >
              {source ? '图表' : '源码'}
            </button>
          )}
          <CopyButton
            getText={() => code}
            label="复制"
            className="flex items-center gap-1 rounded-md bg-raised px-2 py-1 text-[11px] text-foreground/90 transition-colors active:bg-raised-hover"
            showLabel
          />
        </div>
      </div>
      {diagram && !source ? (
        <Mermaid code={code} />
      ) : (
        /* No padding utilities here: `.md pre` is unlayered and would beat
           them, so the padding lives in the `.md-code-block` rule instead. */
        <pre className="md-code-block max-h-96 font-mono text-[12.5px] leading-relaxed text-foreground">
          <code>{code}</code>
        </pre>
      )}
    </div>
  )
}

/**
 * Keep this renderer's component identity stable across streaming updates.
 * An inline renderer remounts every code block when any text changes, resetting
 * the source toggle and laying out unchanged diagrams again.
 */
function MarkdownPre({ children }: ComponentProps<'pre'>) {
  const child = Array.isArray(children) ? children[0] : children
  const props = isValidElement<{ className?: string; children?: ReactNode }>(child) ? child.props : undefined
  const match = /language-(\w+)/.exec(props?.className ?? '')
  const raw = props?.children
  return (
    <CodeBlock
      language={match ? match[1] : ''}
      code={(Array.isArray(raw) ? raw.join('') : String(raw ?? '')).replace(/\n$/, '')}
    />
  )
}

// The pre wrapper distinguishes fenced code from inline code in react-markdown
// 9, and avoids nesting its default pre around CodeBlock.
const codeComponents: Components = { pre: MarkdownPre }

const REMARK_PLUGINS = [remarkGfm]

/**
 * Stable top-level paragraph renderer so react-markdown does not unmount and
 * remount every paragraph DOM node on each streaming animation frame.
 */
export function MarkdownParagraph({ node, children, ...props }: ComponentProps<'p'> & ExtraProps) {
  // Only standalone action links get larger touch targets. Keep prose inline.
  const linksOnly =
    node?.children.some((child) => child.type === 'element' && child.tagName === 'a') &&
    node.children.every((child) =>
      child.type === 'element'
        ? child.tagName === 'a' && !child.children.some((part) => part.type === 'element' && part.tagName === 'img')
        : child.type === 'text' && /^[\s·|]*$/.test(child.value),
    )
  return (
    <p {...props} className={linksOnly ? 'md-actions' : undefined}>
      {children}
    </p>
  )
}

/**
 * Stable top-level link renderer reading `cwd`/`onOpenFile` from `ImageScope`
 * context so links are never remounted on streaming updates.
 *
 * The agents link their file references the way a webpage links a page —
 * `[testing.md](rules/testing.md)`, `[测试规范](/D:/code/…/testing.md:10)` —
 * and a browser resolves both against this origin, so tapping one asked the
 * AiveOS server for a path it has no route for. Those open in the app instead;
 * everything else (real http links, anchors, and any relative link we cannot
 * resolve) keeps the old behaviour of going to a new tab rather than navigating
 * the PWA away.
 */
export function MarkdownLink({ node: _node, href, children, ...props }: ComponentProps<'a'> & ExtraProps) {
  const { cwd, onOpenFile } = useContext(ImageScope)
  const open = onOpenFile
  if (open && typeof href === 'string') {
    const ref = parseFileRef(href, cwd)
    if (ref) {
      return (
        <a
          {...props}
          href={href}
          onClick={(event) => {
            event.preventDefault()
            open(ref)
          }}
        >
          <InsideLink.Provider value>{children}</InsideLink.Provider>
        </a>
      )
    }
  }
  return (
    <>
      <a {...props} href={href} target="_blank" rel="noreferrer noopener">
        <InsideLink.Provider value>{children}</InsideLink.Provider>
      </a>
      {href && previewTarget(href) && <ServiceLink href={href} />}
    </>
  )
}

export const MARKDOWN_COMPONENTS: Components = {
  ...codeComponents,
  img: MarkdownImage,
  p: MarkdownParagraph,
  a: MarkdownLink,
}

// Convert only bare HTML breaks inside GFM cells. Escaped text, inline code
// and arbitrary HTML must retain react-markdown's default safe handling.
function tableBreaks() {
  function visit(node: Nodes, inCell = false) {
    if (!('children' in node)) return
    for (const [index, child] of node.children.entries()) {
      if (inCell && child.type === 'html' && /^<br\s*\/?>$/i.test(child.value)) {
        node.children[index] = { type: 'break' }
      } else if (inCell || ['table', 'tableRow', 'tableCell', 'list', 'listItem', 'blockquote'].includes(child.type)) {
        visit(child, inCell || child.type === 'tableCell')
      }
    }
  }
  return (tree: Root) => visit(tree)
}

const SCROLLABLE_TABLE_PLUGINS = [remarkGfm, tableBreaks]
const SCROLLABLE_TABLE_COMPONENTS: Components = {
  ...MARKDOWN_COMPONENTS,
  table: ({ children }) => (
    <div className="md-table-scroll">
      <table>{children}</table>
    </div>
  ),
}

/**
 * The document's YAML header, drawn as a table above the body. A bare
 * `<pre>` would be more faithful, but on a phone the header is what tells you
 * whether a SKILL.md is worth reading — the keys want to line up, not scroll.
 */
function Frontmatter({ entries }: { entries: FrontmatterEntry[] }) {
  return (
    <dl className="my-1 overflow-hidden rounded-xl border border-border bg-card font-mono text-[12px]">
      {entries.map((entry) => (
        <div key={entry.key} className="flex gap-3 border-b border-border px-3 py-1.5 last:border-b-0">
          <dt className="w-24 shrink-0 truncate text-muted-foreground">{entry.key}</dt>
          <dd className="min-w-0 flex-1 break-words text-foreground/90">
            {Array.isArray(entry.value) ? (
              entry.value.map((item) => (
                <span
                  key={`${entry.key}:${item}`}
                  className="mr-1 inline-block rounded-md bg-raised px-1.5 py-0.5 last:mr-0"
                >
                  {item}
                </span>
              ))
            ) : (
              <span className="whitespace-pre-wrap">{entry.value || '—'}</span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  )
}

export type { MarkdownProps }

/**
 * Memoized on `text` so a long transcript does not re-parse every message on
 * each animation frame while one message is still streaming.
 */
function ServiceLink({ href }: { href: string }) {
  const context = useContext(PreviewContext)
  const runnerId = useRunnerId()
  const open = useWorkbenchStore((s) => s.openPreviewTab)
  const target = previewTarget(href)
  const port = target?.port
  useEffect(() => {
    if (context && port) rememberService(runnerId, context, port)
  }, [runnerId, context, port])
  if (!context || !target) return null
  return (
    <button
      type="button"
      className="ml-2 inline-flex min-h-11 items-center rounded-md border border-border bg-secondary px-2 text-xs font-medium md:min-h-7"
      onClick={() => {
        const address = previewAddress(target) + target.path
        if (context.mobile) openMobilePreview(runnerId, address, context)
        else open({ runnerId, target: address, cwd: context.cwd, threadId: context.threadId }, { inSecondary: true })
      }}
    >
      在执行机预览
    </button>
  )
}

const Markdown = memo(
  function Markdown({ text, cwd, onOpenFile, scrollableTables }: MarkdownProps & { scrollableTables?: boolean }) {
    /* Only a real header is split off; `splitFrontmatter` returns null for an
       opening `---` that turns out to be a horizontal rule. */
    const doc = splitFrontmatter(text)
    const scopeValue = useMemo(() => ({ cwd, onOpenFile }), [cwd, onOpenFile])
    /* react-markdown blanks any destination whose first colon comes before its
       first slash unless the scheme is http/https/irc/mailto/xmpp — and
       `D:/code/x.md` has no scheme at all, so it arrived here as `href=""` and
       the reference was unreachable even before the browser resolved it.
       `/D:/…` slipped past that test only by accident of the leading slash. Our
       own classification decides: a file reference keeps its text for the
       custom renderer, and everything else goes through the default transform. */
    const urlTransform = useCallback(
      (url: string, key: string) => {
        if (/^sandbox:/i.test(url) && (key !== 'href' || !onOpenFile)) return undefined
        return parseFileRef(url, cwd) ? url : defaultUrlTransform(url)
      },
      [cwd, onOpenFile],
    )
    return (
      <div className="md">
        {doc && (doc.meta ? <Frontmatter entries={doc.meta} /> : <CodeBlock language="yaml" code={doc.raw} />)}
        <ImageScope.Provider value={scopeValue}>
          <ReactMarkdown
            remarkPlugins={scrollableTables ? SCROLLABLE_TABLE_PLUGINS : REMARK_PLUGINS}
            urlTransform={urlTransform}
            components={scrollableTables ? SCROLLABLE_TABLE_COMPONENTS : MARKDOWN_COMPONENTS}
          >
            {doc ? doc.body : text}
          </ReactMarkdown>
        </ImageScope.Provider>
      </div>
    )
  },
  (prev, next) =>
    prev.text === next.text &&
    prev.cwd === next.cwd &&
    prev.onOpenFile === next.onOpenFile &&
    prev.scrollableTables === next.scrollableTables,
)

export default Markdown
