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
      this.#pendingApprovals.delete(event.requestId)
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
