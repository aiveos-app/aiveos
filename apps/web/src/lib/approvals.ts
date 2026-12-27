import type { ApprovalRequest, ServerMessage } from '@aiveos/protocol'
import { createStore, useStore, type StoreApi } from 'zustand'
import { runnerId } from './runner'
import { useRunnerId } from './runnerScope'
import { registerLogoutCleanup } from './runtime'

/** Pending decisions belong to the runner connection and can arrive before Chat mounts. */
type ApprovalState = { pending: ApprovalRequest[] }
const stores = new Map<string, StoreApi<ApprovalState>>()

export function getRunnerApprovalStore(scope: string) {
  const existing = stores.get(scope)
  if (existing) return existing
  const store = createStore<ApprovalState>(() => ({ pending: [] }))
  stores.set(scope, store)
  return store
}

export function useApprovalStore<T>(selector: (state: ApprovalState) => T): T {
  const scope = useRunnerId()
  return useStore(getRunnerApprovalStore(scope), selector)
}

export function clearApprovalStores() {
  for (const store of stores.values()) store.setState({ pending: [] })
}

registerLogoutCleanup(clearApprovalStores)

export function receiveApprovals(message: ServerMessage, scope = runnerId) {
  if (message.type !== 'hello' && message.type !== 'event') return
  const store = getRunnerApprovalStore(scope)
  const pending = store.getState().pending
  let next: ApprovalRequest[]
  if (message.type === 'hello') {
    // Keep an open form when possible. Older runners replay all requests after hello, too.
    next = pending.filter((request) => message.pendingApprovalIds?.includes(request.requestId))
  } else {
    const { event } = message
    switch (event.kind) {
      case 'approval.requested':
        if (pending.some((request) => request.requestId === event.approval.requestId)) return
        next = [...pending, event.approval]
        break
      case 'approval.resolved':
        next = pending.filter((request) => request.requestId !== event.requestId)
        break
      case 'turn.completed':
        if (event.status === 'inProgress') return
        next = pending.filter((request) => request.threadId !== event.threadId || request.turnId !== event.turnId)
        break
      default:
        return
    }
  }
  if (next.length !== pending.length) store.setState({ pending: next })
}
