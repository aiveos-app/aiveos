import type { AgentInput, SessionSummary } from '@aiveos/protocol'
import { OPENCODE_PROFILE_PROVIDER, opencodeProfileModelId, type AgentConnection } from '../agents/profileRuntime.js'
import { capImages, type ImageStore } from '../images/store.js'
import { MODEL_TTL_MS } from '../providers/modelCache.js'
import type { SessionPrefsStore } from '../providers/sessionPrefs.js'
import { SessionNotFoundError, type TurnOptions } from '../providers/types.js'
import { type OpencodeClient, OpencodeHttpError } from './client.js'
import type { OpencodeEventMapper } from './mapEvents.js'
import type { OpencodeService } from './server.js'
import {
  asModelRef,
  asRecord,
  asString,
  type OpencodeEventFrame,
  type OpencodeMessageList,
  type OpencodeModelInfo,
  type OpencodeSessionInfo,
} from './types.js'

export interface LessonEntry {
  path: string
  turnId?: string
  completedTurnId?: string
  cleanupPending?: boolean
  removal?: Promise<void>
}

export type PendingDispatch = {
  id: string
  accepted?: TurnOptions['onDispatchAccepted']
  turnId?: string
  submitted?: boolean
}

export interface OpencodeProviderOptions {
  connection?: AgentConnection
  workspaceRoots: string[]
  stateDir?: string
  agentsDir?: string
  attachUrl?: string
  port: number
  bin?: string
  password?: string
  serviceFile?: string
  noAttach?: boolean
  onLog?: (line: string) => void
  onNotice?: (line: string) => void
}

export interface ModelEntry {
  info: OpencodeModelInfo
  composite: string
}

export interface OpencodeState {
  readonly id: string
  readonly opts: OpencodeProviderOptions
  readonly service: OpencodeService
  readonly mapper: OpencodeEventMapper
  readonly prefs: SessionPrefsStore
  readonly images?: ImageStore
  readonly log: (line: string) => void
  client: OpencodeClient | null
  clientPassword: string | null
  started: boolean
  stopped: boolean
  loopStarted: boolean
  abort?: AbortController
  eventsConnected: boolean
  readonly connectWaiters: Set<() => void>
  readonly sessions: Map<string, OpencodeSessionInfo>
  readonly cwd: Map<string, string>
  models: ModelEntry[]
  modelsAt: number
  modelsFetch: Promise<void> | null
  active: Set<string>
  activeAt: number
  readonly noticed: Set<string>
  readonly lessonEntries: Map<string, LessonEntry>
  readonly dispatches: Map<string, PendingDispatch>
}

export const LESSON_ENTRY_TIMEOUT_MS = 500
export const MODEL_STARTUP_RETRY_DELAYS = [250, 500, 750]
export const ACTIVE_TTL_MS = 2_000
export const RECONNECT_DELAYS = [500, 1_000, 2_000, 5_000, 10_000, 15_000]

export function composite(model: { providerID: string; id: string }): string {
  return `${model.providerID}/${model.id}`
}

export function splitComposite(value: string): { providerID: string; id: string } | null {
  const index = value.indexOf('/')
  if (index <= 0 || index === value.length - 1) return null
  return { providerID: value.slice(0, index), id: value.slice(index + 1) }
}

export function promptFiles(input: AgentInput[]) {
  return capImages(input)
    .filter(
      (part): part is { type: 'image'; url: string } =>
        part.type === 'image' && /^data:image\/[a-z0-9.+-]+;base64,/i.test(part.url),
    )
    .map(({ url }, index) => ({ uri: url, source: { type: 'inline' as const }, name: `image-${index + 1}` }))
}

export function joinText(input: AgentInput[]): string {
  return input
    .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function profileLimitationOf(state: OpencodeState): string | undefined {
  return state.opts.attachUrl || state.service.mode === 'attach' ? 'agent_profile_external_service' : undefined
}

export function supportsLessonContextOf(state: OpencodeState): boolean {
  return state.service.mode === 'managed'
}

export function requireClient(state: OpencodeState): OpencodeClient {
  const client = state.client
  if (!client) throw new Error('opencode client is not ready')
  return client
}

export function modelsFresh(state: OpencodeState): boolean {
  return state.models.length > 0 && Date.now() - state.modelsAt < MODEL_TTL_MS
}

export function notFoundOr(err: unknown, sessionID: string): Error {
  if (err instanceof OpencodeHttpError && err.status === 404) return new SessionNotFoundError(sessionID)
  return err as Error
}

export function confirmOpencodeDispatch(state: OpencodeState, dispatch: PendingDispatch, turnId: string): void {
  if (dispatch.turnId) return
  dispatch.turnId = turnId
  try {
    dispatch.accepted?.(turnId)
  } catch (error) {
    state.log(`could not save OpenCode dispatch receipt: ${(error as Error).message}`)
  }
}

export function rememberOpencodeSession(state: OpencodeState, info: OpencodeSessionInfo): void {
  state.sessions.set(info.id, info)
  state.cwd.set(info.id, info.location.directory)
  state.mapper.track(info.id)
}

export function buildOpencodeSummary(state: OpencodeState, info: OpencodeSessionInfo): SessionSummary {
  const prefs = state.prefs.get(info.id)
  const pending = state.mapper.pendingFor(info.id)
  const waiting = pending.some((entry) => entry.type === 'userInput')
  const approval = pending.length > 0
  const active = state.active.has(info.id) || state.mapper.isRunning(info.id)
  const status = waiting
    ? 'waitingInput'
    : approval
      ? 'waitingApproval'
      : active
        ? 'working'
        : info.outcome === 'failed'
          ? 'error'
          : 'idle'
  const model = info.model ? composite({ providerID: info.model.providerID, id: info.model.id }) : null
  const effort = info.model?.variant ?? prefs?.effort ?? 'default'
  const pair =
    prefs?.sandbox && prefs.approvalPolicy ? { sandbox: prefs.sandbox, approvalPolicy: prefs.approvalPolicy } : null
  return {
    id: info.id,
    provider: state.id,
    title: info.title ?? '未命名会话',
    preview: '',
    cwd: info.location.directory,
    projectId: info.projectID,
    status,
    model,
    createdAt: info.time.created,
    updatedAt: info.time.updated,
    needsAttention: waiting || approval,
    ...(info.time.archived ? { archived: true } : {}),
    ...(prefs?.pinned ? { pinned: true } : {}),
    reasoningEffort: effort,
    ...(pair ? pair : {}),
  }
}

export function fetchOpencodeMessagePage(
  state: OpencodeState,
  sessionID: string,
  opts: { order?: 'asc' | 'desc'; cursor?: string; limit?: number },
): Promise<OpencodeMessageList> {
  const params = new URLSearchParams()
  if (opts.cursor) params.set('cursor', opts.cursor)
  else params.set('order', opts.order ?? 'desc')
  if (opts.limit) params.set('limit', String(opts.limit))
  return requireClient(state).get<OpencodeMessageList>(
    `/api/session/${encodeURIComponent(sessionID)}/message?${params.toString()}`,
  )
}

export function resolveOpencodeModelRef(
  state: OpencodeState,
  value: string | undefined,
): { providerID: string; id: string } | null {
  if (!value) {
    const configured = opencodeProfileModelId(state.opts.connection?.()?.model)
    return configured && !profileLimitationOf(state) ? { providerID: OPENCODE_PROFILE_PROVIDER, id: configured } : null
  }
  const parsed = splitComposite(value)
  if (parsed) return parsed
  const known = state.models.find((entry) => entry.info.modelID === value)
  if (known) return { providerID: known.info.providerID, id: known.info.modelID }
  return { providerID: 'opencode', id: value }
}

export function contextWindowFor(
  state: OpencodeState,
  model: { providerID: string; id: string } | null,
): number | undefined {
  if (!model) return undefined
  const found = state.models.find(
    (entry) => entry.info.providerID === model.providerID && entry.info.modelID === model.id,
  )
  return found?.info.limit.context
}

export function sessionFromCreatedFrame(frame: OpencodeEventFrame): OpencodeSessionInfo | null {
  const data = frame.data
  const id = asString(data.sessionID)
  const projectID = asString(data.projectID)
  const directory = asString(asRecord(data.location)?.directory)
  if (!id || !projectID || !directory) return null
  return {
    id,
    projectID,
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: frame.created, updated: frame.created },
    ...(asString(data.title) ? { title: asString(data.title) as string } : {}),
    ...(asString(data.agent) ? { agent: asString(data.agent) as string } : {}),
    ...(asModelRef(data.model) ? { model: asModelRef(data.model) as NonNullable<OpencodeSessionInfo['model']> } : {}),
    location: { directory },
  }
}
