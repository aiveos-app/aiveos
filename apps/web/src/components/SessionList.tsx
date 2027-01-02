import type { SessionSummary } from '@aiveos/protocol'
import { memo, useMemo } from 'react'
import SessionRow from './SessionRow'

const SECTION_META = [
  { label: '置顶', dot: 'bg-amber-400/80' },
  { label: '需要处理', dot: 'bg-warning' },
  { label: '执行中', dot: 'bg-success motion-safe:animate-pulse' },
  { label: '最近', dot: null },
] as const

export default memo(function SessionList({
  sessions,
  providerName,
  highlightQuery = '',
  onOpen,
  onActions,
  onQuickPin,
  onQuickArchive,
  onQuickDelete,
}: {
  sessions: SessionSummary[]
  providerName: (id: string) => string
  highlightQuery?: string
  onOpen: (session: SessionSummary) => void
  onActions: (session: SessionSummary) => void
  onQuickPin?: (session: SessionSummary) => void
  onQuickArchive?: (session: SessionSummary) => void
  onQuickDelete?: (session: SessionSummary) => void
}) {
  const { groups, showProviderName } = useMemo(() => {
    const grouped = SECTION_META.map((meta) => ({ ...meta, rows: [] as SessionSummary[] }))
    const seenProviders = new Set<string>()
    for (const session of sessions) {
      seenProviders.add(session.provider)
      const priority = session.pinned
        ? 0
        : session.needsAttention || ['waitingApproval', 'waitingInput', 'error'].includes(session.status)
          ? 1
          : session.status === 'working'
            ? 2
            : 3
      grouped[priority].rows.push(session)
    }
    return {
      groups: grouped.filter((g) => g.rows.length > 0),
      showProviderName: seenProviders.size > 1,
    }
  }, [sessions])

  return (
    <div className="pb-2">
      {groups.map(({ label, dot, rows }) => (
        <section key={label}>
          <h2 className="sticky top-0 z-[5] flex items-center gap-1.5 border-b border-border/35 bg-background/95 px-4 py-2 text-[12px] font-medium tracking-wide text-muted-foreground/85 backdrop-blur-md">
            {dot && <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${dot}`} />}
            <span>{label}</span>
            <span className="tabular-nums text-muted-foreground/55">{rows.length}</span>
          </h2>
          <ul className="[&>li:not(:last-child)]:after:pointer-events-none [&>li:not(:last-child)]:after:absolute [&>li:not(:last-child)]:after:inset-x-4 [&>li:not(:last-child)]:after:bottom-0 [&>li:not(:last-child)]:after:h-px [&>li:not(:last-child)]:after:bg-border/55 [&>li:not(:last-child)]:after:content-['']">
            {rows.map((session) => (
              <SessionRow
                key={session.id}
                session={session}
                providerName={providerName(session.provider)}
                showProviderName={showProviderName}
                highlightQuery={highlightQuery}
                onOpen={onOpen}
                onActions={onActions}
                onQuickPin={onQuickPin}
                onQuickArchive={onQuickArchive}
                onQuickDelete={onQuickDelete}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
})
