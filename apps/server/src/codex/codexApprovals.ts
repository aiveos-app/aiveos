/**
 * Server-request approval handling and settlement for `CodexProvider`.
 */
import type { AgentEvent, ApprovalDecision } from '@aiveos/protocol'
import { UnknownApprovalError } from '../providers/types.js'
import type { ServerRequestContext } from './AppServerClient.js'
import type { CodexContext } from './codexHelpers.js'
import { answersForQuestions, normalizeApproval } from './mapEvents.js'

const KNOWN_APPROVAL_METHODS = [
  'item/commandExecution/requestApproval',
  'item/fileChange/requestApproval',
  'item/permissions/requestApproval',
  'item/tool/requestUserInput',
]

export function handleCodexServerRequest(ctx: CodexContext, reqCtx: ServerRequestContext): void {
  if (reqCtx.method === 'mcpServer/elicitation/request') {
    const params = reqCtx.params as { threadId?: string; serverName?: string } | undefined
    const sessionMcp = params?.threadId ? ctx.resolveSessionMcp?.(params.threadId) : undefined
    if (sessionMcp && params?.serverName === sessionMcp.name) {
      // Isolated Bot sessions already enforce strict Runner-side Grant Token,
      // scope, and human-activity guards inside the scoped AiveOS Bot MCP server.
      reqCtx.respond({ action: 'accept' })
      return
    }
  }

  if (!KNOWN_APPROVAL_METHODS.includes(reqCtx.method)) {
    // Unhandled requests must be refused explicitly — dropping them would
    // hang the turn until the server-side timeout.
    reqCtx.fail(-32601, `aiveos does not implement ${reqCtx.method}`)
    return
  }

  const requestId = String(reqCtx.id)
  const params = reqCtx.params as any
  const approval = normalizeApproval(reqCtx.method, params)
  approval.requestId = requestId

  // Only captured when the payload actually produced a form, so the two
  // stay in lockstep: an answer keyed against questions the phone never
  // rendered would be silently mis-filed.
  const questionIds =
    approval.questions && Array.isArray(params?.questions)
      ? params.questions.map((q: any) => String(q?.id ?? ''))
      : undefined

  ctx.pendingApprovals.set(requestId, { threadId: String(params?.threadId ?? ''), ctx: reqCtx, questionIds })
  if (params.threadId) ctx.status.set(params.threadId, 'waitingApproval')

  ctx.emitEvent({ kind: 'approval.requested', approval } satisfies AgentEvent)
}

export async function answerCodexApproval(
  ctx: CodexContext,
  requestId: string,
  decision: ApprovalDecision,
  answers?: string[][],
): Promise<void> {
  const pending = ctx.pendingApprovals.get(requestId)
  // Typed, not plain: the hub has to tell "this request is gone" (drop the
  // sheet everywhere) from "the answer failed to land" (keep it — the turn is
  // still blocked on it). See `UnknownApprovalError`.
  if (!pending) throw new UnknownApprovalError(requestId)

  if (pending.questionIds) {
    // A question is not a decision: there is no `decision` field in this
    // response at all, and replying `{decision:'accept'}` to it is what made
    // the agent report that the user had not answered. Same gap Claude's
    // `askUser.ts` closes; this is the Codex half of it.
    //
    // An answer that does not line up is sent as `{answers:{}}` — empty
    // rather than fabricated. The request must still be answered or the turn
    // hangs, and the empty map is the honest encoding of "nothing was
    // chosen"; the model is then free to decide for itself.
    pending.ctx.respond({ answers: answersForQuestions(pending.questionIds, answers) ?? {} })
  } else {
    pending.ctx.respond({ decision })
  }
  ctx.pendingApprovals.delete(requestId)
}

export function clearPendingCodexApprovals(ctx: CodexContext): void {
  if (ctx.pendingApprovals.size === 0) return
  const pending = [...ctx.pendingApprovals.entries()]
  ctx.pendingApprovals.clear()
  for (const [requestId, entry] of pending) {
    ctx.emitEvent({
      kind: 'approval.resolved',
      threadId: entry.threadId,
      requestId,
    } satisfies AgentEvent)
  }
}
