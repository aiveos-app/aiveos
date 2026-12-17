import { SessionMark } from '../SessionColors'
import { Pin } from 'lucide-react'
import type { SessionSummary } from '@aiveos/protocol'
import { sidebarSessionTitle } from '../../lib/desktopSessions'
import { relativeTime } from '../../lib/format'
import ProviderIcon from '../ProviderIcon'
import { DesktopSessionMenu } from './DesktopSessionActions'

export default function CompactSessionRow({
  session,
  scope,
  selected,
  runnerName,
  showDirectory,
  onSelect,
}: {
  session: SessionSummary
  scope: string
  selected: boolean
  runnerName?: string
  showDirectory?: boolean
  onSelect: () => void
}) {
  const directory = showDirectory ? session.cwd.split(/[\\/]/).filter(Boolean).at(-1) || session.cwd : undefined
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
            title={[session.title || '未命名会话', runnerName, session.cwd].filter(Boolean).join(' · ')}
            aria-current={selected || undefined}
            className={`relative flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors ${selected ? 'bg-secondary' : 'hover:bg-secondary/60'}`}
          >
            <SessionMark id={session.id} scope={scope} />
            <ProviderIcon provider={session.provider} className="size-4" />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5 text-xs text-foreground/90">
                <span className="truncate">{sidebarSessionTitle(session)}</span>
                {session.pinned && <Pin className="size-2.5 shrink-0" aria-label="已置顶" />}
              </span>
              <span className="flex items-center gap-1.5 text-[10px] leading-tight text-muted-foreground">
                {directory && <span className="truncate">{directory}</span>}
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
