import type { AgentEvent, ApprovalRequest, SessionStatus } from '@aiveos/protocol'

const MAX_TRACKED_SESSIONS = 1000

function setBounded<K, V>(map: Map<K, V>, key: K, value: V, limit = MAX_TRACKED_SESSIONS): void {
  map.delete(key)
  if (map.size >= limit) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
  map.set(key, value)
}

export class BotPeerRuntime {
  #listeners = new Set<(event: AgentEvent) => void>()
  #pendingApprovals = new Map<string, ApprovalRequest>()
  #liveStatuses = new Map<string, SessionStatus>()
  #activeTurns = new Map<string, string>()
  #lastHumanActivity = new Map<string, number>()

  onEvent(event: AgentEvent): void {
    if (event.kind === 'turn.started') {
      setBounded(this.#activeTurns, event.threadId, event.turnId)
      setBounded(this.#liveStatuses, event.threadId, 'working')
    } else if (event.kind === 'session.status') {
      setBounded(this.#liveStatuses, event.threadId, event.status)
      if (event.status === 'idle' || event.status === 'error') this.#activeTurns.delete(event.threadId)
    } else if (event.kind === 'approval.requested') {
      this.#pendingApprovals.set(event.approval.requestId, event.approval)
      setBounded(
        this.#liveStatuses,
        event.approval.threadId,
        event.approval.type === 'userInput' ? 'waitingInput' : 'waitingApproval',
      )
    } else if (event.kind === 'approval.resolved') {
      const removed = this.#pendingApprovals.get(event.requestId)
      this.#pendingApprovals.delete(event.requestId)
      const threadId = removed?.threadId ?? event.threadId
      if (threadId) {
        const remaining = this.pendingApprovalsForSession(threadId)
        if (remaining.length > 0) {
          setBounded(
            this.#liveStatuses,
            threadId,
            remaining.some((a) => a.type === 'userInput') ? 'waitingInput' : 'waitingApproval',
          )
        } else {
          const prev = this.#liveStatuses.get(threadId)
          if (prev === 'waitingApproval' || prev === 'waitingInput') {
            setBounded(this.#liveStatuses, threadId, 'working')
          }
        }
      }
    } else if (event.kind === 'turn.completed' && event.status !== 'inProgress') {
      this.#activeTurns.delete(event.threadId)
      for (const [requestId, approval] of this.#pendingApprovals) {
        if (approval.threadId === event.threadId && approval.turnId === event.turnId) {
          this.#pendingApprovals.delete(requestId)
        }
      }
      const prev = this.#liveStatuses.get(event.threadId)
      if (event.status === 'failed') {
        setBounded(this.#liveStatuses, event.threadId, 'error')
      } else if (prev === 'working' || prev === 'waitingApproval' || prev === 'waitingInput') {
        setBounded(this.#liveStatuses, event.threadId, 'idle')
      }
    } else if (event.kind === 'error' && !event.willRetry && event.threadId) {
      setBounded(this.#liveStatuses, event.threadId, 'error')
    }
    for (const listener of this.#listeners) {
      try {
        listener(event)
      } catch {
        /* listener errors must never break the main broadcast loop */
      }
    }
  }

  recordHumanActivity(sessionId: string, at = Date.now()): void {
    if (!sessionId) return
    setBounded(this.#lastHumanActivity, sessionId, at)
  }

  lastHumanActivity(sessionId: string): number | undefined {
    return this.#lastHumanActivity.get(sessionId)
  }

  activeTurnId(sessionId: string): string | undefined {
    return this.#activeTurns.get(sessionId)
  }

  liveStatus(sessionId: string): SessionStatus | undefined {
    const pending = this.pendingApprovalsForSession(sessionId)
    if (pending.length > 0) {
      return pending.some((approval) => approval.type === 'userInput') ? 'waitingInput' : 'waitingApproval'
    }
    return this.#liveStatuses.get(sessionId)
  }

  pendingApprovals(): ApprovalRequest[] {
    return [...this.#pendingApprovals.values()]
  }

  pendingApprovalsForSession(sessionId: string): ApprovalRequest[] {
    return [...this.#pendingApprovals.values()].filter((approval) => approval.threadId === sessionId)
  }

  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }
}
