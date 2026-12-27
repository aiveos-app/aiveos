import type { AgentEvent, SessionStatus } from '@aiveos/protocol'
import { createStore, useStore } from 'zustand'
import { getRunnerApprovalStore } from './approvals'
import { registerLogoutCleanup } from './runtime'

const MAX_STATUS_ENTRIES = 2000

interface SessionStatusEntry {
  status: SessionStatus
  seq: number
}

type SessionStatusState = {
  entries: Record<string, SessionStatusEntry>
}

const sessionStatusStore = createStore<SessionStatusState>(() => ({ entries: {} }))
let seq = 0

function pruneStatusEntries(entries: Record<string, SessionStatusEntry>): Record<string, SessionStatusEntry> {
  const pairs = Object.entries(entries)
  if (pairs.length <= MAX_STATUS_ENTRIES) return entries
  const active: [string, SessionStatusEntry][] = []
  const inactive: [string, SessionStatusEntry][] = []
  for (const pair of pairs) {
    if (pair[1].status === 'idle') inactive.push(pair)
    else active.push(pair)
  }
  const keepInactive = Math.max(0, MAX_STATUS_ENTRIES - active.length)
  if (inactive.length > keepInactive) {
    inactive.sort((a, b) => b[1].seq - a[1].seq)
    inactive.length = keepInactive
  }
  return Object.fromEntries([...active, ...inactive])
}

export function sessionStatusKey(scope: string, sessionId: string): string {
  return `${scope}:${sessionId}`
}

export function currentSessionStatusSeq(): number {
  return seq
}

export function receiveSessionStatusEvent(scope: string, event: AgentEvent): void {
  let threadId: string | undefined
  let nextStatus: SessionStatus | undefined

  switch (event.kind) {
    case 'session.status':
      threadId = event.threadId
      nextStatus = event.status
      break
    case 'approval.requested':
      threadId = event.approval.threadId
      nextStatus = event.approval.type === 'userInput' ? 'waitingInput' : 'waitingApproval'
      break
    case 'approval.resolved': {
      threadId = event.threadId
      if (!threadId) return
      const remaining = getRunnerApprovalStore(scope)
        .getState()
        .pending.filter((approval) => approval.threadId === threadId)
      if (remaining.length > 0) {
        nextStatus = remaining.some((approval) => approval.type === 'userInput') ? 'waitingInput' : 'waitingApproval'
      } else {
        const current = sessionStatusStore.getState().entries[sessionStatusKey(scope, threadId)]?.status
        if (current === 'waitingApproval' || current === 'waitingInput') {
          nextStatus = 'working'
        }
      }
      break
    }
    case 'turn.completed': {
      if (event.status === 'inProgress') return
      threadId = event.threadId
      if (event.status === 'failed') {
        nextStatus = 'error'
      } else {
        const current = sessionStatusStore.getState().entries[sessionStatusKey(scope, threadId)]?.status
        if (current === 'working' || current === 'waitingApproval' || current === 'waitingInput') {
          nextStatus = 'idle'
        }
      }
      break
    }
    case 'error':
      if (!event.willRetry && event.threadId) {
        threadId = event.threadId
        nextStatus = 'error'
      }
      break
    default:
      return
  }

  if (!threadId || !nextStatus) return
  const key = sessionStatusKey(scope, threadId)
  const nextSeq = ++seq
  const current = sessionStatusStore.getState().entries
  const existing = current[key]
  if (existing?.status === nextStatus) {
    // Advance seq so an older in-flight HTTP snapshot cannot overwrite this live event.
    existing.seq = nextSeq
    return
  }
  sessionStatusStore.setState({
    entries: pruneStatusEntries({
      ...current,
      [key]: { status: nextStatus, seq: nextSeq },
    }),
  })
}

export function hydrateSessionStatuses(
  items: { scope: string; sessionId: string; status: SessionStatus }[],
  maxSeq: number,
): void {
  if (!items.length) return
  const current = sessionStatusStore.getState().entries
  let next: Record<string, SessionStatusEntry> | null = null
  for (const item of items) {
    const key = sessionStatusKey(item.scope, item.sessionId)
    const existing = (next ?? current)[key]
    if (existing && existing.seq > maxSeq) continue
    if (existing?.status === item.status && existing.seq >= maxSeq) continue
    if (!next) next = { ...current }
    next[key] = { status: item.status, seq: maxSeq }
  }
  if (next) sessionStatusStore.setState({ entries: pruneStatusEntries(next) })
}

export function setLiveSessionStatus(scope: string, sessionId: string, status: SessionStatus): void {
  const key = sessionStatusKey(scope, sessionId)
  const nextSeq = ++seq
  const current = sessionStatusStore.getState().entries
  if (current[key]?.status === status) {
    current[key].seq = nextSeq
    return
  }
  sessionStatusStore.setState({
    entries: pruneStatusEntries({
      ...current,
      [key]: { status, seq: nextSeq },
    }),
  })
}

export function getLiveSessionStatus(scope: string, sessionId: string): SessionStatus | undefined {
  return sessionStatusStore.getState().entries[sessionStatusKey(scope, sessionId)]?.status
}

export function useSessionStatus(scope: string, sessionId: string): SessionStatus | undefined {
  const key = sessionStatusKey(scope, sessionId)
  return useStore(sessionStatusStore, (state) => state.entries[key]?.status)
}

export function useLiveSessionStatuses(): Record<string, SessionStatusEntry> {
  return useStore(sessionStatusStore, (state) => state.entries)
}

export function clearSessionStatuses(): void {
  seq = 0
  sessionStatusStore.setState({ entries: {} })
}

registerLogoutCleanup(clearSessionStatuses)
