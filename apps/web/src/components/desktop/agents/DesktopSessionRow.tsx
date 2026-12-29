import { memo } from 'react'
import { Columns2, Ellipsis, Pin } from 'lucide-react'
import type { SessionSummary } from '@aiveos/protocol'
import { sidebarSessionTitle } from '../../../lib/desktopSessions'
import { relativeTime } from '../../../lib/format'
import { useSessionUnread } from '../../../lib/sessionUnread'
import ProviderIcon from '../../ProviderIcon'
import { SessionMark } from '../../SessionColors'
import { MemoCountBadge } from '../../memos/memoUiUtils'
import { DesktopSessionMenu, useDesktopSessionActions } from '../DesktopSessionActions'
import { AGENT_ROW_ACTION, PROVIDER_NAMES, SESSION_STATUS } from './agentSidebarUtils'

export const DesktopSessionRow = memo(function DesktopSessionRow({
  revealRef,
  scope,
  session,
  selected,
  secondary,
  onSelectSession,
}: {
  scope: string
  session: SessionSummary
  selected: boolean
  revealRef?: React.Ref<HTMLButtonElement>
  secondary: boolean
  onSelectSession: (session: SessionSummary, scope: string) => void
}) {
  const actions = useDesktopSessionActions()
  const unread = useSessionUnread(scope, session.id)
  const showUnreadDot = unread && session.status === 'idle'
  const title = session.title || '未命名会话'
  const status = SESSION_STATUS[session.status]
  const statusLabel = showUnreadDot ? '未读' : status.label
  const time = relativeTime(session.updatedAt)
  const providerName = PROVIDER_NAMES[session.provider] ?? session.provider
  return (
    <DesktopSessionMenu
      session={session}
      scope={scope}
      trigger={
        <li
          className={`group relative flex items-center rounded-md transition-colors [content-visibility:auto] [contain-intrinsic-size:auto_54px] ${
            selected
              ? 'workbench-tree-current text-foreground'
              : secondary
                ? 'workbench-tree-secondary text-foreground/95'
                : 'text-foreground/75 hover:bg-secondary/55 hover:text-foreground'
          }`}
        >
          <SessionMark id={session.id} scope={scope} edge={selected ? 'right' : 'left'} />
          <button
            type="button"
            ref={revealRef}
            aria-current={selected || undefined}
            title={showUnreadDot ? `${title} · 未读` : title}
            onClick={() => onSelectSession(session, scope)}
            className="flex min-w-0 flex-1 items-start gap-1.5 rounded-md px-1.5 py-1.5 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
          >
            <span
              className="relative flex size-5 shrink-0 items-center justify-center rounded bg-secondary/50"
              title={`${providerName} · ${statusLabel}`}
            >
              <ProviderIcon provider={session.provider} className="size-4" />
              <span className="sr-only">
                {providerName} · {statusLabel}
              </span>
              {session.status !== 'idle' ? (
                <span
                  className={`absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-card ${status.color}`}
                />
              ) : showUnreadDot ? (
                <span className="absolute -right-0.5 -bottom-0.5 size-2 rounded-full bg-unread ring-2 ring-card" />
              ) : null}
            </span>
            <span className="min-w-0 flex-1">
              <span
                className={`line-clamp-2 text-[12.5px] leading-4 break-words ${
                  selected || showUnreadDot ? 'font-semibold text-foreground' : 'font-medium'
                }`}
              >
                {sidebarSessionTitle(session)}
              </span>
              <span className="mt-0.5 flex min-h-5 items-center gap-1.5 pr-12 text-[10px] leading-3.5 text-muted-foreground">
                {session.pinned && <Pin className="size-3 shrink-0" strokeWidth={1.6} aria-label="已置顶" />}
                {showUnreadDot && <span className="shrink-0 font-medium text-unread">未读</span>}
                <MemoCountBadge target={{ type: 'session', runnerId: scope, sessionId: session.id }} label={title} />
                {time && <span className="truncate">{time}</span>}
              </span>
            </span>
          </button>
          <div
            className={`absolute right-1 bottom-1 flex items-center gap-0.5 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 ${selected || secondary ? 'opacity-100' : 'opacity-0'}`}
          >
            <button
              type="button"
              title={actions.canSplit ? '分屏打开' : '已达到四分屏上限'}
              aria-label={`分屏打开 ${title}`}
              disabled={!actions.canSplit}
              onClick={() => actions.split(session, scope)}
              className={`${AGENT_ROW_ACTION} disabled:opacity-30`}
            >
              <Columns2 className="size-3" strokeWidth={1.7} />
            </button>
            <button
              type="button"
              title="更多操作"
              aria-label={`${title} 的更多操作`}
              aria-haspopup="dialog"
              onClick={() => actions.open({ scope, session })}
              className={AGENT_ROW_ACTION}
            >
              <Ellipsis className="size-3.5" strokeWidth={1.7} />
            </button>
          </div>
        </li>
      }
    />
  )
})
