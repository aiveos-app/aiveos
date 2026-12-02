import type { SessionStatus, SessionSummary } from '@aiveos/protocol'
import { api, getRunnerApi } from './api'
import { runnerId } from './runner'

type SessionQuery = NonNullable<Parameters<typeof api.sessions>[0]>
type SessionRenameListener = (threadId: string, title: string) => void
type SessionCreatedListener = (session: SessionSummary) => void

const MAX_CACHED_LISTS = 12
const FRESH_FOR_MS = 15_000
const snapshots = new Map<string, { scope: string; data: SessionSummary[]; loadedAt: number }>()
const requests = new Map<
  string,
  { scope: string; promise: Promise<SessionSummary[]>; statuses: Map<string, SessionStatus> }
>()
const renameListeners = new Map<string, Set<SessionRenameListener>>()
const createdListeners = new Map<string, Set<SessionCreatedListener>>()

export function onSessionCreated(scope: string, listener: SessionCreatedListener) {
  let listeners = createdListeners.get(scope)
  if (!listeners) {
    listeners = new Set()
    createdListeners.set(scope, listeners)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) createdListeners.delete(scope)
  }
}

export function notifySessionCreated(scope: string, session: SessionSummary) {
  clearSessionLists(scope)
  for (const listener of createdListeners.get(scope) ?? []) listener(session)
}

export function onSessionRenamed(scope: string, listener: SessionRenameListener) {
  let listeners = renameListeners.get(scope)
  if (!listeners) {
    listeners = new Set()
    renameListeners.set(scope, listeners)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) renameListeners.delete(scope)
  }
}

export function notifySessionRenamed(scope: string, threadId: string, title: string) {
  for (const listener of renameListeners.get(scope) ?? []) listener(threadId, title)
}

function keyFor(query: SessionQuery, scope: string) {
  return JSON.stringify([scope, query.provider, query.cwd, Boolean(query.archived), query.limit, query.search || ''])
}

export function cachedSessionList(query: SessionQuery, scope = runnerId) {
  return snapshots.get(keyFor(query, scope))?.data
}

export function loadSessionList(query: SessionQuery, force = false, scope = runnerId): Promise<SessionSummary[]> {
  const key = keyFor(query, scope)
  const pending = requests.get(key)
  if (pending) return pending.promise
  const cached = snapshots.get(key)
  if (!force && cached && Date.now() - cached.loadedAt < FRESH_FOR_MS) return Promise.resolve(cached.data)

  const statuses = new Map<string, SessionStatus>()
  const promise = (scope === runnerId ? api : getRunnerApi(scope))
    .sessions(query)
    .then(({ data }) => {
      const sessions = statuses.size
        ? data.map((session) => {
            const status = statuses.get(session.id)
            return status && status !== session.status ? { ...session, status } : session
          })
        : data
      if (requests.get(key)?.promise === promise) {
        snapshots.delete(key)
        snapshots.set(key, { scope, data: sessions, loadedAt: Date.now() })
        if (snapshots.size > MAX_CACHED_LISTS) {
          const oldest = snapshots.keys().next().value
          if (oldest !== undefined) snapshots.delete(oldest)
        }
      }
      return sessions
    })
    .finally(() => {
      if (requests.get(key)?.promise === promise) requests.delete(key)
    })
  requests.set(key, { scope, promise, statuses })
  return promise
}

export function withSessionStatus(sessions: SessionSummary[], id: string, status: SessionStatus) {
  const index = sessions.findIndex((session) => session.id === id)
  if (index === -1 || sessions[index].status === status) return sessions
  const next = [...sessions]
  next[index] = { ...next[index], status }
  return next
}

export function updateSessionListsStatus(id: string, status: SessionStatus, scope = runnerId) {
  for (const snapshot of snapshots.values()) {
    if (snapshot.scope === scope) snapshot.data = withSessionStatus(snapshot.data, id, status)
  }
  for (const request of requests.values()) {
    if (request.scope === scope) request.statuses.set(id, status)
  }
}

export function clearSessionLists(scope?: string) {
  if (scope === undefined) {
    snapshots.clear()
    requests.clear()
    return
  }
  for (const [key, entry] of snapshots) if (entry.scope === scope) snapshots.delete(key)
  for (const [key, entry] of requests) if (entry.scope === scope) requests.delete(key)
}
