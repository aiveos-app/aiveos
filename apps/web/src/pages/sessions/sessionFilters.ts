import type { SessionSummary } from '@aiveos/protocol'
import type { SessionStatusFilter } from './SessionsHeader'

export function isNeedsAttention(session: SessionSummary): boolean {
  return Boolean(session.needsAttention || ['waitingApproval', 'waitingInput', 'error'].includes(session.status))
}

export function matchesLocalSearch(session: SessionSummary, needle: string): boolean {
  const lower = needle.toLowerCase()
  if (session.title?.toLowerCase().includes(lower)) return true
  if (session.preview?.toLowerCase().includes(lower)) return true
  const directory = session.cwd.split(/[\\/]/).filter(Boolean).at(-1)
  return Boolean(directory?.toLowerCase().includes(lower))
}

export function mergeSearchResults({
  activeSearch,
  settledQuery,
  serverSessions,
  baseSessions,
}: {
  activeSearch: string
  settledQuery: string
  serverSessions: SessionSummary[]
  baseSessions: SessionSummary[]
}): SessionSummary[] {
  if (!activeSearch) return serverSessions
  const localHits = baseSessions.filter((s) => matchesLocalSearch(s, activeSearch))
  const serverHits = settledQuery === activeSearch ? serverSessions : []
  if (serverHits.length === 0) return localHits
  if (localHits.length === 0) return serverHits
  const merged = new Map<string, SessionSummary>()
  for (const s of serverHits) merged.set(s.id, s)
  for (const s of localHits) {
    if (!merged.has(s.id)) merged.set(s.id, s)
  }
  return [...merged.values()]
}

export function countSessionStatuses(sessions: SessionSummary[], unreadSet: ReadonlySet<string>) {
  let attentionCount = 0
  let workingCount = 0
  let unreadCount = 0
  for (const s of sessions) {
    if (isNeedsAttention(s)) attentionCount += 1
    if (s.status === 'working') workingCount += 1
    if (unreadSet.has(s.id)) unreadCount += 1
  }
  return { attentionCount, workingCount, unreadCount }
}

export function filterAndSortSessions(
  sessions: SessionSummary[],
  statusFilter: SessionStatusFilter,
  unreadSet: ReadonlySet<string>,
): SessionSummary[] {
  const filtered =
    statusFilter === 'all'
      ? sessions
      : sessions.filter((s) => {
          if (statusFilter === 'attention') return isNeedsAttention(s)
          if (statusFilter === 'working') return s.status === 'working'
          return unreadSet.has(s.id)
        })
  return [...filtered].sort(
    (a, b) => Number(b.pinned === true) - Number(a.pinned === true) || b.updatedAt - a.updatedAt,
  )
}
