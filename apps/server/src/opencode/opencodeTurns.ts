import type { AgentInput } from '@aiveos/protocol'
import { capImages } from '../images/store.js'
import { ProviderDispatchRejectedError, type TurnOptions } from '../providers/types.js'
import { OpencodeHttpError } from './client.js'
import { ensureOpencodeService, waitOpencodeConnected } from './opencodeReplay.js'
import { getOpencodeSession } from './opencodeSessions.js'
import {
  ACTIVE_TTL_MS,
  confirmOpencodeDispatch,
  fetchOpencodeMessagePage,
  joinText,
  LESSON_ENTRY_TIMEOUT_MS,
  notFoundOr,
  promptFiles,
  requireClient,
  resolveOpencodeModelRef,
  supportsLessonContextOf,
  type LessonEntry,
  type OpencodeState,
  type PendingDispatch,
} from './opencodeShared.js'
import { cardFromPair, pairFor, rulesetFor } from './permission.js'
import { findDispatchMessage, findTranscriptTurn, promptBody } from './transcript.js'
import type { OpencodeInboxUser } from './types.js'

export function hasPendingOpencodeTurnWork(state: OpencodeState, sessionId: string): boolean {
  return (
    state.dispatches.has(sessionId) ||
    state.mapper.isRunning(sessionId) ||
    state.mapper.pendingFor(sessionId).length > 0 ||
    (Date.now() - state.activeAt < ACTIVE_TTL_MS && state.active.has(sessionId))
  )
}

export async function findOpencodeDispatchedTurn(
  state: OpencodeState,
  sessionId: string,
  dispatchId: string,
): Promise<{ turnId: string } | null> {
  await ensureOpencodeService(state)
  const inFlight = state.dispatches.get(sessionId)
  if (inFlight?.id === dispatchId && inFlight.turnId) return { turnId: inFlight.turnId }
  try {
    const inbox = await requireClient(state)
      .get<{ data: OpencodeInboxUser[] }>(`/api/session/${encodeURIComponent(sessionId)}/inbox`)
      .catch((error: unknown) => {
        if (error instanceof OpencodeHttpError && [404, 405].includes(error.status)) return null
        throw error
      })
    const queued = inbox?.data?.find(
      (entry) => entry.type === 'user' && entry.payload?.metadata?.aiveosDispatchId === dispatchId,
    )
    const id =
      queued?.id ?? (await findDispatchMessage((page) => fetchOpencodeMessagePage(state, sessionId, page), dispatchId))
    return id ? { turnId: `oc:turn:${id}` } : null
  } catch (error) {
    if (error instanceof OpencodeHttpError && error.status === 404) return null
    throw error
  }
}

export async function getOpencodeDispatchedTranscriptTurn(
  state: OpencodeState,
  sessionId: string,
  _dispatchId: string,
  nativeTurnId: string,
  input?: AgentInput[],
) {
  await ensureOpencodeService(state)
  const cwd = state.cwd.get(sessionId) ?? (await getOpencodeSession(state, sessionId))?.cwd
  const turn = await findTranscriptTurn((page) => fetchOpencodeMessagePage(state, sessionId, page), nativeTurnId, {
    cwd,
    images: state.images,
  })
  if (turn && turn.status !== 'inProgress') state.mapper.clearFinishedTurn(sessionId, turn.id)
  if (!turn || !input || !state.images) return turn
  const user = turn.items.find((item) => item.kind === 'message' && item.role === 'user')
  if (user?.kind !== 'message' || user.images?.length) return turn
  const images = state.images
  const tokens = capImages(input)
    .map((part) => (part.type === 'image' ? images.put(part.url) : null))
    .filter((token): token is string => token !== null)
  return tokens.length
    ? { ...turn, items: turn.items.map((item) => (item === user ? { ...user, images: tokens } : item)) }
    : turn
}

export async function startOpencodeTurn(
  state: OpencodeState,
  sessionId: string,
  input: AgentInput[],
  opts: TurnOptions = {},
): Promise<{ turnId: string }> {
  if (!opts.dispatchId) return submitOpencodeTurn(state, sessionId, input, opts)
  if (
    opts.sandbox === 'read-only' ||
    (opts.approvalPolicy && !['on-request', 'never'].includes(opts.approvalPolicy)) ||
    (opts.sandbox &&
      opts.approvalPolicy &&
      (opts.sandbox === 'danger-full-access') !== (opts.approvalPolicy === 'never'))
  ) {
    throw new ProviderDispatchRejectedError('请为 OpenCode 选择支持的权限模式。')
  }
  if (hasPendingOpencodeTurnWork(state, sessionId))
    throw new ProviderDispatchRejectedError('OpenCode 会话仍在运行，请待结束后重试。')
  const dispatch: PendingDispatch = { id: opts.dispatchId, accepted: opts.onDispatchAccepted }
  state.dispatches.set(sessionId, dispatch)
  try {
    return await submitOpencodeTurn(state, sessionId, input, opts, dispatch)
  } catch (error) {
    const rejected = error instanceof OpencodeHttpError && [400, 401, 404, 409, 422].includes(error.status)
    if (!dispatch.turnId && (!dispatch.submitted || rejected)) {
      throw new ProviderDispatchRejectedError(error instanceof Error ? error.message : String(error), {
        cause: error,
      })
    }
    throw error
  } finally {
    state.dispatches.delete(sessionId)
  }
}

async function submitOpencodeTurn(
  state: OpencodeState,
  sessionId: string,
  input: AgentInput[],
  opts: TurnOptions,
  dispatch?: PendingDispatch,
) {
  await ensureOpencodeService(state)
  await waitOpencodeConnected(state, 2_000)
  const previousEntry = state.lessonEntries.get(sessionId)
  if (previousEntry?.cleanupPending) {
    await clearOpencodeLessonEntry(state, sessionId, previousEntry)
  }
  state.mapper.track(sessionId)
  const card = cardFromPair(opts.sandbox, opts.approvalPolicy)
  const model = resolveOpencodeModelRef(state, opts.model)
  const variant = opts.effort && opts.effort !== 'default' ? opts.effort : undefined

  // Agent first: switching it may reset session-level rules, so the
  // permission PATCH must be the last write before the prompt.
  await requireClient(state).post(`/api/session/${encodeURIComponent(sessionId)}/agent`, { agent: 'build' })
  if (model) {
    await requireClient(state).post(`/api/session/${encodeURIComponent(sessionId)}/model`, {
      model: { ...model, ...(variant ? { variant } : {}) },
    })
  }
  // Re-assert the card last. Anything less and the card on screen stops
  // matching what the next turn runs under.
  await requireClient(state).patch(`/api/session/${encodeURIComponent(sessionId)}`, {
    permissions: rulesetFor(card),
  })

  state.prefs.set(sessionId, {
    ...(opts.model ? { model: opts.model } : {}),
    ...(opts.effort ? { effort: opts.effort } : {}),
    sandbox: pairFor(card).sandbox,
    approvalPolicy: pairFor(card).approvalPolicy,
  })

  const files = promptFiles(input)

  const entry =
    opts.lessonContext && supportsLessonContextOf(state)
      ? await attachOpencodeLessonEntry(state, sessionId, opts.lessonContext)
      : undefined
  try {
    if (dispatch) dispatch.submitted = true
    const response = await requireClient(state).post<{ data: OpencodeInboxUser }>(
      `/api/session/${encodeURIComponent(sessionId)}/prompt`,
      {
        ...promptBody(joinText(input), opts.dispatchId, opts.handoffContext),
        ...(files.length > 0 ? { files } : {}),
        delivery: 'queue',
      },
    )
    const turnId = state.mapper.beginTurn(sessionId, response.data, { startOnReceipt: !dispatch })
    if (dispatch) confirmOpencodeDispatch(state, dispatch, turnId)
    if (entry) {
      entry.turnId = turnId
      if (entry.completedTurnId === turnId) void clearOpencodeLessonEntry(state, sessionId, entry)
    }
    return { turnId }
  } catch (err) {
    if (entry) await clearOpencodeLessonEntry(state, sessionId, entry)
    throw err
  }
}

async function attachOpencodeLessonEntry(
  state: OpencodeState,
  sessionId: string,
  context: string,
): Promise<LessonEntry | undefined> {
  if (state.lessonEntries.has(sessionId)) return
  const entry = {
    path: `/api/experimental/session/${encodeURIComponent(sessionId)}/instructions/entries/aiveos.lessons`,
  }
  state.lessonEntries.set(sessionId, entry)
  try {
    await requireClient(state).request(
      'PUT',
      entry.path,
      { value: { reference: context } },
      {
        signal: AbortSignal.timeout(LESSON_ENTRY_TIMEOUT_MS),
      },
    )
    return entry
  } catch (err) {
    if (err instanceof OpencodeHttpError && [404, 405].includes(err.status)) state.lessonEntries.delete(sessionId)
    else await clearOpencodeLessonEntry(state, sessionId, entry)
    state.log('OpenCode Lessons context is unavailable for this turn')
  }
}

export function clearOpencodeLessonEntry(state: OpencodeState, sessionId: string, entry: LessonEntry): Promise<void> {
  entry.cleanupPending = true
  if (entry.removal) return entry.removal
  if (!state.client || !supportsLessonContextOf(state)) return Promise.resolve()
  entry.removal = state.client
    .del(entry.path, { signal: AbortSignal.timeout(LESSON_ENTRY_TIMEOUT_MS) })
    .then(() => {
      state.lessonEntries.delete(sessionId)
    })
    .catch((err) => {
      if (err instanceof OpencodeHttpError && err.status === 404) state.lessonEntries.delete(sessionId)
      else state.log('OpenCode Lessons context could not be removed')
    })
    .finally(() => {
      entry.removal = undefined
    })
  return entry.removal
}

export async function steerOpencodeTurn(
  state: OpencodeState,
  sessionId: string,
  _turnId: string,
  input: AgentInput[],
): Promise<void> {
  await ensureOpencodeService(state)
  await waitOpencodeConnected(state, 2_000)
  state.mapper.track(sessionId)
  const files = promptFiles(input)
  await requireClient(state).post(`/api/session/${encodeURIComponent(sessionId)}/prompt`, {
    text: joinText(input),
    ...(files.length > 0 ? { files } : {}),
    delivery: 'steer',
  })
}

export async function interruptOpencodeTurn(state: OpencodeState, sessionId: string, _turnId: string): Promise<void> {
  await ensureOpencodeService(state)
  try {
    await requireClient(state).post(`/api/session/${encodeURIComponent(sessionId)}/interrupt`, {})
  } catch (err) {
    throw notFoundOr(err, sessionId)
  }
}
