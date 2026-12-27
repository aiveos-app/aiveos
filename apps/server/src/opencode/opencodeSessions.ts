import path from 'node:path'
import type { CodexMcpStatus, ModelInfo, Project, SessionSummary, Transcript } from '@aiveos/protocol'
import { CodexGlobalError } from '../agents/codexGlobal.js'
import { OPENCODE_PROFILE_PROVIDER, opencodeProfileModelId, opencodeProfileModelRef } from '../agents/profileRuntime.js'
import type { CreateSessionOptions, ListSessionsOptions } from '../providers/types.js'
import { OpencodeHttpError } from './client.js'
import { ensureOpencodeService, refreshOpencodeActive, refreshOpencodePending } from './opencodeReplay.js'
import {
  buildOpencodeSummary,
  composite,
  fetchOpencodeMessagePage,
  MODEL_STARTUP_RETRY_DELAYS,
  modelsFresh,
  notFoundOr,
  profileLimitationOf,
  rememberOpencodeSession,
  requireClient,
  resolveOpencodeModelRef,
  sleep,
  type OpencodeState,
} from './opencodeShared.js'
import { cardFromPair, pairFor, rulesetFor } from './permission.js'
import { fetchTranscript } from './transcript.js'
import {
  asModelRef,
  asRecord,
  asString,
  type OpencodeProjectInfo,
  type OpencodeSessionInfo,
  type OpencodeSessionList,
} from './types.js'

export async function listOpencodeModels(state: OpencodeState, refresh = false): Promise<ModelInfo[]> {
  if (refresh || !modelsFresh(state)) await ensureOpencodeService(state, { refresh })
  const profile = state.opts.connection?.()
  const allowed = profile?.models.length
    ? new Set(
        profile.models.map((model) => opencodeProfileModelId(model)).filter((model): model is string => Boolean(model)),
      )
    : null
  const visible = allowed
    ? state.models.filter(
        (model) => model.info.providerID === OPENCODE_PROFILE_PROVIDER && allowed.has(model.info.modelID),
      )
    : state.models
  const configured = opencodeProfileModelId(profile?.model)
  const ordered =
    configured && !profileLimitationOf(state)
      ? [
          ...visible.filter((model) => model.composite === opencodeProfileModelRef(configured)),
          ...visible.filter((model) => model.composite !== opencodeProfileModelRef(configured)),
        ]
      : visible
  return ordered.map(({ info, composite: id }) => ({
    id,
    displayName: info.name,
    efforts: ['default', ...(info.variants ?? []).map((variant) => variant.id).filter((value) => value !== 'default')],
    defaultEffort: 'default',
  }))
}

export async function listOpencodeProjects(state: OpencodeState): Promise<Project[]> {
  await ensureOpencodeService(state)
  const rows = await requireClient(state).get<OpencodeProjectInfo[]>('/api/project')
  return (rows ?? []).map((project) => ({
    id: project.id,
    name: project.name ?? path.basename(project.canonical),
    path: project.canonical,
    isGitRepo: Boolean(project.vcs),
    gitBranch: null,
  }))
}

export async function listOpencodeSessions(
  state: OpencodeState,
  opts: ListSessionsOptions = {},
): Promise<SessionSummary[]> {
  await ensureOpencodeService(state)
  const params = new URLSearchParams()
  params.set('limit', String(opts.limit ?? 50))
  if (opts.cwd) params.set('directory', opts.cwd)
  if (opts.search) params.set('search', opts.search)
  params.set('archived', opts.archived ? 'true' : 'false')
  const response = await requireClient(state).get<OpencodeSessionList>(`/api/session?${params.toString()}`)
  await refreshOpencodeActive(state).catch(() => undefined)
  const summaries: SessionSummary[] = []
  for (const info of response.data ?? []) {
    rememberOpencodeSession(state, info)
    summaries.push(buildOpencodeSummary(state, info))
  }
  return summaries
}

export async function getOpencodeSession(state: OpencodeState, sessionId: string): Promise<SessionSummary | null> {
  try {
    await ensureOpencodeService(state)
    const response = await requireClient(state).get<{ data: OpencodeSessionInfo }>(
      `/api/session/${encodeURIComponent(sessionId)}`,
    )
    rememberOpencodeSession(state, response.data)
    await refreshOpencodeActive(state).catch(() => undefined)
    return buildOpencodeSummary(state, response.data)
  } catch (err) {
    if (err instanceof OpencodeHttpError && err.status === 404) return null
    throw err
  }
}

export async function getOpencodeTranscript(
  state: OpencodeState,
  sessionId: string,
  opts: { limit?: number; targetItems?: number; cursor?: string } = {},
): Promise<Transcript | null> {
  await ensureOpencodeService(state)
  const session = await getOpencodeSession(state, sessionId)
  if (!session) return null
  const items = state.mapper.isRunning(sessionId) ? state.mapper.itemsFor(sessionId) : []
  const fetched = await fetchTranscript(
    (request) => fetchOpencodeMessagePage(state, sessionId, request),
    { ...opts, sessionId, cwd: session.cwd, images: state.images },
    items.length ? { id: state.mapper.currentTurnId(sessionId), status: 'inProgress', items } : undefined,
  )
  return {
    session,
    turns: fetched.turns,
    ...(fetched.nextCursor ? { nextCursor: fetched.nextCursor } : {}),
    ...(fetched.hasMore ? { hasMore: true } : {}),
  }
}

export async function createOpencodeSession(state: OpencodeState, opts: CreateSessionOptions): Promise<SessionSummary> {
  await ensureOpencodeService(state)
  const card = cardFromPair(opts.sandbox, opts.approvalPolicy)
  const model = resolveOpencodeModelRef(state, opts.model)
  const response = await requireClient(state).post<{ data: OpencodeSessionInfo }>('/api/session', {
    location: { directory: opts.cwd },
    ...(model ? { model } : {}),
    agent: 'build',
    permissions: rulesetFor(card),
  })
  const info = response.data
  rememberOpencodeSession(state, info)
  state.prefs.set(info.id, {
    ...(opts.model ? { model: opts.model } : {}),
    effort: 'default',
    sandbox: pairFor(card).sandbox,
    approvalPolicy: pairFor(card).approvalPolicy,
  })
  return buildOpencodeSummary(state, info)
}

export async function resumeOpencodeSession(state: OpencodeState, sessionId: string): Promise<SessionSummary | null> {
  const session = await getOpencodeSession(state, sessionId)
  if (!session) return null
  state.mapper.track(sessionId)
  state.mapper.replayRunning(sessionId)
  state.mapper.replayPending(sessionId)
  await refreshOpencodePending(state, sessionId).catch((err) =>
    state.log(`pending approvals for ${sessionId} failed: ${(err as Error).message}`),
  )
  noticeUnattendedSession(state, sessionId)
  return session
}

export async function renameOpencodeSession(state: OpencodeState, sessionId: string, name: string): Promise<void> {
  await ensureOpencodeService(state)
  try {
    await requireClient(state).patch(`/api/session/${encodeURIComponent(sessionId)}`, { title: name })
  } catch (err) {
    throw notFoundOr(err, sessionId)
  }
  const cached = state.sessions.get(sessionId)
  if (cached) cached.title = name
}

export async function deleteOpencodeSession(state: OpencodeState, sessionId: string): Promise<void> {
  await ensureOpencodeService(state)
  try {
    await requireClient(state).del(`/api/session/${encodeURIComponent(sessionId)}`)
  } catch (err) {
    if (!(err instanceof OpencodeHttpError && err.status === 404)) throw err
  }
  state.prefs.forget(sessionId)
  state.sessions.delete(sessionId)
  state.cwd.delete(sessionId)
  state.mapper.forget(sessionId)
}

export async function archiveOpencodeSession(state: OpencodeState, sessionId: string, archived = true): Promise<void> {
  await ensureOpencodeService(state)
  try {
    await requireClient(state).patch(`/api/session/${encodeURIComponent(sessionId)}`, { archived })
  } catch (err) {
    throw notFoundOr(err, sessionId)
  }
}

export async function getOpencodeMcpStatus(state: OpencodeState, name: string): Promise<CodexMcpStatus> {
  try {
    await ensureOpencodeService(state)
    const directory = state.opts.workspaceRoots[0]
    const query = directory ? `?${new URLSearchParams({ 'location[directory]': directory })}` : ''
    const { data } = await requireClient(state).get<{ data: unknown[] }>(`/api/mcp${query}`)
    const server = data.map(asRecord).find((item) => item?.name === name)
    const status = asRecord(server?.status)?.status
    if (typeof status === 'string') {
      return {
        connected: status === 'connected',
        auth: status === 'needs_auth' ? 'notLoggedIn' : 'unknown',
        tools: [],
      }
    }
  } catch {
    // The native error can contain a configured URL or its credentials.
  }
  throw new CodexGlobalError('codex_global_status_unavailable', 503)
}

export async function resolveOpencodeDefaultModel(
  state: OpencodeState,
  cwd: string,
): Promise<string | { model: string; effort?: string } | null> {
  await ensureOpencodeService(state)
  const configured = opencodeProfileModelRef(state.opts.connection?.()?.model)
  if (configured && !profileLimitationOf(state)) return configured
  const query = new URLSearchParams({ 'location[directory]': cwd })
  const client = requireClient(state)
  const get = (route: string) =>
    client.get<{ data?: unknown }>(`${route}?${query}`).catch((error: unknown) => {
      if (error instanceof OpencodeHttpError && [404, 405, 503].includes(error.status)) return null
      throw error
    })
  // The location can answer before it finishes loading custom models and agents.
  for (const delay of [0, ...MODEL_STARTUP_RETRY_DELAYS]) {
    if (delay) await sleep(delay)
    const fallback = asRecord((await get('/api/model/default'))?.data)
    const agent = asRecord((await get('/api/agent/build'))?.data)
    const buildModel = asModelRef(agent?.model)
    if (buildModel) return { model: composite(buildModel), effort: buildModel.variant }
    const providerID = asString(fallback?.providerID)
    const id = asString(fallback?.modelID)
    if (agent && providerID && id) return composite({ providerID, id })
  }
  return null
}

function noticeUnattendedSession(state: OpencodeState, sessionID: string): void {
  if (state.noticed.has(sessionID)) return
  const prefs = state.prefs.get(sessionID)
  if (!prefs?.sandbox || !prefs.approvalPolicy) return
  if (cardFromPair(prefs.sandbox, prefs.approvalPolicy) !== 'unattended') return
  state.noticed.add(sessionID)
  state.opts.onNotice?.(`opencode session ${sessionID} restored on 完全放行`)
}
