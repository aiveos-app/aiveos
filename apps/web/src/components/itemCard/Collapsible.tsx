import { useState, type ReactNode } from 'react'
import type { ItemStatus } from '@aiveos/protocol'
import { ChevronRight } from 'lucide-react'
import type { MarkdownProps } from '../Markdown'
import type { ToolItem } from '../../lib/agyToolCards'

const statusDot: Record<ItemStatus, string> = {
  running: 'bg-warning animate-pulse',
  done: 'bg-success',
  failed: 'bg-destructive',
  declined: 'bg-muted-foreground',
}

export function StatusDot({ status }: { status: ItemStatus }) {
  return <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${statusDot[status]}`} />
}

/**
 * Everything a message body needs beyond its text: the session cwd (what its
 * relative links are relative to) and where a file reference should open.
 */
export type LinkContext = Pick<MarkdownProps, 'cwd' | 'onOpenFile'> & {
  onOpenArtifact?: (artifact: { id: string; title: string }) => void
}

export function Collapsible({
  title,
  subtitle,
  meta,
  status,
  defaultOpen = false,
  desktop = false,
  monospace = false,
  autoCollapse = false,
  wrapTitle = false,
  children,
}: {
  title: string
  subtitle?: string
  meta?: string
  status?: ItemStatus
  defaultOpen?: boolean
  desktop?: boolean
  monospace?: boolean
  autoCollapse?: boolean
  wrapTitle?: boolean
  children?: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  const [autoOpen, setAutoOpen] = useState(false)
  const failed = status === 'failed'
  const hasDetails = Boolean(children)
  const Header = hasDetails ? 'button' : 'div'
  const expanded = hasDetails && (autoCollapse ? autoOpen : open)
  const stacked = !desktop || monospace || meta !== undefined
  if (autoCollapse) {
    const summaryMeta =
      meta || (status === 'running' ? '进行中' : failed ? '失败' : status === 'declined' ? '已取消' : undefined)
    return (
      <div
        className={`min-w-0 overflow-hidden rounded-md border ${failed ? 'border-destructive/45 bg-destructive/5' : 'border-border/70 bg-card/35'}`}
      >
        <Header
          type={hasDetails ? 'button' : undefined}
          aria-expanded={hasDetails ? expanded : undefined}
          onClick={hasDetails ? () => setAutoOpen((value) => !value) : undefined}
          className={`flex min-h-8 w-full min-w-0 items-center gap-2 px-2.5 py-1 text-left ${hasDetails ? 'hover:bg-secondary/60' : ''}`}
        >
          {status && <StatusDot status={status} />}
          <span
            title={title}
            className={`min-w-0 text-xs font-medium ${wrapTitle ? 'wrap-anywhere leading-4 tabular-nums' : 'truncate'} ${subtitle ? 'shrink-0 max-w-[45%]' : 'flex-1'} ${failed ? 'text-destructive' : status === 'running' ? 'aive-text-shimmer' : 'text-foreground/85'}`}
          >
            {title}
          </span>
          {subtitle && (
            <span
              className={`min-w-0 flex-1 truncate text-[11px] text-muted-foreground ${monospace ? 'font-mono' : ''}`}
              title={subtitle}
            >
              {subtitle}
            </span>
          )}
          {summaryMeta && (
            <span
              className="max-w-[55%] shrink-0 truncate text-[11px] tabular-nums text-muted-foreground"
              title={summaryMeta}
            >
              {summaryMeta}
            </span>
          )}
          {hasDetails && (
            <ChevronRight
              aria-hidden="true"
              className={`size-3.5 shrink-0 text-muted-foreground transition-transform ${expanded ? 'rotate-90' : ''}`}
            />
          )}
        </Header>
        {expanded && <div className="border-t border-border bg-secondary/55">{children}</div>}
      </div>
    )
  }
  return (
    <div
      className={
        desktop
          ? 'overflow-hidden rounded-lg border border-border bg-card/50'
          : 'overflow-hidden rounded-xl border border-border bg-card shadow-sm'
      }
    >
      <Header
        type={hasDetails ? 'button' : undefined}
        aria-expanded={hasDetails ? expanded : undefined}
        onClick={hasDetails ? () => setOpen((v) => !v) : undefined}
        className={`flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left ${desktop ? 'workbench-tool-header min-h-11' : 'min-h-11'} ${hasDetails ? (desktop ? 'active:bg-secondary hover:bg-secondary/70' : 'tap active:bg-secondary') : ''}`}
      >
        <div className={`flex min-w-0 flex-1 ${stacked ? 'flex-col gap-1' : 'items-center gap-3'}`}>
          <div
            className={`flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 ${stacked ? '' : 'max-w-[60%] shrink-0'}`}
          >
            <div className="flex min-w-0 max-w-full items-center gap-2">
              {status && <StatusDot status={status} />}
              <span
                className={`min-w-0 wrap-anywhere text-sm font-medium leading-5 ${status === 'running' ? 'aive-text-shimmer' : 'text-foreground'}`}
                title={title}
              >
                {title}
              </span>
            </div>
            {meta && (
              <span className="min-w-0 wrap-anywhere text-xs leading-5 tabular-nums text-muted-foreground">{meta}</span>
            )}
          </div>
          {subtitle && (
            <span
              className={`block min-w-0 truncate text-xs leading-5 text-muted-foreground ${stacked && status ? 'pl-4' : ''} ${monospace ? 'font-mono' : ''}`}
              title={subtitle}
            >
              {subtitle}
            </span>
          )}
        </div>
        {hasDetails && (
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 ${expanded ? 'rotate-90' : ''}`}
          >
            <path d="M9 6l6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </Header>
      {expanded && <div className="border-t border-border bg-secondary">{children}</div>}
    </div>
  )
}

export function Pre({ text }: { text: string }) {
  if (!text.trim()) return <div className="px-3.5 py-2.5 text-[12px] text-muted-foreground/70">（无输出）</div>
  return (
    <pre className="scroll-x max-h-80 px-3.5 py-2.5 font-mono text-[12px] leading-relaxed whitespace-pre text-foreground/90">
      {text}
    </pre>
  )
}

/** Tool input is JSON-decoded already; a bare string should not get quotes. */
export function show(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2) ?? String(value)
  } catch {
    return String(value)
  }
}

export function ToolSection({ label, text }: { label: string; text: string }) {
  return (
    <div>
      <div className="px-3.5 pt-2.5 text-xs font-medium text-muted-foreground">{label}</div>
      <Pre text={text} />
    </div>
  )
}

export function ToolDetails({ item }: { item: ToolItem }) {
  if (item.input === undefined && !item.output && !item.error) return <Pre text="" />
  return (
    <div className="divide-y divide-border">
      {item.input !== undefined && <ToolSection label="参数" text={show(item.input)} />}
      {item.output && <ToolSection label="输出" text={item.output} />}
      {item.error && <ToolSection label="错误" text={item.error} />}
    </div>
  )
}
