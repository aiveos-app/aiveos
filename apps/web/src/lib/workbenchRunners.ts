import { useCallback, useEffect, useRef, useState } from 'react'
import type { ApprovalRequest, SessionSummary } from '@aiveos/protocol'
import { getRunnerApi } from './api'
import { getRunnerApprovalStore } from './approvals'
import { clearSessionLists, notifySessionRenamed, onSessionCreated, onSessionRenamed } from './sessionLists'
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
      const created = pendingCreations.current.get(id) ?? new Map<string, SessionSummary>()
      pendingCreations.current.set(id, created)
      function patchSession(threadId: string, patch: Partial<SessionSummary>) {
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
      if (!enabled) {
        return () => {
          stopRenames()
          stopCreations()
        }
      }

      const unsubscribe = getRunnerSocket(id).onEvent((event) => {
        const patch =
          event.kind === 'session.status'
            ? { status: event.status }
            : event.kind === 'turn.completed' && event.status !== 'inProgress'
              ? { updatedAt: event.at ?? Date.now() }
              : undefined
        if (!patch || !('threadId' in event) || !event.threadId) return
        patchSession(event.threadId, patch)
      })
      void getRunnerApi(id)
        .sessions({ provider: 'all', limit: 80 })
        .then(({ data }) => {
          if (cancelled) return
          for (const session of data) created.delete(session.id)
          const next = [...created.values(), ...data].map((session) => ({
            ...session,
            ...patches.get(session.id),
            runnerId: unified ? id : undefined,
          }))
          setSessions((current) => [...current.filter((session) => scopeOf(session) !== scope), ...next])
        })
        .catch(() => {
          failures++
        })
        .finally(() => {
          if (!cancelled && --pending === 0) {
            setLoading(false)
            setError(failures === ids.length)
          }
        })
      return () => {
        stopRenames()
        stopCreations()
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
