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

type SessionSubscription = {
  enabled: boolean
  unified: boolean
  status: 'pending' | 'ok' | 'failed'
  dispose: () => void
  coolDownTimer?: ReturnType<typeof setTimeout>
}

const WARM_SUBSCRIPTION_TTL_MS = 15_000

export function useWorkbenchSessions(scopes: string[], enabled: boolean, unified: boolean) {
  const key = JSON.stringify(scopes)
  const [sessions, setSessions] = useState<WorkbenchSession[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)
  // A list request can return before the Runner has indexed a new session.
  const pendingCreations = useRef(new Map<string, Map<string, SessionSummary>>())

  const subscriptions = useRef(new Map<string, SessionSubscription>())
  useEffect(() => {
    const current = subscriptions.current
    return () => {
      for (const item of current.values()) {
        if (item.coolDownTimer) clearTimeout(item.coolDownTimer)
        item.dispose()
      }
      current.clear()
    }
  }, [])
  useEffect(() => {
    const ids = JSON.parse(key) as string[]
    const current = subscriptions.current
    function updateStatus() {
      const items = [...current.values()]
      setLoading(enabled && items.some((item) => item.status === 'pending'))
      setError(enabled && items.length > 0 && items.every((item) => item.status === 'failed'))
    }

    for (const [id, item] of current) {
      if (ids.includes(id) && item.unified === unified) {
        if (enabled) {
          if (item.coolDownTimer) {
            clearTimeout(item.coolDownTimer)
            item.coolDownTimer = undefined
          }
          if (item.enabled) continue
        } else if (item.enabled) {
          // Keep fetched session snapshots warm across CommandPalette open/close for a short TTL.
          if (!item.coolDownTimer) {
            item.coolDownTimer = setTimeout(() => {
              item.coolDownTimer = undefined
              if (current.get(id) === item) {
                item.dispose()
                current.delete(id)
              }
            }, WARM_SUBSCRIPTION_TTL_MS)
          }
          continue
        } else {
          continue
        }
      }
      if (item.coolDownTimer) clearTimeout(item.coolDownTimer)
      item.dispose()
      current.delete(id)
    }
    const scopeOf = (session: WorkbenchSession) => session.runnerId ?? ''
    if (enabled) setSessions((sessions) => sessions.filter((session) => !unified || ids.includes(scopeOf(session))))
    for (const id of ids) {
      if (current.has(id)) continue
      const controller = new AbortController()
      let cancelled = false
      const entry: SessionSubscription = {
        enabled,
        unified,
        status: 'pending',
        dispose: () => {
          cancelled = true
          controller.abort()
          stopRenames()
          stopCreations()
          stopMutations()
          unsubscribe?.()
        },
      }
      let unsubscribe: (() => void) | undefined
      current.set(id, entry)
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
      if (!enabled) continue
      async function refreshSessions() {
        fetching = true
        try {
          const { data } = await getRunnerApi(id).sessions({ provider: 'all', limit: 80 }, controller.signal)
          if (cancelled) return
          entry.status = 'ok'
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
          if (initial) entry.status = 'failed'
        } finally {
          fetching = false
          if (!cancelled && initial) updateStatus()
          initial = false
          // Activity during a request may be newer than the returned list.
          const stillMissing = [...missingDuringRequest].some((id) => !knownStatuses.has(id) && !created.has(id))
          missingDuringRequest.clear()
          if (!cancelled && stillMissing) void refreshSessions()
        }
      }

      unsubscribe = getRunnerSocket(id).onEvent((event) => {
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
    }
    updateStatus()
  }, [enabled, key, unified])

  return { sessions, setSessions, loading, error }
}
