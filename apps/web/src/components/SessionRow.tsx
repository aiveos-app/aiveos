import { SessionMark } from './SessionColors'
import { memo } from 'react'
import type { SessionStatus, SessionSummary } from '@aiveos/protocol'
import { relativeTime } from '../lib/format'
import { useRunnerId } from '../lib/runnerScope'
import { useSessionUnread } from '../lib/sessionUnread'
import ProviderIcon from './ProviderIcon'

const STATUS: Record<Exclude<SessionStatus, 'idle'>, { label: string; tone: string }> = {
  working: { label: '执行中', tone: 'text-success' },
  waitingApproval: { label: '等待授权', tone: 'text-warning' },
  waitingInput: { label: '等待输入', tone: 'text-warning' },
  error: { label: '出错', tone: 'text-destructive' },
}

function StatusLabel({ label, tone, pulse = false }: { label: string; tone: string; pulse?: boolean }) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap ${tone}`}>
      <span
        aria-hidden="true"
        className={`size-1.5 shrink-0 rounded-full bg-current ${pulse ? 'motion-safe:animate-pulse' : ''}`}
      />
      {label}
    </span>
  )
}

export default memo(function SessionRow({
  session,
  providerName,
  onOpen,
  onActions,
}: {
  session: SessionSummary
  providerName: string
  onOpen: (session: SessionSummary) => void
  onActions: (session: SessionSummary) => void
}) {
  const runnerId = useRunnerId()
  const unread = useSessionUnread(runnerId, session.id)
  const directory = session.cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? session.cwd
  const status = session.status === 'idle' ? undefined : STATUS[session.status]
  const showUnread = unread && !status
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
      <SessionMark id={session.id} />
      <div className="flex items-stretch">
        <button
          type="button"
          onClick={() => onOpen(session)}
          className="min-w-0 flex-1 px-4 py-3.5 text-left active:bg-card transition-colors"
        >
          <div className="flex items-start gap-2">
            <span
              className="flex min-w-0 flex-1 items-start gap-2 text-base font-semibold leading-6 text-foreground"
              title={showUnread ? `${session.title || '未命名会话'} · 未读` : session.title || '未命名会话'}
            >
              {showUnread && <span aria-hidden="true" className="mt-2 size-2 shrink-0 rounded-full bg-primary" />}
              <span className="min-w-0 flex-1 line-clamp-2">{session.title || '未命名会话'}</span>
            </span>
            <span className="shrink-0 pt-0.5 text-[11px] tabular-nums text-muted-foreground">
              {relativeTime(session.updatedAt)}
            </span>
          </div>

          {session.preview && (
            <div className="mt-1 line-clamp-2 text-[14px] leading-relaxed text-muted-foreground">{session.preview}</div>
          )}

          <div className="mt-2 flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
            <span className="inline-flex shrink-0 items-center gap-1.5">
              <ProviderIcon provider={session.provider} />
              {providerName}
            </span>
            {status && <StatusLabel {...status} pulse={session.status === 'working'} />}
            {showUnread && <StatusLabel label="未读" tone="text-primary" />}
            {session.needsAttention && session.status !== 'waitingApproval' && session.status !== 'waitingInput' && (
              <StatusLabel label="等待你" tone="text-warning" />
            )}
            {directory && <span className="min-w-0 truncate">· {directory}</span>}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onActions(session)}
          className="tap w-11 shrink-0 text-muted-foreground active:bg-card"
          aria-label="更多操作"
          title={`${session.title || '未命名会话'} · 更多操作`}
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor" className="mx-auto h-5 w-5">
            <circle cx="12" cy="5" r="1.6" />
            <circle cx="12" cy="12" r="1.6" />
            <circle cx="12" cy="19" r="1.6" />
          </svg>
        </button>
      </div>
    </li>
  )
})
