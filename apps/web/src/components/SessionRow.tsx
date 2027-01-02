import type { SessionStatus, SessionSummary } from '@aiveos/protocol'
import { Ellipsis, Pin } from 'lucide-react'
import { memo } from 'react'
import { relativeTime } from '../lib/format'
import { useRunnerId } from '../lib/runnerScope'
import { useSessionUnread } from '../lib/sessionUnread'
import HighlightText from './HighlightText'
import ProviderIcon from './ProviderIcon'
import { SessionMark } from './SessionColors'
import SwipeableSessionRow from './SwipeableSessionRow'

const STATUS: Record<Exclude<SessionStatus, 'idle'>, { label: string; pill: string; dot: string }> = {
  working: { label: '执行中', pill: 'bg-success/12 text-success', dot: 'bg-success' },
  waitingApproval: { label: '等待授权', pill: 'bg-warning/15 text-warning', dot: 'bg-warning' },
  waitingInput: { label: '等待输入', pill: 'bg-warning/15 text-warning', dot: 'bg-warning' },
  error: { label: '出错', pill: 'bg-destructive/15 text-destructive', dot: 'bg-destructive' },
}

function StatusPill({
  label,
  pill,
  dot,
  pulse = false,
}: {
  label: string
  pill: string
  dot: string
  pulse?: boolean
}) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${pill}`}
    >
      <span
        aria-hidden="true"
        className={`size-1.5 shrink-0 rounded-full ${dot} ${pulse ? 'motion-safe:animate-pulse' : ''}`}
      />
      {label}
    </span>
  )
}

export default memo(function SessionRow({
  session,
  providerName,
  showProviderName = true,
  highlightQuery = '',
  onOpen,
  onActions,
  onQuickPin,
  onQuickArchive,
  onQuickDelete,
}: {
  session: SessionSummary
  providerName: string
  showProviderName?: boolean
  highlightQuery?: string
  onOpen: (session: SessionSummary) => void
  onActions: (session: SessionSummary) => void
  onQuickPin?: (session: SessionSummary) => void
  onQuickArchive?: (session: SessionSummary) => void
  onQuickDelete?: (session: SessionSummary) => void
}) {
  const runnerId = useRunnerId()
  const unread = useSessionUnread(runnerId, session.id)
  const directory = session.cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? session.cwd
  const status = session.status === 'idle' ? undefined : STATUS[session.status]
  const showUnread = unread && !status
  const needsAttention = session.needsAttention || ['waitingApproval', 'waitingInput', 'error'].includes(session.status)
  const titleText = session.title || '未命名会话'
  const previewText = session.preview?.trim()
  const showPreview = Boolean(previewText && previewText !== titleText.trim())

  return (
    // data-session-id is how the list remembers the row the user was looking at.
    <li
      data-session-id={session.id}
      className="relative [content-visibility:auto] [contain-intrinsic-size:auto_92px]"
      onContextMenu={(event) => {
        event.preventDefault()
        onActions(session)
      }}
    >
      <SwipeableSessionRow
        pinned={session.pinned === true}
        archived={session.archived === true}
        canDelete={session.canDelete !== false}
        onPin={onQuickPin ? () => onQuickPin(session) : undefined}
        onArchive={onQuickArchive ? () => onQuickArchive(session) : undefined}
        onDelete={onQuickDelete ? () => onQuickDelete(session) : undefined}
        onLongPress={() => onActions(session)}
      >
        <div
          className={`relative transition-[background-color,transform] duration-100 ${
            needsAttention ? 'bg-warning/[0.035]' : ''
          }`}
        >
          <SessionMark id={session.id} />
          {needsAttention && (
            <span
              aria-hidden="true"
              className={`pointer-events-none absolute inset-y-2.5 left-0 w-[3px] rounded-r-full ${
                session.status === 'error' ? 'bg-destructive/80' : 'bg-warning/80'
              }`}
            />
          )}

          <button
            type="button"
            onClick={() => onOpen(session)}
            className="block w-full cursor-pointer px-4 py-3 text-left transition-[background-color,transform] duration-100 active:scale-[0.992] active:bg-card/85 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          >
            {/* L1: Status / Unread dot + Crisp single-line title + Flush-right timestamp */}
            <div className="flex items-center gap-2">
              <div
                className="flex min-w-0 flex-1 items-center gap-2 text-[15px] font-semibold leading-5 text-foreground"
                title={showUnread ? `${titleText} · 未读` : titleText}
              >
                {showUnread && (
                  <span
                    aria-hidden="true"
                    className="size-2 shrink-0 rounded-full bg-unread shadow-[0_0_8px_var(--unread)]"
                  />
                )}
                {!showUnread && status && (
                  <span
                    aria-hidden="true"
                    className={`size-2 shrink-0 rounded-full ${status.dot} ${
                      session.status === 'working' ? 'motion-safe:animate-pulse' : ''
                    }`}
                  />
                )}
                {session.pinned && !showUnread && !status && (
                  <Pin aria-hidden="true" className="size-3.5 shrink-0 text-amber-400/80" strokeWidth={2} />
                )}
                <span className="min-w-0 flex-1 truncate">
                  <HighlightText text={titleText} query={highlightQuery} />
                </span>
              </div>
              <span className="shrink-0 text-[11px] font-normal tabular-nums text-muted-foreground/80">
                {relativeTime(session.updatedAt)}
              </span>
            </div>

            {/* L2: Secondary preview line (suppressed when identical to title) */}
            {showPreview && previewText && (
              <div className="mt-1 line-clamp-1 text-[13px] leading-[1.4] text-muted-foreground/75">
                <HighlightText text={previewText} query={highlightQuery} />
              </div>
            )}

            {/* L3: Low-noise metadata pills (reserve right padding for the subtle overflow button) */}
            <div className="mt-2 flex min-w-0 items-center gap-1.5 overflow-hidden pr-8">
              <span
                className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground/85"
                title={providerName}
              >
                <ProviderIcon provider={session.provider} className="size-3.5" />
                {showProviderName && <span>{providerName}</span>}
              </span>

              {directory && (
                <span className="min-w-0 max-w-[160px] truncate rounded-md bg-secondary/75 px-1.5 py-0.5 text-[11px] font-medium text-foreground/80">
                  <HighlightText text={directory} query={highlightQuery} />
                </span>
              )}

              {status && <StatusPill {...status} pulse={session.status === 'working'} />}
              {showUnread && <StatusPill label="未读" pill="bg-unread/14 text-unread" dot="bg-unread" />}
              {session.needsAttention && session.status !== 'waitingApproval' && session.status !== 'waitingInput' && (
                <StatusPill label="等待你" pill="bg-warning/15 text-warning" dot="bg-warning" />
              )}
            </div>
          </button>

          <button
            type="button"
            onClick={() => onActions(session)}
            className="absolute right-2.5 bottom-2 flex size-8 items-center justify-center rounded-lg text-muted-foreground/50 transition-colors hover:bg-secondary/70 hover:text-foreground active:bg-secondary active:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            aria-label="更多操作"
            title={`${titleText} · 更多操作`}
          >
            <Ellipsis aria-hidden="true" className="size-4" />
          </button>
        </div>
      </SwipeableSessionRow>
    </li>
  )
})
