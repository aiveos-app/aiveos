import path from 'node:path'
import {
  RequestError,
  type ClientConnection,
  type InitializeResponse,
  type McpServer,
  type SessionConfigOption,
  type SessionInfo,
  type SessionModeState,
  type SessionNotification,
} from '@agentclientprotocol/sdk'
import type { AgentEvent, ApprovalPolicy, ModelInfo, SessionSummary, TurnStatus } from '@aiveos/protocol'
import type { AgentConnection } from '../agents/profileRuntime.js'
import { resolveInside, workspaceAccessRoots } from '../files/workspace.js'
import type { ImageStore } from '../images/store.js'
import type { SessionPrefsStore } from '../providers/sessionPrefs.js'
import type { AgentProvider, SessionMcpServer } from '../providers/types.js'
import type { AgyApprovals } from './approvals.js'
import { nativeHistoryRevision, type connectCli, type nativeApiKeyConnection } from './connection.js'
import type { startModelGateway } from './modelGateway.js'
import type { AgyTranscript } from './transcript.js'
import type { AgyTurnJournal } from './turnJournal.js'

export type AcpClient = {
  connection: ClientConnection
  info: InitializeResponse
  gateway?: Awaited<ReturnType<typeof startModelGateway>>
  unattended: boolean
}

export type LegacyModels = {
  currentModelId: string
  availableModels: { modelId: string; name: string }[]
}

export type Controls = {
  configOptions?: SessionConfigOption[] | null
  modes?: SessionModeState | null
  models?: LegacyModels | null
}

export type InspectionOptions = { model?: string; prefetchEfforts?: boolean }
export type ModelInspection = { controls: Controls; efforts?: Map<string, string[]> }
export type TurnOptions = NonNullable<Parameters<AgentProvider['startTurn']>[2]>
export type PageOptions = NonNullable<Parameters<AgentProvider['getTranscript']>[1]>

export type PromptOutcome = {
  status: 'completed' | 'interrupted' | 'failed'
  error?: string
  reported?: boolean
  rejected?: boolean
}

export interface ActiveTurn {
  submitted: number
  pending: number
  startedAt: number
  submittedAt?: number
  firstEventRecorded?: boolean
  latestOutcome?: PromptOutcome
  cancelling: boolean
  cancelled: boolean
  dispatchId?: string
  onDispatchAccepted?: TurnOptions['onDispatchAccepted']
  onDispatchRejected?: TurnOptions['onDispatchRejected']
}

export interface OpenSession {
  client: AcpClient
  nativeId: string
  summary: SessionSummary
  history: AgyTranscript
  historyLoaded: boolean
  options: SessionConfigOption[]
  mode?: SessionModeState | null
  legacyModels?: LegacyModels | null
  commands: string[]
  starting: boolean
  activeTurn?: ActiveTurn
  modelLookupFailed?: boolean
  touched: number
  finishedAt?: number
  stale?: boolean
  revision?: string
  historyRevision?: string
}

export type LoadOptions = {
  checkHistory?: boolean
  replay?: boolean
  unattended?: boolean
  model?: string
}

export interface ProviderOptions {
  bin: string | (() => string | undefined)
  workspaceRoots: string[]
  workspaceMountedAccess?: boolean
  stateDir?: string
  maxOpenSessions?: number
  profile?: AgentConnection
  nativeConnection?: typeof nativeApiKeyConnection
  proxyEnv?: () => NodeJS.ProcessEnv | undefined
  historyRevision?: (nativeId: string) => string | undefined
  resolveSessionMcp?: (sessionId: string) => SessionMcpServer | undefined
  connect?: typeof connectCli
  onTurnTiming?: (timing: {
    threadId: string
    turnId: string
    loadMs: number
    configureMs: number
    totalMs: number
    reusedSession: boolean
    switchedProcess: boolean
  }) => void
  onTurnFirstEvent?: (timing: {
    threadId: string
    turnId: string
    firstEventMs: number
    totalSinceStartMs: number
    eventType: string
  }) => void
}

export interface AgHooks {
  onUpdate: (params: SessionNotification, connection: ClientConnection) => void
  onFinish: (session: OpenSession, status: TurnStatus, error?: string) => void
  onRecordFirstEvent: (session: OpenSession, turn: ActiveTurn, eventType: string) => void
  onConfirmDispatch: (session: OpenSession, turn: ActiveTurn) => void
  onInterrupt: (id: string, turnId: string) => Promise<void>
  onCloseNative: (session: OpenSession) => Promise<void>
}

export interface AgState {
  readonly id: string
  readonly displayName: string
  readonly opts: ProviderOptions
  readonly emit: (event: AgentEvent) => void
  readonly clients: Map<string, Promise<AcpClient>>
  readonly startingIsolated: Set<Promise<AcpClient>>
  readonly isolated: Set<AcpClient>
  permissionModes: ApprovalPolicy[] | undefined
  controlProbe?: Promise<void>
  readonly known: Map<string, SessionSummary>
  readonly revisions: Map<string, string>
  readonly opened: Map<string, OpenSession>
  readonly loading: Map<string, Promise<OpenSession>>
  readonly closing: Map<string, Promise<void>>
  readonly approvals: AgyApprovals
  models: ModelInfo[]
  modelsAt: number
  readonly images?: ImageStore
  readonly prefs: SessionPrefsStore
  readonly journal: AgyTurnJournal
  recovering?: Promise<void>
  stopping?: Promise<void>
  readonly hooks: AgHooks
}

// agy 1.5.17 only exposes the first 32 gateway models to session/set_config_option.
export const ACP_CATALOG_LIMIT = 32
export const MAX_KNOWN_SESSIONS = 2_000
export const publicId = (nativeId: string) => `agy:${nativeId}`
// agy can return a file URL's pathname ("/D:/work") in session/list on Windows.
export const workspacePath = (cwd: string) =>
  process.platform === 'win32' ? cwd.replace(/^\/(?=[A-Za-z]:\/)/, '') : cwd
export const loginHint =
  'Antigravity 无法验证登录。请检查执行机的网络代理，或在「设置 → 代理 → Antigravity」完成 Google 登录或配置 Gemini API Key。'
export const authRequired = (err: unknown) => err instanceof RequestError && err.code === -32000
export const unknownModelKey = /\bunknown model key [^:\s]+:\s*model not found\b/i
export const unknownModelWarning =
  /(?:^|\n)[ \t]*⚠\uFE0F?[ \t]*(?:failed to construct executor|generating and executing|failed to resolve cascade config):[ \t]*unknown model key [^:\s]+:[ \t]*model not found\.?[ \t]*(?:\r?\n[ \t]*Error ID:[^\r\n]*)?\s*$/i

export const clientError = (message: string, statusCode: number) => Object.assign(new Error(message), { statusCode })

export function catalogueError(error: unknown): Error {
  if (authRequired(error)) return clientError(loginHint, 409)
  if (error instanceof Error && 'statusCode' in error) return error
  return clientError('Antigravity CLI 无法取得模型列表，请重试。', 502)
}

export const selectOption = (options: SessionConfigOption[], category: string) =>
  options.find(
    (opt) =>
      opt.type === 'select' &&
      (opt.category === category ||
        opt.id === category ||
        (category === 'thought_level' && ['effort', 'thinking_level', 'reasoning_effort'].includes(opt.id))),
  )

export const values = (option: ReturnType<typeof selectOption>) =>
  option?.type === 'select' ? option.options.flatMap((v) => ('options' in v ? v.options : [v])) : []

export const thinkingLevels = (controls: Controls) =>
  values(selectOption(controls.configOptions ?? [], 'thought_level')).map((entry) => entry.value)

export function modelControl(options: SessionConfigOption[], legacy?: LegacyModels | null) {
  const config = selectOption(options, 'model')
  const choices = values(config)
  if (config?.type === 'select' && (choices.length || !legacy?.availableModels?.length))
    return { configId: config.id, current: config.currentValue, choices }
  if (legacy && Array.isArray(legacy.availableModels))
    return {
      configId: undefined,
      current: legacy.currentModelId,
      choices: legacy.availableModels.map(({ modelId, name }) => ({ value: modelId, name })),
    }
}

export function permissionFor(opts: TurnOptions): ApprovalPolicy {
  const policy = opts.approvalPolicy ?? 'on-request'
  const expectedSandbox = policy === 'never' ? 'danger-full-access' : 'workspace-write'
  if (
    (opts.sandbox && opts.sandbox !== expectedSandbox) ||
    (policy === 'never' && opts.sandbox !== expectedSandbox) ||
    !['on-request', 'accept-edits', 'plan', 'auto', 'never'].includes(policy)
  )
    throw clientError('Antigravity 不支持该权限组合。', 400)
  return policy
}

export const nativeMode = (policy: ApprovalPolicy) =>
  policy === 'on-request' || policy === 'never' ? 'default' : policy

export function permissionModes(data: Controls, client: AcpClient): ApprovalPolicy[] {
  const mode = selectOption(data.configOptions ?? [], 'mode')
  const available = mode
    ? values(mode).map((entry) => entry.value)
    : (data.modes?.availableModes.map((entry) => entry.id) ?? [])
  const policies: ApprovalPolicy[] = [
    'on-request',
    ...(['accept-edits', 'plan', 'auto'] as const).filter((entry) => available.includes(entry)),
  ]
  if (client.info.agentCapabilities?.sessionCapabilities?.close) policies.push('never')
  return policies
}

export function hasActiveAgyTurn(state: AgState): boolean {
  return [...state.opened.values()].some((session) => session.starting || session.history.live)
}

export function historyRevisionOf(state: AgState, nativeId: string): string | undefined {
  return (state.opts.historyRevision ?? nativeHistoryRevision)(nativeId)
}

export function isAllowedSession(state: AgState, info: SessionInfo): boolean {
  try {
    for (const dir of [info.cwd, ...(info.additionalDirectories ?? [])]) {
      const cwd = workspacePath(dir)
      if (!path.isAbsolute(cwd)) return false
      resolveInside(workspaceAccessRoots(state.opts.workspaceRoots, state.opts.workspaceMountedAccess), cwd)
    }
    return true
  } catch {
    return false
  }
}

export function toMcpServers(sessionMcp: SessionMcpServer | undefined): McpServer[] {
  return sessionMcp
    ? [
        {
          type: 'http',
          name: sessionMcp.name,
          url: sessionMcp.url,
          headers: Object.entries(sessionMcp.headers ?? {}).map(([name, value]) => ({ name, value })),
        },
      ]
    : []
}
