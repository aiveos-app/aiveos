/**
 * Turn execution, steering, interruption, notification handling, transcript
 * pagination, and dispatched-turn lookup for `CodexProvider`.
 */
import type { AgentInput, AgentItem, SessionSummary, Transcript, TranscriptTurn } from '@aiveos/protocol'
import { capImages } from '../images/store.js'
import { ProviderDispatchRejectedError, SessionNotFoundError, type TurnOptions } from '../providers/types.js'
import { isUnknownThreadError, isUnmaterializedThreadError, toCodexInput, type CodexContext } from './codexHelpers.js'
import { getCodexSession, resumeCodexSession } from './codexSessions.js'
import { codexItemPage, turnTime, type HistoryTurn } from './itemPage.js'
import { codexHandoffText, mapNotification, mapThreadStatus, normalizeItem } from './mapEvents.js'
import { isApprovalPolicy, mergePermission, sandboxPolicyFor } from './permission.js'

// ------------------------------------------------------------ notifications

export function handleCodexNotification(ctx: CodexContext, method: string, params: any): void {
  if (method === 'account/updated') ctx.quota.clear()
  if (method === 'account/rateLimits/updated') ctx.quota.update(params?.rateLimits)
  if (method === 'item/started' || method === 'item/completed') {
    const dispatchId = params?.item?.clientId
    if (
      params?.item?.type === 'userMessage' &&
      typeof dispatchId === 'string' &&
      typeof params.threadId === 'string' &&
      typeof params.turnId === 'string'
    ) {
      ctx.rememberDispatch(params.threadId, dispatchId, params.turnId)
    }
  }
  if (
    method === 'warning' &&
    typeof params?.message === 'string' &&
    /^Model metadata for .+ not found\. Defaulting to fallback metadata\b/.test(params.message)
  ) {
    ctx.notice(`Codex: ${params.message}`)
    return
  }
  // Track status locally so session lists can badge "needs attention"
  // without polling every thread.
  if (method === 'thread/status/changed' && params?.threadId) {
    ctx.status.set(params.threadId, mapThreadStatus(params.status))
    if (params.status?.type === 'notLoaded') ctx.attached.delete(params.threadId)
    else ctx.attached.add(params.threadId)
  }
  // Images are stored here, on the one funnel every live event passes
  // through, so a raw data URL can never reach an AgentEvent. Same call for
  // `item/started` and `item/completed` — the latter replaces the former
  // wholesale, so resolving in only one of them would blank the thumbnail.
  let event = mapNotification(method, params, ctx.imageOptions())
  // The app-server records no time on a message item. A user message
  // echoed while a turn runs (a steer) is its own bubble, so it gets the
  // moment it was accepted rather than the turn's start. Stamped here, on
  // the one funnel live events pass through, and only when the item is a
  // user message: `normalizeItem` is shared with the history read, where
  // "now" would be a fabrication.
  if (
    event &&
    (event.kind === 'item.started' || event.kind === 'item.updated' || event.kind === 'item.completed') &&
    event.item.kind === 'message' &&
    event.item.role === 'user'
  ) {
    event = { ...event, item: { ...event.item, at: event.item.at ?? Date.now() } }
  }
  if (event) {
    if ('threadId' in event && event.threadId) {
      if (event.kind === 'error' && event.willRetry) {
        ctx.retryNotices.set(event.threadId, event)
        if (event.turnId) {
          const item = ctx.retryHistory.add({ ...event, threadId: event.threadId, turnId: event.turnId })
          ctx.emitEvent({ kind: 'item.updated', threadId: event.threadId, turnId: event.turnId, item })
        }
      } else if (
        event.kind === 'delta' ||
        event.kind === 'turn.started' ||
        event.kind === 'turn.completed' ||
        event.kind === 'error'
      ) {
        ctx.retryNotices.delete(event.threadId)
      }
    }
    // The app-server resolves a request by itself sometimes — the turn is
    // interrupted, or the client that was being asked goes away. The
    // resulting `approval.resolved` is broadcast like any other, but the
    // pending entry has to go too, or `answerApproval` keeps accepting an
    // answer for a request that no longer exists.
    if (event.kind === 'approval.resolved') ctx.clearApproval(event.requestId)
    ctx.emitEvent(event)
  }
}

// --------------------------------------------------------------- transcript

export async function getCodexTranscript(
  ctx: CodexContext,
  threadId: string,
  opts: { limit?: number; cursor?: string; targetItems?: number } = {},
): Promise<Transcript | null> {
  const session = await getCodexSession(ctx, threadId)
  if (!session) return null

  if (opts.targetItems && opts.targetItems > 0) {
    return transcriptByItems(ctx, session, threadId, Math.floor(opts.targetItems), opts.cursor)
  }

  let res: any
  let turns: TranscriptTurn[]
  try {
    // `nextCursor` from an earlier descending page continues after its
    // last turn, which is the older page the phone asked for. Without one
    // this is the newest page, exactly as before.
    ;({ res, turns } = await listTurns(ctx, threadId, opts.limit ?? 30, opts.cursor))
  } catch (err) {
    // The server refuses to list turns on a thread that has none, rather
    // than returning an empty page. An empty transcript is the correct
    // answer for a session the user just created and has not messaged yet.
    if (isUnmaterializedThreadError(err)) return { session, turns: [], nextCursor: null }
    throw err
  }

  // The server returns newest-first; the UI renders oldest-first.
  turns.reverse()

  // A cursored page that came back empty must not hand the same cursor back:
  // repeating it would make the client ask forever. Only a fresh (cursorless)
  // page may legitimately be empty and still carry a cursor.
  const nextCursor = opts.cursor && turns.length === 0 ? null : (res?.nextCursor ?? null)
  return {
    session,
    turns,
    nextCursor,
    ...(nextCursor ? { hasMore: true } : {}),
  }
}

async function transcriptByItems(
  ctx: CodexContext,
  session: SessionSummary,
  threadId: string,
  limit: number,
  cursor?: string,
): Promise<Transcript> {
  try {
    const page = await codexItemPage(
      (method, params) => ctx.client.request(method, params),
      threadId,
      limit,
      cursor,
      (item) => normalizeItem(item, ctx.imageOptions()),
      (turn) => turnDiagnostics(ctx, threadId, turn),
    )
    return { session, ...page }
  } catch (err) {
    if (isUnmaterializedThreadError(err)) return { session, turns: [], nextCursor: null }
    throw err
  }
}

function turnDiagnostics(ctx: CodexContext, threadId: string, turn: HistoryTurn): AgentItem[] {
  const retry = ctx.retryHistory.get(threadId, turn.id)
  const items: AgentItem[] = retry ? [retry] : []
  if (turn.status === 'failed' || turn.error) {
    items.push({
      kind: 'error',
      id: `turn-error:${turn.id}`,
      message: turn.error?.message || '代理执行失败，未返回具体原因。',
    })
  }
  return items
}

/** One descending page of turns, mapped, still newest-first. */
async function listTurns(
  ctx: CodexContext,
  threadId: string,
  limit: number,
  cursor: string | undefined,
): Promise<{ res: any; turns: TranscriptTurn[] }> {
  const res: any = await ctx.client.request('thread/turns/list', {
    threadId,
    limit,
    sortDirection: 'desc',
    itemsView: 'full',
    ...(cursor ? { cursor } : {}),
  })
  const turns: TranscriptTurn[] = (res?.data ?? []).map((turn: any) => ({
    id: turn.id,
    status: turn.status,
    items: [
      ...(turn.items ?? []).map((item: unknown) => normalizeItem(item, ctx.imageOptions())),
      ...turnDiagnostics(ctx, threadId, turn),
    ],
    startedAt: turnTime(turn.startedAt),
    completedAt: turnTime(turn.completedAt),
    durationMs: turn.durationMs ?? null,
  }))
  return { res, turns }
}

// -------------------------------------------------------------------- turns

export async function findCodexDispatchedTurn(
  ctx: CodexContext,
  threadId: string,
  dispatchId: string,
): Promise<{ turnId: string } | null> {
  const cached = ctx.acceptedDispatches.get(JSON.stringify([threadId, dispatchId]))
  if (cached) return { turnId: cached }
  try {
    const result = await ctx.client.request<{
      data?: { id: string; items?: { type: string; clientId?: string }[] }[]
    }>('thread/turns/list', { threadId, limit: 16, sortDirection: 'desc', itemsView: 'full' })
    const turn = result.data?.find((entry) =>
      entry.items?.some((item) => item.type === 'userMessage' && item.clientId === dispatchId),
    )
    if (typeof turn?.id !== 'string' || !turn.id) return null
    ctx.rememberDispatch(threadId, dispatchId, turn.id)
    return { turnId: turn.id }
  } catch (err) {
    if (isUnmaterializedThreadError(err) || isUnknownThreadError(err)) return null
    throw err
  }
}

export async function startCodexTurn(
  ctx: CodexContext,
  threadId: string,
  rawInput: AgentInput[],
  opts?: TurnOptions,
): Promise<{ turnId: string; nativeAccepted?: boolean }> {
  // A profile/model switch can leave an old saved thread readable but not
  // loaded after its first resume was rejected. Re-resume only when the
  // caller selected a model (to apply that choice) or when this app-server
  // process has never attached the thread; ordinary turns keep the existing
  // attachment. `status` is deliberately not used here: a durable
  // `thread/list` result tells us the status, but does not load the thread.
  // A durable summary is enough for viewing history, but sending requires
  // a loaded thread. Preserve a resume failure (e.g. provider mismatch)
  // rather than replacing it with turn/start's misleading not-found error.
  if (opts?.model || !ctx.attached.has(threadId)) {
    try {
      const session = await resumeCodexSession(ctx, threadId, { model: opts?.model, requireLoaded: true })
      if (!session) throw new SessionNotFoundError(threadId)
    } catch (err) {
      if (!opts?.dispatchId) throw err
      throw new ProviderDispatchRejectedError(err instanceof Error ? err.message : String(err), { cause: err })
    }
  }
  // The app-server will accept any number of images; the cap is ours, and it
  // has to be applied here rather than only when the transcript is read back,
  // or the phone shows a picture the agent never got.
  const input = capImages(rawInput)
  const supportsContext = ctx.supportsLessonContext()
  const handoff = opts?.handoffContext
  if (handoff && !supportsContext) input.unshift({ type: 'text', text: codexHandoffText(handoff) })
  // `threadId` is added by `threadRpc` below, which needs it out of the
  // payload to name the thread in a not-found error.
  const payload: Record<string, any> = {
    input: input.map(toCodexInput),
    // Request a displayable reasoning summary. Without this override Codex
    // may emit an empty reasoning item, leaving the UI with a blank card.
    summary: 'detailed',
  }
  if (supportsContext && (opts?.lessonContext || handoff)) {
    const additionalContext: Record<string, { kind: 'untrusted'; name: string; value: string }> = {}
    if (opts?.lessonContext) {
      additionalContext['aiveos.lessons'] = { kind: 'untrusted', name: 'aiveos_lessons', value: opts.lessonContext }
    }
    if (handoff) additionalContext['aiveos.handoff'] = { kind: 'untrusted', name: 'aiveos_handoff', value: handoff }
    payload.additionalContext = additionalContext
  }
  if (opts?.dispatchId) payload.clientUserMessageId = opts.dispatchId
  if (opts?.model) payload.model = opts.model
  if (opts?.effort) payload.effort = opts.effort
  // Same gate as `createSession`, and for the same reason: an unrecognized
  // value must not reach the app-server, because the pairing side of this turn
  // (below) would refuse to record it and the two would drift apart. `'auto'`
  // is the value that makes this reachable — it is Claude's, and the composer
  // only offers it there — so for Codex it is a silent no-op rather than an
  // undefined behaviour on the thread.
  const isBotSession = Boolean(ctx.resolveSessionMcp?.(threadId))
  const effectiveSandbox = isBotSession ? 'read-only' : opts?.sandbox
  if (isApprovalPolicy(opts?.approvalPolicy)) payload.approvalPolicy = opts.approvalPolicy
  if (effectiveSandbox) payload.sandboxPolicy = sandboxPolicyFor(effectiveSandbox)
  // Record what this turn hands the app-server — the MERGED pair, not `opts`.
  // Only the fields actually sent are applied by the server, so a sandbox-only
  // turn leaves the thread's approval policy as it was; storing `opts` would
  // remember a combination the machine never received. Written before the
  // await, which keeps the recorded order equal to the call order — after it,
  // two overlapping turns could both read the old value and the later write
  // would discard the earlier turn's half. A turn that then fails records what
  // we tried to send, which is the card already on screen and what the next
  // message re-asserts anyway.
  const pair = mergePermission(ctx.remembered(threadId), {
    sandbox: effectiveSandbox,
    approvalPolicy: opts?.approvalPolicy,
  })
  if (pair) ctx.prefs.set(threadId, { sandbox: pair.sandbox, approvalPolicy: pair.approvalPolicy })
  let turnId: string
  try {
    const response = await startNativeTurn(ctx, threadId, payload)
    if (typeof response?.turn?.id !== 'string' || !response.turn.id) {
      throw new Error('Codex did not return a native turn ID')
    }
    turnId = response.turn.id
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code
    if (
      opts?.dispatchId &&
      (err instanceof SessionNotFoundError || code === -32600 || code === -32601 || code === -32602)
    ) {
      throw new ProviderDispatchRejectedError(err instanceof Error ? err.message : String(err), { cause: err })
    }
    throw err
  }
  if (!opts?.dispatchId) return { turnId }
  ctx.rememberDispatch(threadId, opts.dispatchId, turnId)
  return { turnId, nativeAccepted: true }
}

async function startNativeTurn(
  ctx: CodexContext,
  threadId: string,
  payload: Record<string, unknown>,
): Promise<{ turn?: { id?: string } }> {
  try {
    return await ctx.threadRpc(threadId, 'turn/start', payload)
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code
    if (
      !payload.clientUserMessageId ||
      (code !== -32600 && code !== -32602) ||
      !(err instanceof Error) ||
      !/(?:unknown|unrecognized|unexpected) (?:field|parameter).*\bclientUserMessageId\b/i.test(err.message)
    )
      throw err
    // This old app-server rejected the parameter before accepting any turn.
    const { clientUserMessageId: _receipt, ...compatiblePayload } = payload
    return ctx.threadRpc(threadId, 'turn/start', compatiblePayload)
  }
}

export async function steerCodexTurn(
  ctx: CodexContext,
  threadId: string,
  turnId: string,
  rawInput: AgentInput[],
): Promise<void> {
  await ctx.threadRpc(threadId, 'turn/steer', {
    expectedTurnId: turnId,
    input: capImages(rawInput).map(toCodexInput),
  })
}

export async function interruptCodexTurn(ctx: CodexContext, threadId: string, turnId: string): Promise<void> {
  await ctx.threadRpc(threadId, 'turn/interrupt', { turnId })
}
