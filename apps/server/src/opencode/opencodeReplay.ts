import { OpencodeClient } from './client.js'
import {
  ACTIVE_TTL_MS,
  composite,
  confirmOpencodeDispatch,
  fetchOpencodeMessagePage,
  MODEL_STARTUP_RETRY_DELAYS,
  modelsFresh,
  RECONNECT_DELAYS,
  rememberOpencodeSession,
  requireClient,
  sessionFromCreatedFrame,
  sleep,
  type OpencodeState,
} from './opencodeShared.js'
import { fetchTranscript } from './transcript.js'
import { asEventFrame, asRecord, asString, type OpencodeForm, type OpencodeModelInfo } from './types.js'

export async function ensureOpencodeService(state: OpencodeState, modelRequest?: { refresh: boolean }): Promise<void> {
  if (state.stopped) throw new Error('opencode provider is stopped')
  const base = await state.service.ensure()
  const normalizedBase = base.replace(/\/+$/, '')
  const password = state.service.password ?? null
  if (!state.client || state.client.baseUrl !== normalizedBase || state.clientPassword !== password) {
    state.client = new OpencodeClient({ baseUrl: base, password: password ?? undefined })
    state.clientPassword = password
  }
  startOpencodeLoop(state)
  const models = fetchOpencodeModels(state, modelRequest?.refresh)
  if (modelRequest) await models
  else void models.catch(() => undefined)
}

/** Model list, cached and single-flighted; also fills the context-window map. */
function fetchOpencodeModels(state: OpencodeState, refresh = false): Promise<void> {
  if (!refresh && modelsFresh(state)) return Promise.resolve()
  if (state.modelsFetch) return state.modelsFetch
  state.modelsFetch = loadOpencodeModels(state).finally(() => {
    state.modelsFetch = null
  })
  return state.modelsFetch
}

async function loadOpencodeModels(state: OpencodeState): Promise<void> {
  const client = requireClient(state)
  const endpoint = '/api/model?types=chat'
  let response = await client.get<{ data: OpencodeModelInfo[] }>(endpoint)
  // OpenCode 2.4 may report an empty catalogue while its providers initialize.
  if (state.modelsAt === 0) {
    for (const delay of MODEL_STARTUP_RETRY_DELAYS) {
      if (response.data?.length || state.stopped) break
      await sleep(delay)
      if (state.stopped || state.client !== client) return
      response = await client.get<{ data: OpencodeModelInfo[] }>(endpoint)
    }
  }
  if (state.client !== client || state.stopped) throw new Error('OpenCode model request interrupted')
  const models = (response.data ?? [])
    .filter((model) => model.enabled !== false && model.type !== 'decision' && model.type !== 'image')
    .map((info) => ({ info, composite: composite({ providerID: info.providerID, id: info.modelID }) }))
  if (!models.length && state.models.length) throw new Error('OpenCode returned no chat models')
  state.models = models
  state.modelsAt = Date.now()
}

export function startOpencodeLoop(state: OpencodeState): void {
  if (state.loopStarted || state.stopped) return
  state.loopStarted = true
  void runOpencodeEventLoop(state)
}

async function runOpencodeEventLoop(state: OpencodeState): Promise<void> {
  let attempt = 0
  while (!state.stopped) {
    try {
      await ensureOpencodeService(state)
      await resyncOpencode(state)
      state.abort = new AbortController()
      await requireClient(state).streamEvents(
        (frame) => handleOpencodeFrame(state, frame),
        state.abort.signal,
        () => {
          state.eventsConnected = true
          attempt = 0
          releaseConnectWaiters(state)
        },
      )
    } catch (err) {
      state.eventsConnected = false
      if (state.stopped) return
      state.log(`event stream lost: ${(err as Error).message}`)
    }
    state.eventsConnected = false
    const delay = RECONNECT_DELAYS[Math.min(attempt, RECONNECT_DELAYS.length - 1)] ?? 15_000
    attempt++
    await sleep(delay)
    if (state.stopped) return
    await ensureOpencodeService(state).catch((err) => state.log(`reconnect failed: ${(err as Error).message}`))
  }
}

export function releaseConnectWaiters(state: OpencodeState): void {
  for (const resolve of [...state.connectWaiters]) resolve()
}

export function waitOpencodeConnected(state: OpencodeState, timeoutMs: number): Promise<void> {
  if (state.eventsConnected || state.stopped) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      state.connectWaiters.delete(done)
      resolve()
    }
    const timer = setTimeout(done, timeoutMs)
    timer.unref?.()
    state.connectWaiters.add(done)
  })
}

export function handleOpencodeFrame(state: OpencodeState, raw: unknown): void {
  const frame = asEventFrame(raw)
  if (!frame) return
  const sessionID = asString(frame.data.sessionID)
  if (sessionID && frame.location?.directory) state.cwd.set(sessionID, frame.location.directory)
  if (frame.type === 'session.created') {
    const info = sessionFromCreatedFrame(frame)
    // Do not replace a full row (cost/tokens/model) with this event's
    // partial one; the event is only here to learn the id and directory.
    if (info && !state.sessions.has(info.id)) rememberOpencodeSession(state, info)
  }
  state.mapper.handle(frame)
  if (sessionID && state.mapper.tracked(sessionID)) {
    if (frame.type === 'session.execution.started') state.active.add(sessionID)
    if (
      ['session.execution.succeeded', 'session.execution.failed', 'session.execution.interrupted'].includes(frame.type)
    ) {
      state.active.delete(sessionID)
    }
  }
  if (sessionID && frame.type === 'session.inbox.enqueued') {
    const dispatch = state.dispatches.get(sessionID)
    const item = asRecord(frame.data.item)
    const metadata = asRecord(asRecord(item?.payload)?.metadata)
    const messageId = asString(frame.data.inboxID)
    if (dispatch && item?.type === 'user' && metadata?.aiveosDispatchId === dispatch.id && messageId) {
      confirmOpencodeDispatch(state, dispatch, `oc:turn:${messageId}`)
    }
  }
  if (frame.type === 'session.renamed') {
    const id = asString(frame.data.sessionID)
    const title = asString(frame.data.title)
    const cached = id ? state.sessions.get(id) : undefined
    if (cached && title) cached.title = title
  }
}

export async function resyncOpencode(state: OpencodeState): Promise<void> {
  state.activeAt = 0
  try {
    await refreshOpencodeActive(state)
    state.mapper.clearInactive(new Set([...state.active, ...state.dispatches.keys()]))
    await Promise.all(
      [...state.active].map(async (id) => {
        state.mapper.track(id)
        if (state.mapper.isRunning(id)) return
        try {
          const { turns } = await fetchTranscript((page) => fetchOpencodeMessagePage(state, id, page), {
            limit: 1,
            sessionId: id,
            cwd: state.cwd.get(id),
            images: state.images,
          })
          if (turns[0]?.status === 'inProgress') state.mapper.restoreRunning(id, turns[0])
        } catch (error) {
          state.log(`active OpenCode history for ${id} failed: ${(error as Error).message}`)
        }
      }),
    )
  } catch (error) {
    state.log(`active sessions failed: ${(error as Error).message}`)
  }
  await refreshOpencodePending(state).catch((err) => state.log(`pending approvals failed: ${(err as Error).message}`))
  for (const id of state.active) {
    state.mapper.track(id)
    state.mapper.replayRunning(id)
  }
}

export async function refreshOpencodeActive(state: OpencodeState): Promise<void> {
  if (Date.now() - state.activeAt < ACTIVE_TTL_MS) return
  const response = await requireClient(state).get<{ data: Record<string, unknown> }>('/api/session/active')
  state.active = new Set(Object.keys(response.data ?? {}))
  state.activeAt = Date.now()
}

export async function refreshOpencodePending(state: OpencodeState, sessionID?: string): Promise<void> {
  const [permissions, forms] = await Promise.all([
    requireClient(state).get<{ data: unknown[] }>('/api/permission/request'),
    requireClient(state).get<{ data: unknown[] }>('/api/form'),
  ])
  const permissionRows = (permissions.data ?? []) as Record<string, unknown>[]
  const formRows = (forms.data ?? []) as OpencodeForm[]
  const seen = new Set<string>()
  for (const row of permissionRows) {
    const id = asString(row.sessionID)
    if (!id || (sessionID && id !== sessionID)) continue
    state.mapper.track(id)
    seen.add(`opencode:permission:${asString(row.id) ?? ''}`)
    state.mapper.handle({ id: 'sync', created: Date.now(), type: 'permission.asked', data: row })
  }
  for (const row of formRows) {
    const id = asString(row.sessionID)
    if (!id || (sessionID && id !== sessionID)) continue
    state.mapper.track(id)
    seen.add(`opencode:form:${asString(row.id) ?? ''}`)
    state.mapper.handle({ id: 'sync', created: Date.now(), type: 'form.created', data: { form: row } })
  }
  const sessions = sessionID ? [sessionID] : [...state.mapper.pendingSessions()]
  for (const id of sessions) {
    for (const approval of state.mapper.pendingFor(id)) {
      if (!seen.has(approval.requestId)) state.mapper.resolve(approval.requestId)
    }
  }
}
