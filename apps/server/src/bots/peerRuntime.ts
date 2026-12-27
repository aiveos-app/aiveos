import type { AgentEvent, ApprovalRequest, SessionStatus } from '@aiveos/protocol'

export class BotPeerRuntime {
  #listeners = new Set<(event: AgentEvent) => void>()
  #pendingApprovals = new Map<string, ApprovalRequest>()
  #liveStatuses = new Map<string, SessionStatus>()
  #lastHumanActivity = new Map<string, number>()

  onEvent(event: AgentEvent): void {
    if (event.kind === 'session.status') {
      this.#liveStatuses.set(event.threadId, event.status)
    } else if (event.kind === 'approval.requested') {
      this.#pendingApprovals.set(event.approval.requestId, event.approval)
      this.#liveStatuses.set(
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
          this.#liveStatuses.set(
            threadId,
            remaining.some((a) => a.type === 'userInput') ? 'waitingInput' : 'waitingApproval',
          )
        } else {
          const prev = this.#liveStatuses.get(threadId)
          if (prev === 'waitingApproval' || prev === 'waitingInput') {
            this.#liveStatuses.set(threadId, 'working')
          }
        }
      }
    } else if (event.kind === 'turn.completed' && event.status !== 'inProgress') {
      for (const [requestId, approval] of this.#pendingApprovals) {
        if (approval.threadId === event.threadId && approval.turnId === event.turnId) {
          this.#pendingApprovals.delete(requestId)
        }
      }
      const prev = this.#liveStatuses.get(event.threadId)
      if (event.status === 'failed') {
        this.#liveStatuses.set(event.threadId, 'error')
      } else if (prev === 'working' || prev === 'waitingApproval' || prev === 'waitingInput') {
        this.#liveStatuses.set(event.threadId, 'idle')
      }
    } else if (event.kind === 'error' && !event.willRetry && event.threadId) {
      this.#liveStatuses.set(event.threadId, 'error')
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
    this.#lastHumanActivity.set(sessionId, at)
  }

  lastHumanActivity(sessionId: string): number | undefined {
    return this.#lastHumanActivity.get(sessionId)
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
