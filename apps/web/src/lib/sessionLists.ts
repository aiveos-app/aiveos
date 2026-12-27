import type { SessionStatus, SessionSummary } from '@aiveos/protocol'
import { api, getRunnerApi } from './api'
import { runnerId } from './runner'
import { registerLogoutCleanup } from './runtime'

type SessionQuery = NonNullable<Parameters<typeof api.sessions>[0]>
type SessionPatch = Partial<Pick<SessionSummary, 'status' | 'title'>>
type SessionRenameListener = (threadId: string, title: string) => void
type SessionCreatedListener = (session: SessionSummary) => void
export type SessionMutation = { pinned: boolean } | { archived: boolean } | null
type SessionMutationListener = (session: SessionSummary, change: SessionMutation) => void

const MAX_CACHED_LISTS = 12
const FRESH_FOR_MS = 15_000
const snapshots = new Map<string, { scope: string; data: SessionSummary[]; loadedAt: number }>()
const requests = new Map<
  string,
  { scope: string; promise: Promise<SessionSummary[]>; patches: Map<string, SessionPatch> }
>()
const renameListeners = new Map<string, Set<SessionRenameListener>>()
const createdListeners = new Map<string, Set<SessionCreatedListener>>()
const mutationListeners = new Map<string, Set<SessionMutationListener>>()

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
  patchSessionLists(scope, threadId, { title })
  for (const listener of renameListeners.get(scope) ?? []) listener(threadId, title)
}

export function onSessionMutated(scope: string, listener: SessionMutationListener) {
  let listeners = mutationListeners.get(scope)
  if (!listeners) {
    listeners = new Set()
    mutationListeners.set(scope, listeners)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) mutationListeners.delete(scope)
  }
}

export function notifySessionMutated(scope: string, session: SessionSummary, change: SessionMutation) {
  clearSessionLists(scope)
  for (const listener of mutationListeners.get(scope) ?? []) listener(session, change)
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

  const patches = new Map<string, SessionPatch>()
  const promise = (scope === runnerId ? api : getRunnerApi(scope))
    .sessions(query)
    .then(({ data }) => {
      const sessions = patches.size
        ? data.map((session) => {
            const patch = patches.get(session.id)
            return patch ? { ...session, ...patch } : session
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
  requests.set(key, { scope, promise, patches })
  return promise
}

function withSessionPatch(sessions: SessionSummary[], id: string, patch: SessionPatch) {
  const index = sessions.findIndex((session) => session.id === id)
  if (index === -1) return sessions
  const session = sessions[index]
  if (
    (patch.status === undefined || patch.status === session.status) &&
    (patch.title === undefined || patch.title === session.title)
  )
    return sessions
  const next = [...sessions]
  next[index] = { ...session, ...patch }
  return next
}

export function withSessionStatus(sessions: SessionSummary[], id: string, status: SessionStatus) {
  return withSessionPatch(sessions, id, { status })
}

export function withSessionTitle(sessions: SessionSummary[], id: string, title: string) {
  return withSessionPatch(sessions, id, { title })
}

function patchSessionLists(scope: string, id: string, patch: SessionPatch) {
  for (const snapshot of snapshots.values()) {
    if (snapshot.scope === scope) snapshot.data = withSessionPatch(snapshot.data, id, patch)
  }
  for (const request of requests.values()) {
    if (request.scope === scope) request.patches.set(id, { ...request.patches.get(id), ...patch })
  }
}

export function updateSessionListsStatus(id: string, status: SessionStatus, scope = runnerId) {
  patchSessionLists(scope, id, { status })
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

registerLogoutCleanup(() => clearSessionLists())
