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
  return (
    <ul className="divide-y divide-border">
      {sessions.map((session) => (
        <SessionRow
          key={session.id}
          session={session}
          providerName={providerName(session.provider)}
          onOpen={onOpen}
          onActions={onActions}
        />
      ))}
    </ul>
  )
})
