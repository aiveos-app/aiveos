import type { ClientConnection, SessionNotification } from '@agentclientprotocol/sdk'
import type { SessionStatus, TurnStatus } from '@aiveos/protocol'
import { applySessionControls } from './agControls.js'
import { type ActiveTurn, type AgState, historyRevisionOf, type OpenSession, publicId } from './agTypes.js'

export function handleAgyUpdate(
  state: AgState,
  { sessionId, update }: SessionNotification,
  connection: ClientConnection,
): void {
  const id = publicId(sessionId)
  const session = state.opened.get(id)
  if (!session || session.client.connection !== connection) return
  if (
    session.activeTurn &&
    (update.sessionUpdate === 'user_message_chunk' ||
      update.sessionUpdate === 'agent_message_chunk' ||
      update.sessionUpdate === 'agent_thought_chunk' ||
      update.sessionUpdate === 'tool_call')
  ) {
    recordFirstEvent(state, session, session.activeTurn, update.sessionUpdate)
    confirmTurnDispatch(session, session.activeTurn)
  }
  switch (update.sessionUpdate) {
    case 'session_info_update':
      if (update.title && !state.prefs.get(id)?.title) {
        session.summary.title = update.title
        if (session.history.live) state.emit({ kind: 'thread.title', threadId: id, title: update.title })
      }
      if (!session.history.live && !session.starting)
        session.historyRevision = historyRevisionOf(state, session.nativeId)
      break
    case 'config_option_update':
      applySessionControls(state, session, update)
      break
    case 'current_mode_update':
      if (session.mode) session.mode.currentModeId = update.currentModeId
      break
    case 'available_commands_update':
      session.commands = update.availableCommands.map((c) => c.name.replace(/^\//, ''))
      if (session.history.live) state.emit({ kind: 'commands.updated', threadId: id, commands: session.commands })
      break
    default:
      if (session.history.live || state.loading.has(id)) session.history.update(update)
  }
}

export function emitSessionStatus(state: AgState, id: string): void {
  const session = state.opened.get(id)
  if (!session) return
  const status: SessionStatus = state.approvals.pendingStatus(id) ?? (session.history.live ? 'working' : 'idle')
  session.summary.status = status
  session.summary.needsAttention = status === 'waitingApproval' || status === 'waitingInput'
  state.emit({ kind: 'session.status', threadId: id, status })
}

export function recordFirstEvent(state: AgState, session: OpenSession, turn: ActiveTurn, eventType: string): void {
  if (turn.firstEventRecorded || turn.submittedAt === undefined) return
  const current = session.history.turn
  if (!current) return
  turn.firstEventRecorded = true
  const now = performance.now()
  state.opts.onTurnFirstEvent?.({
    threadId: session.summary.id,
    turnId: current.id,
    firstEventMs: Math.round(now - turn.submittedAt),
    totalSinceStartMs: Math.round(now - turn.startedAt),
    eventType,
  })
}

export function finishSessionTurn(state: AgState, session: OpenSession, status: TurnStatus, error?: string): void {
  session.activeTurn = undefined
  session.history.finish(status, error)
  session.history.live = false
  const now = Date.now()
  session.finishedAt = now
  session.historyRevision = historyRevisionOf(state, session.nativeId)
  state.approvals.clear(session.summary.id)
  session.summary.updatedAt = session.touched = now
  emitSessionStatus(state, session.summary.id)
}

export function confirmTurnDispatch(session: OpenSession, turn: ActiveTurn): void {
  const { dispatchId, onDispatchAccepted } = turn
  if (!dispatchId || session.history.dispatchedTurn(dispatchId)) return
  const current = session.history.turn
  if (!current) return
  session.history.confirmDispatch(dispatchId)
  try {
    onDispatchAccepted?.(current.id)
  } catch {
    // Reconciliation can still use the native receipt if saving it failed.
  }
}
