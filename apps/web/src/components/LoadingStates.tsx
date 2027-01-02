import { useEffect, useState } from 'react'

/**
 * Delays showing a loading skeleton so sub-140ms local responses render
 * directly without flashing an intermediate frame.
 */
function useDelayedVisible(delayMs: number): boolean {
  const [shown, setShown] = useState(delayMs <= 0)
  useEffect(() => {
    if (delayMs <= 0) {
      setShown(true)
      return
    }
    const timer = window.setTimeout(() => setShown(true), delayMs)
    return () => window.clearTimeout(timer)
  }, [delayMs])
  return shown
}

/**
 * Full-screen or container boot splash: breathing brand mark + sleek
 * indeterminate light bar + stage label.
 */
export function AppBootSplash({
  full = false,
  label = '正在准备运行环境…',
  delayMs = 120,
}: {
  full?: boolean
  label?: string
  delayMs?: number
}) {
  const shown = useDelayedVisible(delayMs)
  return (
    <div
      role="status"
      aria-label={label}
      className={`${full ? 'app-height' : 'h-full'} flex flex-col items-center justify-center px-6 select-none`}
    >
      {shown && (
        <div className="flex flex-col items-center gap-4">
          <div className="relative flex items-center justify-center">
            <span
              aria-hidden="true"
              className="aive-brand-aura pointer-events-none absolute -inset-3 rounded-3xl bg-primary/20 blur-xl"
            />
            <img
              src="/icon-192.png"
              alt=""
              width={48}
              height={48}
              className="aive-brand-breathe relative size-12 rounded-2xl border border-border/80 shadow-lg"
            />
          </div>
          <div className="aive-progress-track h-[2px] w-36 rounded-full" aria-hidden="true">
            <div className="aive-progress-bar rounded-full" />
          </div>
          <span className="aive-text-shimmer text-xs font-medium tracking-wide">{label}</span>
        </div>
      )}
    </div>
  )
}

const CODE_LINES = [
  { id: 'c1', indent: 0, width: '34%' },
  { id: 'c2', indent: 0, width: '58%' },
  { id: 'c3', indent: 1, width: '72%' },
  { id: 'c4', indent: 1, width: '48%' },
  { id: 'c5', indent: 2, width: '64%' },
  { id: 'c6', indent: 2, width: '42%' },
  { id: 'c7', indent: 1, width: '24%' },
  { id: 'c8', indent: 0, width: '52%' },
  { id: 'c9', indent: 1, width: '68%' },
  { id: 'c10', indent: 1, width: '38%' },
] as const

/**
 * Split-pane & file content loading state: top 2px sweeping progress bar +
 * staggered code-line or panel shimmer skeletons.
 */
export function PaneLoadingBar({
  variant = 'generic',
  label = '加载中…',
  delayMs = 140,
}: {
  variant?: 'code' | 'generic'
  label?: string
  delayMs?: number
}) {
  const shown = useDelayedVisible(delayMs)
  return (
    <div role="status" aria-label={label} className="relative flex h-full min-h-[140px] flex-col overflow-hidden">
      <div className="aive-progress-track h-[2px] w-full shrink-0" aria-hidden="true">
        {shown && <div className="aive-progress-bar" />}
      </div>
      {shown &&
        (variant === 'code' ? (
          <div className="flex-1 space-y-2.5 px-5 py-5" aria-hidden="true">
            {CODE_LINES.map((line) => (
              <div key={line.id} className="flex items-center gap-4">
                <span className="aive-shimmer h-3 w-6 shrink-0 rounded-sm opacity-50" />
                <span
                  className="aive-shimmer h-3 rounded-sm"
                  style={{ width: line.width, marginLeft: `${line.indent * 18}px` }}
                />
              </div>
            ))}
          </div>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6">
            <div className="w-full max-w-xs space-y-2.5" aria-hidden="true">
              <div className="aive-shimmer h-3 w-2/5 rounded-md" />
              <div className="aive-shimmer h-3 w-4/5 rounded-md" />
              <div className="aive-shimmer h-3 w-3/5 rounded-md" />
            </div>
            <span className="sr-only">{label}</span>
          </div>
        ))}
    </div>
  )
}

/**
 * Transcript loading skeleton: top 2px progress bar + alternating user &
 * assistant message shimmer placeholders.
 */
export function ChatSkeleton({ embedded = false, delayMs = 140 }: { embedded?: boolean; delayMs?: number }) {
  const shown = useDelayedVisible(delayMs)
  return (
    <div role="status" aria-label="正在加载会话记录…" className="relative flex h-full flex-col overflow-hidden">
      <div className="aive-progress-track h-[2px] w-full shrink-0" aria-hidden="true">
        {shown && <div className="aive-progress-bar" />}
      </div>
      {shown && (
        <div
          aria-hidden="true"
          className={`mx-auto flex w-full flex-1 flex-col gap-5 overflow-hidden py-6 ${
            embedded ? 'max-w-3xl px-5 lg:px-6' : 'max-w-xl px-4'
          }`}
        >
          {/* User bubble */}
          <div className="flex justify-end">
            <div className="aive-shimmer h-10 w-[56%] max-w-xs rounded-2xl rounded-tr-xs" />
          </div>
          {/* Assistant reply block */}
          <div className="space-y-2.5 pr-8">
            <div className="aive-shimmer h-8 w-52 rounded-lg" />
            <div className="aive-shimmer h-3.5 w-[92%] rounded-md" />
            <div className="aive-shimmer h-3.5 w-[78%] rounded-md" />
            <div className="aive-shimmer h-3.5 w-[64%] rounded-md" />
          </div>
          {/* Second user bubble */}
          <div className="flex justify-end">
            <div className="aive-shimmer h-9 w-[42%] max-w-[220px] rounded-2xl rounded-tr-xs" />
          </div>
          {/* Second assistant reply block */}
          <div className="space-y-2.5 pr-8">
            <div className="aive-shimmer h-3.5 w-[86%] rounded-md" />
            <div className="aive-shimmer h-3.5 w-[70%] rounded-md" />
          </div>
        </div>
      )}
    </div>
  )
}

const SESSION_ROWS = [
  { id: 's1', titleW: '68%', metaW: '42%' },
  { id: 's2', titleW: '54%', metaW: '36%' },
  { id: 's3', titleW: '76%', metaW: '48%' },
  { id: 's4', titleW: '62%', metaW: '34%' },
  { id: 's5', titleW: '72%', metaW: '44%' },
  { id: 's6', titleW: '58%', metaW: '38%' },
] as const

/**
 * Session & Bot list shimmer rows.
 */
export function SessionListSkeleton({
  rows = 5,
  compact = false,
  delayMs = 140,
}: {
  rows?: number
  compact?: boolean
  delayMs?: number
}) {
  const shown = useDelayedVisible(delayMs)
  if (!shown) {
    return <div role="status" aria-label="正在加载列表…" className={compact ? 'py-6' : 'py-12'} />
  }
  return (
    <div
      role="status"
      aria-label="正在加载列表…"
      className={compact ? 'space-y-1.5 px-2 py-2' : 'divide-y divide-border/40 px-4 py-1'}
    >
      {SESSION_ROWS.slice(0, rows).map((row) =>
        compact ? (
          <div key={row.id} aria-hidden="true" className="flex items-center gap-2.5 rounded-lg px-2 py-2">
            <span className="aive-shimmer size-6 shrink-0 rounded-md" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="aive-shimmer h-3 rounded" style={{ width: row.titleW }} />
              <div className="aive-shimmer h-2.5 rounded opacity-70" style={{ width: row.metaW }} />
            </div>
          </div>
        ) : (
          <div key={row.id} aria-hidden="true" className="space-y-2 py-3.5">
            <div className="flex items-center justify-between gap-4">
              <div className="aive-shimmer h-4 rounded-md" style={{ width: row.titleW }} />
              <div className="aive-shimmer h-3 w-10 shrink-0 rounded opacity-60" />
            </div>
            <div className="aive-shimmer h-3.5 w-4/5 rounded opacity-70" />
            <div className="flex items-center gap-2 pt-0.5">
              <div className="aive-shimmer size-3.5 rounded-full opacity-75" />
              <div className="aive-shimmer h-4 rounded-md opacity-70" style={{ width: row.metaW }} />
            </div>
          </div>
        ),
      )}
    </div>
  )
}

const TREE_ROWS = [
  { id: 't1', indent: 0, width: '48%' },
  { id: 't2', indent: 1, width: '62%' },
  { id: 't3', indent: 1, width: '44%' },
  { id: 't4', indent: 0, width: '56%' },
  { id: 't5', indent: 1, width: '70%' },
  { id: 't6', indent: 1, width: '38%' },
  { id: 't7', indent: 0, width: '52%' },
] as const

/**
 * Directory tree shimmer rows (full list for workspace root, compact inline
 * wave dots when expanding a subfolder).
 */
export function FileTreeSkeleton({ root = false, delayMs = 140 }: { root?: boolean; delayMs?: number }) {
  const shown = useDelayedVisible(delayMs)
  if (!root) {
    return (
      <span role="status" aria-label="正在读取目录…" className="inline-flex items-center gap-1.5 text-muted-foreground">
        {shown && (
          <>
            <span className="aive-dots" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            <span className="aive-text-shimmer text-[11px]">读取目录</span>
          </>
        )}
      </span>
    )
  }
  if (!shown) {
    return <div role="status" aria-label="正在读取工作区…" className="py-6" />
  }
  return (
    <div role="status" aria-label="正在读取工作区…" className="space-y-2 px-3 py-3">
      {TREE_ROWS.map((row) => (
        <div
          key={row.id}
          aria-hidden="true"
          className="flex items-center gap-2"
          style={{ paddingLeft: `${row.indent * 14}px` }}
        >
          <span className="aive-shimmer size-3.5 shrink-0 rounded-sm opacity-75" />
          <span className="aive-shimmer h-3 rounded-sm" style={{ width: row.width }} />
        </div>
      ))}
    </div>
  )
}

/**
 * Live AI execution / thinking indicator: 3-dot staggered wave + specular
 * text shimmer (Claude / Cursor style).
 */
export function ThinkingIndicator({
  label,
  prefix,
  compact = false,
}: {
  label: string
  prefix?: string
  compact?: boolean
}) {
  return (
    <div
      role="status"
      className={`inline-flex items-center gap-2 text-muted-foreground ${compact ? 'text-[11px]' : 'text-xs'}`}
    >
      <span className="aive-dots text-primary/80" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      <span className="flex min-w-0 items-center gap-1.5">
        {prefix && <span className="shrink-0 text-muted-foreground/80">{prefix} ·</span>}
        <span className="aive-text-shimmer font-medium">{label}</span>
      </span>
    </div>
  )
}
