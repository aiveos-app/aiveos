/**
 * opencode SSE frames -> normalized AgentEvents.
 *
 * Stateful because the wire is: text arrives as start/delta/end, tools as
 * input/call/result, and a turn has no id at all. The mapper is the one place
 * that remembers which turn is open, which assistant message a delta belongs
 * to, and which approvals are still waiting for a human.
 *
 * Two rules worth stating because getting them wrong is silent:
 *
 *  - `session.idle` is a STATUS, not the end of a turn. Only
 *    `session.execution.*` ends a turn. A session can go idle between two
 *    executions of the same turn (a tool step), and completing there would
 *    split the transcript.
 *  - Events for sessions this app has never listed are ignored. opencode also
 *    runs hidden title/summary/compaction sessions and every subagent; letting
 *    their `session.status` through would put ghost "working" rows on the phone.
 */
import type { AgentItem, ApprovalRequest, SessionStatus, TranscriptTurn } from '@aiveos/protocol'
import { liveReplayTail } from '../providers/page.js'
import {
  emitUserItem,
  handleCompactionDelta,
  handleCompactionEnd,
  handleCompactionStart,
  handleFormCreated,
  handleInbox,
  handlePermissionAsked,
  handleReasonDelta,
  handleReasonEnd,
  handleReasonStart,
  handleRetry,
  handleSessionUsage,
  handleShell,
  handleTextDelta,
  handleTextEnd,
  handleTextStart,
  handleUsage,
  resolveById,
} from './mapParts.js'
import {
  clearTransientTurnBuffers,
  emitResolved,
  emitStatus,
  emptySession,
  endLiveTurn,
  HIDDEN_AGENTS,
  handleSessionStatus,
  IGNORED_OPENCODE_EVENTS,
  settleStatus,
  startLiveTurn,
  type LiveSession,
  type MapperHost,
  type MapperOptions,
  type PendingApproval,
} from './mapState.js'
import {
  handleToolCalled,
  handleToolDone,
  handleToolInputDelta,
  handleToolInputEnd,
  handleToolInputStart,
  handleToolProgress,
} from './mapToolState.js'
import { answersToForm, decisionToReply, FORM_REQUEST_PREFIX, PERMISSION_REQUEST_PREFIX } from './permission.js'
import type { OpencodeEventFrame, OpencodeInboxUser } from './types.js'
import { asRecord, asString, asStructuredError, asTokenUsage } from './types.js'

export type { MapperOptions, PendingApproval }

export class OpencodeEventMapper {
  readonly #opts: MapperOptions
  readonly #sessions = new Map<string, LiveSession>()
  /** Sessions listed/created/resumed by this provider. Others are ignored. */
  readonly #tracked = new Set<string>()
  readonly #host: MapperHost

  constructor(opts: MapperOptions) {
    this.#opts = opts
    this.#host = {
      opts,
      state: (sessionID) => this.#state(sessionID),
      tracked: (sessionID) => this.#tracked.has(sessionID),
      currentTurnId: (sessionID) => this.currentTurnId(sessionID),
      startTurn: (session, userMessageID, at) => startLiveTurn(opts, session, userMessageID, at),
    }
  }

  track(sessionID: string): void {
    if (!sessionID) return
    this.#tracked.add(sessionID)
    this.#state(sessionID)
  }

  forget(sessionID: string): void {
    this.#tracked.delete(sessionID)
    this.#sessions.delete(sessionID)
  }

  tracked(sessionID: string): boolean {
    return this.#tracked.has(sessionID)
  }

  statusOf(sessionID: string): SessionStatus {
    return this.#sessions.get(sessionID)?.status ?? 'idle'
  }

  currentTurnId(sessionID: string): string {
    return this.#sessions.get(sessionID)?.turnId ?? `oc:turn:${sessionID}`
  }

  isRunning(sessionID: string): boolean {
    return this.#sessions.get(sessionID)?.running ?? false
  }

  itemsFor(sessionID: string): AgentItem[] {
    return [...(this.#sessions.get(sessionID)?.items.values() ?? [])]
  }

  pendingFor(sessionID: string): ApprovalRequest[] {
    return [...(this.#sessions.get(sessionID)?.pending.values() ?? [])].map((entry) => entry.approval)
  }

  pendingSessions(): string[] {
    return [...this.#sessions.entries()].filter(([, session]) => session.pending.size > 0).map(([id]) => id)
  }

  pending(requestId: string): PendingApproval | undefined {
    for (const session of this.#sessions.values()) {
      const found = session.pending.get(requestId)
      if (found) return found
    }
    return undefined
  }

  /** Drop an approval the backend no longer holds, and tell every client. */
  resolve(requestId: string): void {
    for (const session of this.#sessions.values()) {
      const entry = session.pending.get(requestId)
      if (!entry) continue
      session.pending.delete(requestId)
      emitResolved(this.#opts, session, requestId)
      settleStatus(this.#opts, session)
      return
    }
  }

  /** Re-emit every pending approval for a session (subscribe/resync). */
  replayPending(sessionID: string): void {
    const session = this.#sessions.get(sessionID)
    if (!session) return
    for (const entry of session.pending.values()) {
      this.#opts.emit({ kind: 'approval.requested', approval: entry.approval })
    }
  }

  /** The conversation queue records managed receipts while live state follows native execution events. */
  beginTurn(sessionID: string, inbox: OpencodeInboxUser, { startOnReceipt = true } = {}): string {
    this.track(sessionID)
    const session = this.#state(sessionID)
    const turnId = `oc:turn:${inbox.id}`
    if (!startOnReceipt) {
      emitUserItem(this.#host, session, inbox.id, inbox.payload, inbox.time.created, turnId)
      return turnId
    }
    // The HTTP receipt can arrive after SSE has already started or completed the turn.
    if (!session.running && session.turnId === turnId) return turnId
    if (session.running && session.turnId) {
      // The execution may have started from the inbox event before the HTTP
      // response arrived. If it is this message's turn, re-upserting the user
      // item is harmless (items are keyed by id); a queued message belongs to a
      // later turn and must not be folded into this one.
      if (session.turnId === turnId) {
        emitUserItem(this.#host, session, inbox.id, inbox.payload, inbox.time.created, turnId)
        return session.turnId
      }
      // A queued prompt: its own turn starts when opencode delivers it.
      return turnId
    }
    session.userMessageID = inbox.id
    startLiveTurn(this.#opts, session, inbox.id, inbox.time.created)
    emitUserItem(this.#host, session, inbox.id, inbox.payload, inbox.time.created, turnId)
    return turnId
  }

  /** Rebuild the identity of a native execution that started before this connection. */
  restoreRunning(sessionID: string, turn: TranscriptTurn): void {
    this.track(sessionID)
    const session = this.#state(sessionID)
    if (session.running) return
    session.turnId = turn.id
    session.running = true
    session.status = 'working'
    session.items = new Map(turn.items.map((item) => [item.id, item]))
  }

  clearInactive(active: ReadonlySet<string>): void {
    for (const session of this.#sessions.values()) {
      if (session.turnId && !active.has(session.id)) this.clearFinishedTurn(session.id, session.turnId)
    }
  }

  clearFinishedTurn(sessionID: string, turnId: string): void {
    const session = this.#sessions.get(sessionID)
    if (!session?.running || session.turnId !== turnId) return
    session.running = false
    session.userMessageID = null
    session.status = 'idle'
    clearTransientTurnBuffers(session)
    for (const entry of session.pending.values()) {
      if (entry.approval.turnId === turnId) this.resolve(entry.requestId)
    }
  }

  /** Replay a still-running turn after a reconnect. */
  replayRunning(sessionID: string): void {
    const session = this.#sessions.get(sessionID)
    if (!session?.running || !session.turnId) return
    this.#opts.emit({ kind: 'turn.started', threadId: session.id, turnId: session.turnId })
    this.#opts.emit({ kind: 'session.status', threadId: session.id, status: 'working' })
    for (const item of liveReplayTail(this.itemsFor(sessionID))) {
      this.#opts.emit({ kind: 'item.updated', threadId: session.id, turnId: session.turnId, item })
    }
  }

  handle(frame: OpencodeEventFrame): void {
    const data = frame.data
    const type = frame.type
    if (type === 'session.created') {
      this.#onSessionCreated(data)
      return
    }
    if (type === 'permission.asked') {
      handlePermissionAsked(this.#host, data, frame)
      return
    }
    if (type === 'form.created') {
      handleFormCreated(this.#host, data, frame)
      return
    }
    if (type === 'session.deleted') {
      const id = asString(data.sessionID)
      if (id) this.forget(id)
      return
    }
    if (type === 'session.renamed') {
      const id = asString(data.sessionID)
      const title = asString(data.title)
      if (id && this.#tracked.has(id)) this.#opts.emit({ kind: 'thread.title', threadId: id, title })
      return
    }

    const sessionID = asString(data.sessionID)
    if (!sessionID || !this.#tracked.has(sessionID)) return
    const session = this.#state(sessionID)

    switch (type) {
      case 'session.execution.started':
        if (!session.running && session.userMessageID)
          startLiveTurn(this.#opts, session, session.userMessageID, frame.created)
        else emitStatus(this.#opts, session, 'working')
        return
      case 'session.execution.succeeded':
        endLiveTurn(this.#opts, session, frame.created, 'completed')
        return
      case 'session.execution.failed': {
        const error = asStructuredError(data.error)
        endLiveTurn(this.#opts, session, frame.created, 'failed', error?.message)
        if (error) this.#opts.emit({ kind: 'error', threadId: session.id, message: error.message })
        return
      }
      case 'session.execution.interrupted':
        endLiveTurn(this.#opts, session, frame.created, 'interrupted')
        return
      case 'session.step.started': {
        const model = asRecord(data.model)
        const providerID = model ? asString(model.providerID) : null
        const id = model ? asString(model.id) : null
        const variant = model ? asString(model.variant) : null
        if (providerID && id) {
          session.model = { id, providerID, ...(variant ? { variant } : {}) }
        }
        if (!session.running && session.userMessageID)
          startLiveTurn(this.#opts, session, session.userMessageID, frame.created)
        return
      }
      case 'session.step.ended':
      case 'session.step.failed': {
        const tokens = asTokenUsage(data.tokens)
        if (tokens) handleUsage(this.#host, session, tokens)
        if (type === 'session.step.failed') {
          const error = asStructuredError(data.error)
          if (error) this.#opts.emit({ kind: 'error', threadId: session.id, message: error.message })
        }
        return
      }
      case 'session.text.started':
        handleTextStart(this.#host, session, data)
        return
      case 'session.text.delta':
        handleTextDelta(this.#host, session, data)
        return
      case 'session.text.ended':
        handleTextEnd(this.#host, session, data)
        return
      case 'session.reasoning.started':
        handleReasonStart(this.#host, session, data)
        return
      case 'session.reasoning.delta':
        handleReasonDelta(this.#host, session, data)
        return
      case 'session.reasoning.ended':
        handleReasonEnd(this.#host, session, data)
        return
      case 'session.tool.input.started':
        handleToolInputStart(this.#host, session, data)
        return
      case 'session.tool.input.delta':
        handleToolInputDelta(this.#host, session, data)
        return
      case 'session.tool.input.ended':
        handleToolInputEnd(this.#host, session, data)
        return
      case 'session.tool.called':
        handleToolCalled(this.#host, session, data, frame)
        return
      case 'session.tool.progress':
        handleToolProgress(this.#host, session, data)
        return
      case 'session.tool.success':
        handleToolDone(this.#host, session, data, 'success')
        return
      case 'session.tool.failed':
        handleToolDone(this.#host, session, data, 'failed')
        return
      case 'session.shell.started':
        handleShell(this.#host, session, data, false)
        return
      case 'session.shell.ended':
        handleShell(this.#host, session, data, true)
        return
      case 'session.compaction.started':
        handleCompactionStart(this.#host, session, data, frame)
        return
      case 'session.compaction.delta':
        handleCompactionDelta(session, data)
        return
      case 'session.compaction.ended':
        handleCompactionEnd(this.#host, session, data, 'done')
        return
      case 'session.compaction.failed':
        handleCompactionEnd(this.#host, session, data, 'failed')
        return
      case 'session.retry.scheduled':
        handleRetry(this.#host, session, data)
        return
      case 'session.status':
        handleSessionStatus(this.#opts, session, data)
        return
      case 'session.idle':
        settleStatus(this.#opts, session)
        return
      case 'session.usage.updated':
        handleSessionUsage(this.#host, session, data)
        return
      case 'session.inbox.enqueued':
        handleInbox(this.#host, session, data, false)
        return
      case 'session.inbox.delivered':
        handleInbox(this.#host, session, data, true)
        return
      case 'session.inbox.cancelled':
        if (!session.running && session.userMessageID === asString(data.inboxID)) session.userMessageID = null
        return
      case 'permission.replied':
        resolveById(this.#host, session, asString(data.requestID), PERMISSION_REQUEST_PREFIX)
        return
      case 'form.replied':
      case 'form.cancelled':
        resolveById(this.#host, session, asString(data.id), FORM_REQUEST_PREFIX)
        return
      case 'session.model.selected': {
        const model = asRecord(data.model)
        const id = model ? asString(model.id) : null
        const providerID = model ? asString(model.providerID) : null
        const variant = model ? asString(model.variant) : null
        if (id && providerID) session.model = { id, providerID, ...(variant ? { variant } : {}) }
        return
      }
      default:
        if (!IGNORED_OPENCODE_EVENTS.has(type)) this.#opts.onLog?.(`opencode: ignoring event ${type}`)
    }
  }

  /** The opencode decision for a permission sheet. */
  permissionReply(decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel'): 'once' | 'always' | 'reject' {
    if (decision === 'cancel') return 'reject'
    return decisionToReply(decision)
  }

  /** Turn the phone's positional form answers into opencode's keyed answer. */
  formAnswer(
    requestId: string,
    answers: readonly string[][] | undefined,
  ): Record<string, string | number | boolean | string[]> {
    const entry = this.pending(requestId)
    if (entry?.kind !== 'form') throw new Error(`not a form: ${requestId}`)
    return answersToForm(entry.plan.visible, entry.plan.hidden, answers)
  }

  // ------------------------------------------------------------- sessions

  #state(sessionID: string): LiveSession {
    const found = this.#sessions.get(sessionID)
    if (found) return found
    const created = emptySession(sessionID)
    this.#sessions.set(sessionID, created)
    return created
  }

  #onSessionCreated(data: Record<string, unknown>): void {
    const id = asString(data.sessionID)
    if (!id) return
    const parentID = asString(data.parentID)
    const agent = asString(data.agent)
    if (parentID || (agent && HIDDEN_AGENTS.has(agent))) return
    this.track(id)
  }
}
