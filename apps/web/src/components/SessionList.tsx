import { memo } from 'react'
import type { SessionSummary } from '@aiveos/protocol'
import SessionRow from './SessionRow'

export default memo(function SessionList({
  sessions,
  providerName,
  onOpen,
  onActions,
}: {
  sessions: SessionSummary[]
  providerName: (id: string) => string
  onOpen: (session: SessionSummary) => void
  onActions: (session: SessionSummary) => void
}) {
  const groups = ['置顶', '需要处理', '执行中', '最近'].map((label) => ({ label, rows: [] as SessionSummary[] }))
  for (const session of sessions) {
    const priority = session.pinned
      ? 0
      : session.needsAttention || ['waitingApproval', 'waitingInput', 'error'].includes(session.status)
        ? 1
        : session.status === 'working'
          ? 2
          : 3
    groups[priority].rows.push(session)
  }
  return (
    <>
      {groups
        .filter((g) => g.rows.length)
        .map(({ label, rows }) => (
          <section key={label}>
            <h2 className="px-4 pt-4 pb-1 text-[13px] font-medium text-muted-foreground">{label}</h2>
            <ul className="divide-y divide-border/60">
              {rows.map((session) => (
                <SessionRow
                  key={session.id}
                  session={session}
                  providerName={providerName(session.provider)}
                  onOpen={onOpen}
                  onActions={onActions}
                />
              ))}
            </ul>
          </section>
        ))}
    </>
  )
})
