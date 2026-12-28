import { type ContentBlock, RequestError } from '@agentclientprotocol/sdk'
import type { AgentInput } from '@aiveos/protocol'
import { capImages } from '../images/store.js'
import { ProviderDispatchRejectedError } from '../providers/types.js'
import { configureNativeTurn, configurePermission, configureSessionModel } from './agControls.js'
import { getAgyClient, releaseAgyClient } from './agRuntime.js'
import { attachSession, closeNativeSession, discardSession, getAgySession, loadSession } from './agSessions.js'
import {
  confirmTurnDispatch,
  emitSessionStatus,
  finishSessionTurn,
  handleAgyUpdate,
  recordFirstEvent,
} from './agTurnEvents.js'
import {
  type AcpClient,
  type ActiveTurn,
  type AgState,
  clientError,
  modelControl,
  type OpenSession,
  permissionFor,
  type PromptOutcome,
  type TurnOptions,
  unknownModelKey,
  unknownModelWarning,
} from './agTypes.js'
import { closeCli } from './connection.js'
import { acpModelId, supplierModels } from './modelGateway.js'
import { conversationPromptBlock, promptBlocks } from './transcript.js'

export { confirmTurnDispatch, emitSessionStatus, finishSessionTurn, handleAgyUpdate, recordFirstEvent }

function submitTurnPrompt(
  state: AgState,
  session: OpenSession,
  turn: ActiveTurn,
  prompt: ContentBlock[],
  context?: { lesson?: string; handoff?: string },
): void {
  session.history.userInput(prompt)
  const resource = conversationPromptBlock(
    Boolean(session.client.info.agentCapabilities?.promptCapabilities?.embeddedContext),
    turn.dispatchId,
    context?.handoff,
    turn.submitted > 0,
  )
  const content = resource ? [resource, ...prompt] : [...prompt]
  if (context?.lesson) {
    content.push({
      type: 'resource',
      resource: { uri: 'aivememory://context/lessons', mimeType: 'text/plain', text: context.lesson },
    })
  }
  const sequence = ++turn.submitted
  turn.pending++
  if (turn.submittedAt === undefined) turn.submittedAt = performance.now()
  // AGY steers via a concurrent session/prompt. An earlier request may
  // return end_turn or cancelled while the latest prompt is still running.
  // Keep the logical turn alive until every submitted prompt has settled.
  void session.client.connection.agent.request('session/prompt', { sessionId: session.nativeId, prompt: content }).then(
    ({ stopReason }) => {
      if (session.activeTurn === turn) {
        recordFirstEvent(state, session, turn, `prompt_${stopReason}`)
        confirmTurnDispatch(session, turn)
      }
      settleTurnPrompt(state, session, turn, sequence, {
        status: stopReason === 'cancelled' ? 'interrupted' : 'completed',
      })
    },
    (err: unknown) => {
      const error = err instanceof Error ? err.message : String(err)
      const rejected = Boolean(
        sequence === 1 &&
          turn.pending === 1 &&
          turn.dispatchId &&
          !session.history.dispatchedTurn(turn.dispatchId) &&
          err instanceof RequestError &&
          err.code === -32602,
      )
      settleTurnPrompt(state, session, turn, sequence, {
        status: 'failed',
        error,
        rejected,
      })
      if (rejected) {
        try {
          turn.onDispatchRejected?.(error)
        } catch {
          // The conversation service can still resolve the unconfirmed operation.
        }
      }
    },
  )
}

function settleTurnPrompt(
  state: AgState,
  session: OpenSession,
  turn: ActiveTurn,
  sequence: number,
  outcome: PromptOutcome,
): void {
  if (session.activeTurn !== turn || !session.history.live) return
  if (session.client.connection.signal.aborted) {
    finishSessionTurn(state, session, 'failed', 'Antigravity CLI 已断开连接。')
    return
  }
  turn.pending--
  if (outcome.error && (turn.pending > 0 || sequence !== turn.submitted)) {
    session.history.error(outcome.error)
    outcome.reported = true
  }
  if (sequence === turn.submitted) turn.latestOutcome = outcome
  if (turn.cancelling && outcome.status === 'interrupted') turn.cancelled = true
  if (turn.pending > 0) return

  const result = turn.latestOutcome ?? outcome
  // AGY can stream an executor failure as text and still return end_turn.
  const modelLookupFailed =
    unknownModelKey.test(result.error ?? '') ||
    session.history.turn?.items.some(
      (item) => item.kind === 'message' && item.role === 'assistant' && unknownModelWarning.test(item.text),
    )
  if (modelLookupFailed) session.modelLookupFailed = true
  if (result.status !== 'failed' || modelLookupFailed || result.rejected) {
    try {
      state.journal.clear(session.summary.id)
    } catch {
      /* Recover the unconfirmed entry later. */
    }
  }
  if (modelLookupFailed && !turn.cancelled && result.status !== 'interrupted') {
    const hint = 'Antigravity CLI 无法解析当前模型。再次发送时会重新连接原会话。'
    finishSessionTurn(state, session, 'failed', result.error && !result.reported ? `${result.error}\n${hint}` : hint)
    return
  }
  finishSessionTurn(
    state,
    session,
    turn.cancelled ? 'interrupted' : result.status,
    result.reported ? undefined : result.error,
  )
}

async function selectSessionForTurn(state: AgState, session: OpenSession, opts: TurnOptions): Promise<void> {
  const isBotSession = Boolean(state.opts.resolveSessionMcp?.(session.summary.id))
  const policy = isBotSession ? 'on-request' : permissionFor(opts)
  let model = opts.model || session.summary.model || undefined
  if (session.client.gateway && opts.effort) {
    // Older web clients sent the base model and effort separately.
    const variant = `${model}-${opts.effort}`
    if (supplierModels(state.opts.profile?.()).includes(variant)) model = variant
    else if (!model?.endsWith(`-${opts.effort}`)) throw clientError('请选择供应商提供的完整模型 ID。', 400)
  }
  const unattended = policy === 'never'
  const nativeModel = modelControl(session.options, session.legacyModels)
  if (
    !session.modelLookupFailed &&
    (session.client.gateway || !nativeModel || nativeModel.choices.length) &&
    session.client.unattended === unattended &&
    (!session.client.gateway || !model || session.client.gateway.byAcpId.has(acpModelId(model)))
  ) {
    if (session.client.gateway) await configureSessionModel(state, session, { model })
    else await configureNativeTurn(state, session, opts)
    await configurePermission(state, session, policy)
    return
  }
  if (!session.client.info.agentCapabilities?.sessionCapabilities?.close)
    throw clientError('当前 Antigravity CLI 不支持切换执行进程。', 400)
  // Keep the native session ID and the transcript already displayed on the phone.
  const previous = session.summary.model
  const previousClient = session.client
  // Do not bring up another front until the old worker has acknowledged close.
  await closeNativeSession(session)
  let next: AcpClient | undefined
  let attached = false
  const isolatedSwitch = Boolean(session.modelLookupFailed)
  try {
    next = await getAgyClient(state, model, unattended, isolatedSwitch)
    if (state.opened.get(session.summary.id) !== session) throw new Error('Antigravity CLI 已断开连接。')
    session.client = next
    session.options = []
    session.mode = undefined
    session.legacyModels = undefined
    await attachSession(state, session, false)
    attached = true
    if (next.gateway) await configureSessionModel(state, session, { model })
    else await configureNativeTurn(state, session, opts, previous)
    await configurePermission(state, session, policy)
    session.modelLookupFailed = false
  } catch (err) {
    // A fresh worker can attach successfully while its model catalogue is
    // empty or a requested model is unavailable. Keep the loaded history
    // and let the next send retry configuration or reattach without replay.
    if (attached && next && !next.gateway && !session.stale && !next.connection.signal.aborted) throw err
    if (state.opened.get(session.summary.id) === session) {
      session.summary.model = previous
      if (next && session.client === next) {
        try {
          await discardSession(state, session)
        } catch {
          if (isolatedSwitch) await closeCli(next.connection)
        }
      } else {
        // The previous worker was closed, but launching its replacement failed.
        state.opened.delete(session.summary.id)
      }
    }
    throw err
  } finally {
    await releaseAgyClient(state, previousClient)
    if (next) await releaseAgyClient(state, next)
  }
}

export async function findAgyDispatchedTurn(
  state: AgState,
  id: string,
  dispatchId: string,
): Promise<{ turnId: string } | null> {
  if (!(await getAgySession(state, id))) return null
  const existing = state.opened.get(id)
  const session =
    existing &&
    !existing.client.connection.signal.aborted &&
    (existing.starting || existing.history.live || existing.history.dispatchedTurn(dispatchId))
      ? existing
      : await loadSession(state, id, { checkHistory: true, replay: true })
  const turn = session.history.dispatchedTurn(dispatchId)
  return turn ? { turnId: turn.id } : null
}

export async function getAgyDispatchedTranscriptTurn(
  state: AgState,
  id: string,
  dispatchId: string,
  nativeTurnId: string,
  input?: AgentInput[],
) {
  if (!(await getAgySession(state, id))) return null
  const existing = state.opened.get(id)
  const session =
    existing &&
    !existing.client.connection.signal.aborted &&
    (existing.starting || existing.history.live || existing.history.dispatchedTurn(dispatchId))
      ? existing
      : await loadSession(state, id, { checkHistory: true, replay: true })
  const turn = session.history.dispatchedTurn(dispatchId)
  if (turn?.id !== nativeTurnId) return null
  const firstUser = turn.items.find((item) => item.kind === 'message' && item.role === 'user')
  if (firstUser?.kind !== 'message' || firstUser.images?.length || !state.images || !input) return turn
  // AGY 1.x sends images to the model but drops them from ACP history replay.
  const store = state.images
  const images = capImages(input)
    .map((part) => (part.type === 'image' ? store.put(part.url) : null))
    .filter((token): token is string => token !== null)
  if (!images.length) return turn
  return { ...turn, items: turn.items.map((item) => (item === firstUser ? { ...firstUser, images } : item)) }
}

export async function startAgyTurn(state: AgState, id: string, input: AgentInput[], opts: TurnOptions = {}) {
  let starting: OpenSession | undefined
  let submitted = false
  try {
    if (state.stopping) throw clientError('Antigravity 正在关闭，请稍后重试。', 409)
    const isBotSession = Boolean(state.opts.resolveSessionMcp?.(id))
    const policy = isBotSession ? 'on-request' : permissionFor(opts)
    const startedAt = performance.now()
    const previousSession = state.opened.get(id)
    const session = await loadSession(state, id, {
      checkHistory: false,
      replay: false,
      unattended: policy === 'never',
      model: opts.model,
    })
    if (session.starting || session.history.live) throw clientError('此 Antigravity 会话正在运行。', 409)
    if (state.recovering || state.closing.has(id) || state.loading.has(id) || state.opened.get(id) !== session)
      throw clientError('此 Antigravity 会话正在重新连接，请重试。', 409)
    session.starting = true
    starting = session
    const configurationStartedAt = performance.now()
    const previousClient = session.client
    await selectSessionForTurn(state, session, opts)
    const configuredAt = performance.now()
    const capabilities = session.client.info.agentCapabilities?.promptCapabilities
    const prompt = promptBlocks(input, Boolean(capabilities?.image))
    const lessonContext =
      capabilities?.embeddedContext && session.historyLoaded && session.history.turns.length === 0
        ? opts.lessonContext
        : undefined
    const { connection } = session.client
    if (state.opened.get(id) !== session || connection.signal.aborted) throw new Error('Antigravity CLI 已断开连接。')
    if (state.stopping) throw clientError('Antigravity 正在关闭，请稍后重试。', 409)
    state.journal.mark(id)
    session.client.gateway?.enableGeneration()
    session.history.live = true
    const turnId = session.history.begin(opts.dispatchId)
    const turn: ActiveTurn = {
      submitted: 0,
      pending: 0,
      startedAt,
      cancelling: false,
      cancelled: false,
      dispatchId: opts.dispatchId,
      onDispatchAccepted: opts.onDispatchAccepted,
      onDispatchRejected: opts.onDispatchRejected,
    }
    session.activeTurn = turn
    session.summary.updatedAt = Date.now()
    session.summary.preview = input.find((p) => p.type === 'text')?.text.slice(0, 180) ?? ''
    if (!session.summary.title) session.summary.title = session.summary.preview.slice(0, 80)
    emitSessionStatus(state, id)
    submitted = true
    submitTurnPrompt(state, session, turn, prompt, { lesson: lessonContext, handoff: opts.handoffContext })
    state.opts.onTurnTiming?.({
      threadId: id,
      turnId,
      loadMs: Math.round(configurationStartedAt - startedAt),
      configureMs: Math.round(configuredAt - configurationStartedAt),
      totalMs: Math.round(performance.now() - startedAt),
      reusedSession: session === previousSession,
      switchedProcess: session.client !== previousClient,
    })
    return { turnId, ...(opts.dispatchId ? { nativeAccepted: false } : {}) }
  } catch (error) {
    if (opts.dispatchId && !submitted) {
      throw new ProviderDispatchRejectedError(error instanceof Error ? error.message : String(error), {
        cause: error,
      })
    }
    throw error
  } finally {
    if (starting) starting.starting = false
  }
}

function runningTurn(state: AgState, id: string, turnId: string) {
  const session = state.opened.get(id)
  if (
    !session?.activeTurn ||
    !session.history.live ||
    session.history.turn?.id !== turnId ||
    session.client.connection.signal.aborted
  )
    throw clientError('Antigravity 回合已结束。', 409)
  return { session, turn: session.activeTurn, ...session.client }
}

export async function steerAgyTurn(state: AgState, id: string, turnId: string, input: AgentInput[]): Promise<void> {
  const { session, info, turn } = runningTurn(state, id, turnId)
  if (turn.cancelling || state.stopping) throw clientError('Antigravity 回合正在停止，请稍后重试。', 409)
  if (state.approvals.pendingStatus(id) === 'waitingInput')
    throw clientError('Antigravity 正在等待回答，请先在提问卡片中提交答复。', 409)
  const prompt = promptBlocks(input, Boolean(info.agentCapabilities?.promptCapabilities?.image))
  submitTurnPrompt(state, session, turn, prompt)
}

export async function interruptAgyTurn(state: AgState, id: string, turnId: string): Promise<void> {
  const { session, turn, connection } = runningTurn(state, id, turnId)
  if (turn.cancelling) return
  turn.cancelling = true
  try {
    await connection.agent.notify('session/cancel', { sessionId: session.nativeId })
  } catch (error) {
    turn.cancelling = false
    throw error
  }
  if (session.activeTurn === turn) state.approvals.clear(id)
}
