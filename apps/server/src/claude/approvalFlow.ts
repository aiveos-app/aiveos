/**
 * Approval request/settlement flow bridging Claude SDK `canUseTool` to clients.
 */
import { randomUUID } from 'node:crypto'
import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk'
import type { ApprovalDecision, ApprovalRequest } from '@aiveos/protocol'
import { UnknownApprovalError } from '../providers/types.js'
import { ASK_USER_TOOL, answersFor, questionsFrom } from './askUser.js'
import type { ClaudeContext, LiveSession, PendingApproval } from './liveState.js'
import { toolDisplayTitle } from './mapUtils.js'

/**
 * Bridge `canUseTool` to the phone.
 *
 * The returned promise is what actually blocks the turn, so two things
 * matter beyond wiring the answer back:
 *  - `opts.signal` MUST be honoured. If the turn is interrupted or the
 *    process is shut down while the sheet is open, an unresolved promise
 *    leaves the CLI waiting and it will not exit.
 *  - `requestId` is the id the phone answers with, so it is what we key on.
 */
export function requestApproval(
  ctx: ClaudeContext,
  session: LiveSession,
  turnId: string,
  toolName: string,
  input: Record<string, unknown>,
  o: any,
): Promise<PermissionResult | null> {
  const requestId = String(o?.requestId ?? o?.toolUseID ?? randomUUID())

  return new Promise<PermissionResult | null>((resolve) => {
    const approval: PendingApproval = {
      requestId,
      sessionId: session.id,
      turnId,
      toolName,
      input,
      suggestions: o?.suggestions,
      toolUseId: typeof o?.toolUseID === 'string' ? o.toolUseID : undefined,
      resolve,
      detach: () => {},
    }
    // The abort signal fires when the turn ends while the user still has the
    // sheet open. It settles the callback through the same path as every
    // other teardown, so the sheet is taken down rather than left to be
    // replayed at the next connection.
    const onAbort = (): void => {
      if (!session.approvals.has(requestId)) return
      settleApproval(ctx, session, approval, 'The turn ended before this was answered.')
    }
    o?.signal?.addEventListener?.('abort', onAbort, { once: true })
    approval.detach = (): void => o?.signal?.removeEventListener?.('abort', onAbort)

    session.approvals.set(requestId, approval)
    session.status = 'waitingApproval'
    session.mapper.noteAwaitingApproval()

    ctx.emitEvent({ kind: 'approval.requested', approval: approvalPayload(approval) })
  })
}

/**
 * Deny one approval and tell the clients it is gone.
 *
 * The `approval.resolved` event is not optional bookkeeping. The hub keeps
 * its pending map — and re-serves it to every client that connects — until it
 * sees one, and the web sheet only comes down on it. Denying the callback
 * without emitting left a sheet on screen that could not be dismissed, came
 * back on every reload, and answered with a nack for the rest of the
 * process's life.
 */
export function settleApproval(
  ctx: ClaudeContext,
  session: LiveSession,
  approval: PendingApproval,
  message: string,
): void {
  session.approvals.delete(approval.requestId)
  approval.detach()
  approval.resolve({ behavior: 'deny', message })
  ctx.emitEvent({ kind: 'approval.resolved', threadId: session.id, requestId: approval.requestId })
}

/**
 * Settle every outstanding approval for a turn, or every one at all when
 * `turnId` is null.
 *
 * An approval denied here never passes through `answerApproval`, which is the
 * only other place that lifts a session out of `waitingApproval` — so without
 * the status reset the session would report `needsAttention` (and show the
 * badge on the list) for the rest of the process's life.
 */
export function settleApprovals(
  ctx: ClaudeContext,
  session: LiveSession,
  turnId: string | null,
  message: string,
): void {
  for (const approval of [...session.approvals.values()]) {
    if (turnId !== null && approval.turnId !== turnId) continue
    settleApproval(ctx, session, approval, message)
  }
  if (session.status !== 'idle' && session.approvals.size === 0 && !session.run && session.pending.length === 0) {
    session.status = 'idle'
    ctx.emitEvent({ kind: 'session.status', threadId: session.id, status: 'idle' })
  }
}

export function approvalPayload(approval: PendingApproval): ApprovalRequest {
  const { toolName, input } = approval
  const isFileTool = ['Edit', 'Write', 'NotebookEdit', 'MultiEdit'].includes(toolName)
  // A question is not a permission request. It arrives through the same
  // callback, but the answer is an option, not a verdict — so it gets its own
  // type, its own buttons, and the questions themselves carried structurally
  // for the sheet to render as a form. `askUser.ts` has the measurements.
  const questions = toolName === ASK_USER_TOOL ? questionsFrom(input) : undefined
  const type: ApprovalRequest['type'] = questions
    ? 'userInput'
    : toolName === 'Bash'
      ? 'command'
      : isFileTool
        ? 'fileChange'
        : 'other'

  // `title` came back undefined on the very first live probe (a Write), so it
  // is a suggestion, not a guarantee — always fall back to our own summary
  // rather than rendering an empty sheet header.
  const title =
    (typeof approval.suggestions === 'object' && (approval as any).title) ||
    toolDisplayTitle(toolName, input) ||
    toolName

  const detail =
    toolName === 'Bash'
      ? String(input?.command ?? '')
      : isFileTool
        ? String(input?.file_path ?? input?.notebook_path ?? '')
        : JSON.stringify(input, null, 2)

  return {
    requestId: approval.requestId,
    threadId: approval.sessionId,
    turnId: approval.turnId,
    // The tool_use id IS our item id suffix, so the approval sheet and the
    // transcript card point at the same thing without extra bookkeeping.
    itemId: `claude:tool:${approval.toolUseId ?? approval.requestId}`,
    type,
    title,
    // The form replaces the JSON dump rather than sitting under it.
    detail: questions ? undefined : detail,
    cwd: null,
    reason: null,
    // No `acceptForSession` for a question: "always allow this" is a rule
    // about a tool, and there is no rule to install — the next question is a
    // different question. The form sends `accept` with the choices attached.
    availableDecisions: questions
      ? ['accept', 'decline', 'cancel']
      : ['accept', 'acceptForSession', 'decline', 'cancel'],
    questions,
  }
}

export async function answerClaudeApproval(
  ctx: ClaudeContext,
  requestId: string,
  decision: ApprovalDecision,
  answers?: string[][],
): Promise<void> {
  for (const session of ctx.sessions.values()) {
    const approval = session.approvals.get(requestId)
    if (!approval) continue

    session.approvals.delete(requestId)
    approval.detach()

    const questions = questionsFrom(approval.input)
    const answer = questions ? answersFor(questions, answers) : null
    const accepting = decision === 'accept' || decision === 'acceptForSession'

    if (accepting && questions && !answer) {
      // Never fall through to `allow` here: an allowed question with no
      // answers is the original bug — the model is told the user did not
      // answer while the phone shows a tap that looked like it worked.
      approval.resolve({
        behavior: 'deny',
        message: 'The question was not answered from AiveOS.',
      })
    } else if (accepting) {
      approval.resolve({
        behavior: 'allow',
        // The answer travels inside the input — that is the only channel the
        // tool reads. Everything else about the call is passed through as-is.
        updatedInput: answer ? { ...approval.input, answers: answer } : approval.input,
        // "accept for session" is exactly the SDK's permission-update path:
        // it supplied suggestions, and applying them is what makes the
        // choice stick instead of asking again for the same tool.
        ...(decision === 'acceptForSession' && approval.suggestions
          ? { updatedPermissions: approval.suggestions as any }
          : {}),
      })
    } else {
      approval.resolve({
        behavior: 'deny',
        message: decision === 'cancel' ? 'Cancelled from AiveOS.' : 'Declined from AiveOS.',
      })
    }

    session.status = 'working'
    session.mapper.noteApprovalResolved()
    ctx.emitEvent({ kind: 'approval.resolved', threadId: session.id, requestId })
    return
  }
  // Typed, not plain: the hub has to tell "this request is gone" (drop the
  // sheet everywhere) from "the answer failed to land" (keep it — the turn is
  // still blocked on it). See `UnknownApprovalError`.
  throw new UnknownApprovalError(requestId)
}

/** Approvals still awaiting an answer, for the hub's replay on connect. */
export function pendingApprovalsFor(ctx: ClaudeContext, sessionId: string): ApprovalRequest[] {
  const session = ctx.sessions.get(sessionId)
  if (!session) return []
  return [...session.approvals.values()].map((a) => approvalPayload(a))
}
