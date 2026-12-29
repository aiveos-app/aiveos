import { SessionMark } from '../SessionColors'
import { Folder, Pin } from 'lucide-react'
import type { SessionSummary } from '@aiveos/protocol'
import { sessionBaseDir, sidebarSessionTitle } from '../../lib/desktopSessions'
import { relativeTime } from '../../lib/format'
import { useSessionUnread } from '../../lib/sessionUnread'
import ProviderIcon from '../ProviderIcon'
import { DesktopSessionMenu } from './DesktopSessionActions'

export default function CompactSessionRow({
  session,
  scope,
  selected,
  secondary = false,
  runnerName,
  showDirectory,
  onSelect,
}: {
  session: SessionSummary
  scope: string
  selected: boolean
  secondary?: boolean
  runnerName?: string
  showDirectory?: boolean
  onSelect: () => void
}) {
  const directory = showDirectory ? sessionBaseDir(session.cwd) : undefined
  const unread = useSessionUnread(scope, session.id)
  const showUnread = unread && session.status === 'idle'
  return (
    <li>
      <DesktopSessionMenu
        showReveal
        session={session}
        scope={scope}
        trigger={
          <button
            type="button"
            onClick={onSelect}
            title={[session.title || '未命名会话', showUnread ? '未读' : undefined, runnerName, session.cwd]
              .filter(Boolean)
              .join(' · ')}
            aria-current={selected || undefined}
            className={`relative flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors ${
              selected
                ? 'workbench-tree-current text-foreground'
                : secondary
                  ? 'workbench-tree-secondary text-foreground/95'
                  : 'text-foreground/75 hover:bg-secondary/60 hover:text-foreground'
            }`}
          >
            <SessionMark id={session.id} scope={scope} edge={selected ? 'right' : 'left'} />
            <span className="relative shrink-0">
              <ProviderIcon provider={session.provider} className="size-4" />
              {showUnread && (
                <span className="absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full bg-unread ring-2 ring-card" />
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span
                className={`flex items-center gap-1.5 text-xs ${
                  selected || showUnread ? 'font-semibold text-foreground' : ''
                }`}
              >
                <span className="truncate">{sidebarSessionTitle(session)}</span>
                {session.pinned && <Pin className="size-2.5 shrink-0" aria-label="已置顶" />}
              </span>
              <span className="mt-0.5 flex items-center gap-1.5 text-[10px] leading-tight text-muted-foreground">
                {showUnread && <span className="shrink-0 font-medium text-unread">未读</span>}
                {directory && (
                  <span className="inline-flex min-w-0 items-center gap-1 font-mono text-muted-foreground">
                    <Folder className="size-2.5 shrink-0 opacity-75" strokeWidth={1.6} />
                    <span className="truncate">{directory}</span>
                  </span>
                )}
                {session.archived && <span className="shrink-0">已归档</span>}
                <span className="shrink-0">{relativeTime(session.updatedAt)}</span>
              </span>
            </span>
          </button>
        }
      />
    </li>
  )
}
