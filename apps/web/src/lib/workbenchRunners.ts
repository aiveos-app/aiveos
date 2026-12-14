import { useCallback, useEffect, useRef, useState } from 'react'
import type { ApprovalRequest, SessionStatus, SessionSummary } from '@aiveos/protocol'
import { getRunnerApi } from './api'
import { getRunnerApprovalStore } from './approvals'
import { isActiveSessionStatus } from './desktopSessions'
import {
  clearSessionLists,
  notifySessionRenamed,
  onSessionCreated,
  onSessionMutated,
  onSessionRenamed,
} from './sessionLists'
import { useWorkbenchStore } from './workbench'
import { acquireRunnerSocket, getRunnerSocket } from './ws'

export type WorkbenchSession = SessionSummary & { runnerId?: string }
export type WorkbenchApproval = { approval: ApprovalRequest; runnerId: string }

export function useRenameWorkbenchSession() {
  const updateChatTabMeta = useWorkbenchStore((state) => state.updateChatTabMeta)
  return useCallback(
    async (scope: string, threadId: string, title: string) => {
      await getRunnerApi(scope).renameSession(threadId, title)
      clearSessionLists(scope)
      updateChatTabMeta(threadId, { title }, scope)
      notifySessionRenamed(scope, threadId, title)
    },
    [updateChatTabMeta],
  )
}

export function useWorkbenchRunnerConnections(scopes: string[]) {
  const key = JSON.stringify(scopes)
  useEffect(() => {
    const releases = (JSON.parse(key) as string[]).map(acquireRunnerSocket)
    return () => {
      for (const release of releases) release()
    }
  }, [key])
}

export function useWorkbenchApprovals(scopes: string[]) {
  const key = JSON.stringify(scopes)
  const [approvals, setApprovals] = useState<WorkbenchApproval[]>([])
  useEffect(() => {
    const stores = (JSON.parse(key) as string[]).map((id) => ({ id, store: getRunnerApprovalStore(id) }))
    function sync() {
      setApprovals(
        stores.flatMap(({ id, store }) => store.getState().pending.map((approval) => ({ approval, runnerId: id }))),
      )
    }
    const detach = stores.map(({ store }) => store.subscribe(sync))
    sync()
    return () => {
      for (const unsubscribe of detach) unsubscribe()
    }
  }, [key])
  return approvals
}

export function useWorkbenchSessions(scopes: string[], enabled: boolean, unified: boolean) {
  const key = JSON.stringify(scopes)
  const [sessions, setSessions] = useState<WorkbenchSession[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)
  // A list request can return before the Runner has indexed a new session.
  const pendingCreations = useRef(new Map<string, Map<string, SessionSummary>>())

  useEffect(() => {
    let cancelled = false
    const ids = JSON.parse(key) as string[]
    let pending = ids.length
    let failures = 0
    const scopeOf = (session: WorkbenchSession) => session.runnerId ?? ''
    if (enabled) {
      setLoading(Boolean(ids.length))
      setError(false)
      setSessions((current) => current.filter((session) => !unified || ids.includes(scopeOf(session))))
    }
    const detach = ids.map((id) => {
      const scope = unified ? id : ''
      const patches = new Map<string, Partial<SessionSummary>>()
      const knownStatuses = new Map<string, SessionStatus>()
      const missingDuringRequest = new Set<string>()
      const deleted = new Set<string>()
      let fetching = false
      let initial = true
      const created = pendingCreations.current.get(id) ?? new Map<string, SessionSummary>()
      pendingCreations.current.set(id, created)
      function patchSession(threadId: string, patch: Partial<SessionSummary>) {
        if (deleted.has(threadId)) return
        patches.set(threadId, { ...patches.get(threadId), ...patch })
        const session = created.get(threadId)
        if (session) created.set(threadId, { ...session, ...patch })
        setSessions((current) =>
          current.map((session) =>
            scopeOf(session) === scope && session.id === threadId ? { ...session, ...patch } : session,
          ),
        )
      }
      const stopRenames = onSessionRenamed(id, (threadId, title) => patchSession(threadId, { title }))
      const stopCreations = onSessionCreated(id, (session) => {
        created.set(session.id, session)
        setSessions((current) => [
          { ...session, runnerId: unified ? id : undefined },
          ...current.filter((existing) => scopeOf(existing) !== scope || existing.id !== session.id),
        ])
      })
      const stopMutations = onSessionMutated(id, (session, change) => {
        const threadId = session.id
        if (!change) {
          deleted.add(threadId)
          created.delete(threadId)
          knownStatuses.delete(threadId)
          setSessions((current) => current.filter((item) => scopeOf(item) !== scope || item.id !== threadId))
          return
        }
        if ('archived' in change && !change.archived && !knownStatuses.has(threadId) && !created.has(threadId)) {
          const restored = { ...session, ...change }
          created.set(threadId, restored)
          setSessions((current) =>
            current.some((item) => scopeOf(item) === scope && item.id === threadId)
              ? current
              : [...current, { ...restored, runnerId: unified ? id : undefined }],
          )
        }
        patchSession(threadId, change)
      })
      if (!enabled) {
        return () => {
          stopRenames()
          stopCreations()
          stopMutations()
        }
      }

      async function refreshSessions() {
        fetching = true
        try {
          const { data } = await getRunnerApi(id).sessions({ provider: 'all', limit: 80 })
          if (cancelled) return
          for (const session of data) created.delete(session.id)
          const next = [...created.values(), ...data]
            .filter((session) => !deleted.has(session.id))
            .map((session) => ({
              ...session,
              ...patches.get(session.id),
              updatedAt: Math.max(session.updatedAt, patches.get(session.id)?.updatedAt ?? 0),
              runnerId: unified ? id : undefined,
            }))
          knownStatuses.clear()
          for (const session of next) knownStatuses.set(session.id, session.status)
          setSessions((current) => [...current.filter((session) => scopeOf(session) !== scope), ...next])
        } catch {
          if (initial) failures++
        } finally {
          fetching = false
          if (!cancelled && initial && --pending === 0) {
            setLoading(false)
            setError(failures === ids.length)
          }
          initial = false
          // Activity during a request may be newer than the returned list.
          const stillMissing = [...missingDuringRequest].some((id) => !knownStatuses.has(id) && !created.has(id))
          missingDuringRequest.clear()
          if (!cancelled && stillMissing) void refreshSessions()
        }
      }

      const unsubscribe = getRunnerSocket(id).onEvent((event) => {
        if (event.kind === 'session.status' && event.threadId) {
          const { threadId, status } = event
          if (deleted.has(threadId)) return
          const previous = patches.get(threadId)?.status ?? knownStatuses.get(threadId) ?? created.get(threadId)?.status
          const active = isActiveSessionStatus(status)
          const changedActivity = active !== isActiveSessionStatus(previous)
          // Status events also reach clients that aren't subscribed to this conversation's turns.
          patchSession(threadId, { status, ...(changedActivity ? { updatedAt: Date.now() } : {}) })
          if (active && !knownStatuses.has(threadId) && !created.has(threadId)) {
            if (fetching) missingDuringRequest.add(threadId)
            else void refreshSessions()
          }
        } else if (event.kind === 'turn.completed' && event.threadId && event.status !== 'inProgress') {
          patchSession(event.threadId, { updatedAt: event.at ?? Date.now() })
        } else if (event.kind === 'conversation.agentChanged') {
          patchSession(event.threadId, {
            conversationManaged: true,
            provider: event.to.provider,
            model: event.to.model,
            updatedAt: event.at,
          })
        }
      })
      void refreshSessions()
      return () => {
        stopRenames()
        stopCreations()
        stopMutations()
        unsubscribe()
      }
    })
    return () => {
      cancelled = true
      for (const unsubscribe of detach) unsubscribe()
    }
  }, [enabled, key, unified])

  return { sessions, setSessions, loading, error }
}
