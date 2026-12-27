import { QuotaCache, readAgyQuota } from '../providers/accountQuota.js'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { homedir } from 'node:os'
import path from 'node:path'
import {
  ClientApp,
  PROTOCOL_VERSION,
  RequestError,
  type ClientConnection,
  type ContentBlock,
  type InitializeResponse,
  type McpServer,
  type SessionConfigOption,
  type SessionModeState,
  type SessionNotification,
  type SessionInfo,
} from '@agentclientprotocol/sdk'
import type {
  AgentEvent,
  AgentInput,
  ApprovalDecision,
  ApprovalPolicy,
  ModelInfo,
  SessionStatus,
  SessionSummary,
  Transcript,
  TurnStatus,
} from '@aiveos/protocol'
import { resolveDirectory, resolveInside, workspaceAccessRoots } from '../files/workspace.js'
import { capImages, ImageStore } from '../images/store.js'
import { listWorkspaceProjects } from '../providers/git.js'
import { MODEL_TTL_MS } from '../providers/modelCache.js'
import { SessionPrefsStore } from '../providers/sessionPrefs.js'
import {
  ProviderDispatchRejectedError,
  SessionNotFoundError,
  type AgentProvider,
  type CreateSessionOptions,
  type ListSessionsOptions,
  type ProviderProbe,
  type SessionMcpServer,
} from '../providers/types.js'
import { isBotWorkspacePath } from '../bots/workspace.js'
import { AgyApprovals } from './approvals.js'
import {
  AntigravityCliUnavailableError,
  closeCli,
  connectCli,
  deadline,
  nativeHistoryRevision,
  type nativeApiKeyConnection,
} from './connection.js'
import type { AgentConnection } from '../agents/profileRuntime.js'
import { acpModelId, startModelGateway, supplierModels } from './modelGateway.js'
import { AgyTranscript, conversationPromptBlock, promptBlocks } from './transcript.js'
import { AgyTurnJournal } from './turnJournal.js'

type AcpClient = {
  connection: ClientConnection
  info: InitializeResponse
  gateway?: Awaited<ReturnType<typeof startModelGateway>>
  unattended: boolean
}
type LegacyModels = {
  currentModelId: string
  availableModels: { modelId: string; name: string }[]
}
type Controls = {
  configOptions?: SessionConfigOption[] | null
  modes?: SessionModeState | null
  models?: LegacyModels | null
}
type InspectionOptions = { model?: string; prefetchEfforts?: boolean }
type ModelInspection = { controls: Controls; efforts?: Map<string, string[]> }
type TurnOptions = NonNullable<Parameters<AgentProvider['startTurn']>[2]>
type PageOptions = NonNullable<Parameters<AgentProvider['getTranscript']>[1]>
type PromptOutcome = {
  status: 'completed' | 'interrupted' | 'failed'
  error?: string
  reported?: boolean
  rejected?: boolean
}
interface ActiveTurn {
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
interface OpenSession {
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
type LoadOptions = {
  checkHistory?: boolean
  replay?: boolean
  unattended?: boolean
  model?: string
}
interface ProviderOptions {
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

// agy 1.5.17 only exposes the first 32 gateway models to session/set_config_option.
const ACP_CATALOG_LIMIT = 32
const MAX_KNOWN_SESSIONS = 2_000
const publicId = (nativeId: string) => `agy:${nativeId}`
// agy can return a file URL's pathname ("/D:/work") in session/list on Windows.
const workspacePath = (cwd: string) => (process.platform === 'win32' ? cwd.replace(/^\/(?=[A-Za-z]:\/)/, '') : cwd)
const loginHint =
  'Antigravity 无法验证登录。请检查执行机的网络代理，或在「设置 → 代理 → Antigravity」完成 Google 登录或配置 Gemini API Key。'
const authRequired = (err: unknown) => err instanceof RequestError && err.code === -32000
const unknownModelKey = /\bunknown model key [^:\s]+:\s*model not found\b/i
const unknownModelWarning =
  /(?:^|\n)[ \t]*⚠\uFE0F?[ \t]*(?:failed to construct executor|generating and executing|failed to resolve cascade config):[ \t]*unknown model key [^:\s]+:[ \t]*model not found\.?[ \t]*(?:\r?\n[ \t]*Error ID:[^\r\n]*)?\s*$/i
const clientError = (message: string, statusCode: number) => Object.assign(new Error(message), { statusCode })
function catalogueError(error: unknown): Error {
  if (authRequired(error)) return clientError(loginHint, 409)
  if (error instanceof Error && 'statusCode' in error) return error
  return clientError('Antigravity CLI 无法取得模型列表，请重试。', 502)
}

const selectOption = (options: SessionConfigOption[], category: string) =>
  options.find(
    (opt) =>
      opt.type === 'select' &&
      (opt.category === category ||
        opt.id === category ||
        (category === 'thought_level' && ['effort', 'thinking_level', 'reasoning_effort'].includes(opt.id))),
  )
const values = (option: ReturnType<typeof selectOption>) =>
  option?.type === 'select' ? option.options.flatMap((v) => ('options' in v ? v.options : [v])) : []
const thinkingLevels = (controls: Controls) =>
  values(selectOption(controls.configOptions ?? [], 'thought_level')).map((entry) => entry.value)

function modelControl(options: SessionConfigOption[], legacy?: LegacyModels | null) {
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

function permissionFor(opts: TurnOptions): ApprovalPolicy {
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

const nativeMode = (policy: ApprovalPolicy) => (policy === 'on-request' || policy === 'never' ? 'default' : policy)

function permissionModes(data: Controls, client: AcpClient): ApprovalPolicy[] {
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

export class AntigravityProvider implements AgentProvider {
  readonly id = 'antigravity'
  readonly displayName = 'Antigravity'
  #events = new EventEmitter()
  #emit = (event: AgentEvent) => {
    this.#events.emit('event', event)
  }
  #clients = new Map<string, Promise<AcpClient>>()
  #startingIsolated = new Set<Promise<AcpClient>>()
  #isolated = new Set<AcpClient>()
  #permissionModes: ApprovalPolicy[] | undefined
  #controlProbe?: Promise<void>
  #known = new Map<string, SessionSummary>()
  #revisions = new Map<string, string>()
  #opened = new Map<string, OpenSession>()
  #loading = new Map<string, Promise<OpenSession>>()
  #closing = new Map<string, Promise<void>>()
  #approvals = new AgyApprovals(this.#emit, (id) => this.#status(id))
  #models: ModelInfo[] = []
  #modelsAt = 0
  #images?: ImageStore
  #prefs: SessionPrefsStore
  #journal: AgyTurnJournal
  #recovering?: Promise<void>
  #stopping?: Promise<void>

  #quota = new QuotaCache()
  async accountQuota(refresh: boolean) {
    const profile = this.opts.profile?.()
    const connection = profile ?? this.opts.nativeConnection?.()
    const proxy = this.opts.proxyEnv?.()
    if (connection)
      return connection.baseUrl
        ? this.#quota.gateway(
            connection.baseUrl,
            connection.apiKey,
            { ...process.env, ...proxy },
            refresh,
            undefined,
            profile?.name,
          )
        : null
    const bin = typeof this.opts.bin === 'string' ? this.opts.bin : this.opts.bin()
    if (!bin) return null
    return this.#quota.read([bin, proxy], refresh, () => readAgyQuota(bin, proxy))
  }

  constructor(private opts: ProviderOptions) {
    this.#prefs = new SessionPrefsStore(opts.stateDir && path.join(opts.stateDir, 'antigravity-sessions.json'))
    this.#journal = new AgyTurnJournal(opts.stateDir && path.join(opts.stateDir, 'antigravity-active-turns.json'))
    if (opts.stateDir) this.#images = new ImageStore(path.join(opts.stateDir, 'images'))
  }

  subscribe(listener: (event: AgentEvent) => void) {
    this.#events.on('event', listener)
    return () => {
      this.#events.off('event', listener)
    }
  }

  async #client(model?: string, unattended = false, isolated = false) {
    if (this.#stopping) throw clientError('Antigravity 正在关闭，请稍后重试。', 409)
    await this.#ensureRecovery()
    if (this.#stopping) throw clientError('Antigravity 正在关闭，请稍后重试。', 409)
    const profile = this.opts.profile?.()
    const models = supplierModels(profile)
    const index = model && models.length ? models.indexOf(model) : 0
    if (index < 0) throw clientError('此供应商未配置选定的模型。', 400)
    // The CLI can also use the catalogue's first model for background requests.
    // Keep the supplier default first in every client.
    const pageSize = ACP_CATALOG_LIMIT - 1
    const group = Math.floor(Math.max(0, index - 1) / pageSize)
    const key = `${group}:${unattended}`
    if (!isolated) {
      const cached = this.#clients.get(key)
      if (cached) return cached
    }
    const start = 1 + group * pageSize
    const catalog = models.slice(start, start + pageSize)
    if (models.length) catalog.unshift(models[0])
    const pending = this.#connect(profile, catalog, unattended, isolated)
    if (isolated) {
      this.#startingIsolated.add(pending)
      return pending.then(
        (client) => {
          this.#startingIsolated.delete(pending)
          this.#isolated.add(client)
          void client.connection.closed.then(() => this.#isolated.delete(client))
          return client
        },
        (err: unknown) => {
          this.#startingIsolated.delete(pending)
          throw err
        },
      )
    }
    this.#clients.set(key, pending)
    const forget = () => {
      if (this.#clients.get(key) === pending) this.#clients.delete(key)
    }
    void pending.then(({ connection }) => connection.closed.then(forget), forget)
    return pending
  }

  async #release(client: AcpClient) {
    if (this.#isolated.has(client) && ![...this.#opened.values()].some((session) => session.client === client))
      await closeCli(client.connection)
  }

  async #connect(
    profile: ReturnType<AgentConnection>,
    models: string[],
    unattended: boolean,
    isolated: boolean,
    recovery = false,
  ): Promise<AcpClient> {
    const bin = typeof this.opts.bin === 'string' ? this.opts.bin : this.opts.bin()
    if (!bin) throw new AntigravityCliUnavailableError()
    let connection: ClientConnection
    const app = new ClientApp()
      .onNotification('session/update', ({ params }) => this.#update(params, connection))
      .onRequest('session/request_permission', ({ params, signal }) => {
        const id = publicId(params.sessionId)
        const session = this.#opened.get(id)
        const turn = session?.history.turn
        if (!session?.history.live || session.client.connection !== connection || !turn)
          return { outcome: { outcome: 'cancelled' } }
        if (session.activeTurn) {
          this.#recordFirstEvent(session, session.activeTurn, 'request_permission')
          this.#confirmDispatch(session, session.activeTurn)
        }
        return this.#approvals.request(id, turn.id, params, signal, () => this.interrupt(id, turn.id))
      })
      .onRequest('elicitation/create', ({ params, signal }) => {
        if (!('sessionId' in params) || typeof params.sessionId !== 'string') return { action: 'decline' }
        const id = publicId(params.sessionId)
        const session = this.#opened.get(id)
        const turn = session?.history.turn
        if (!session?.activeTurn || !session.history.live || session.client.connection !== connection || !turn)
          return { action: 'cancel' }
        this.#recordFirstEvent(session, session.activeTurn, 'elicitation')
        this.#confirmDispatch(session, session.activeTurn)
        return this.#approvals.requestInput(id, turn.id, params, signal, () => this.interrupt(id, turn.id))
      })
    const cwd = this.opts.workspaceRoots[0]
    if (!cwd) throw new Error('Antigravity 需要至少一个工作区。')
    const useGateway = models.length > 0
    const credentials = profile ?? this.opts.nativeConnection?.()
    const proxyEnv = this.opts.proxyEnv?.()
    connection = await (this.opts.connect ?? connectCli)(
      app,
      cwd,
      bin,
      credentials?.apiKey,
      credentials?.baseUrl,
      useGateway,
      unattended,
      !recovery,
      proxyEnv,
    )
    let gateway: AcpClient['gateway']
    try {
      const info = await connection.agent.request(
        'initialize',
        {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: {
            elicitation: { form: {} },
            ...(useGateway ? { auth: { _meta: { gateway: true } } } : {}),
          },
          clientInfo: { name: 'AiveOS', version: '1' },
        },
        deadline(),
      )
      if (
        info.protocolVersion !== PROTOCOL_VERSION ||
        !info.agentCapabilities?.loadSession ||
        !info.agentCapabilities.sessionCapabilities?.list
      )
        throw new Error('此 Antigravity CLI 不支持所需的 ACP 会话接口，请更新 agy。')
      if (profile && useGateway) {
        if (!info.authMethods?.some((method) => method.id === 'gateway'))
          throw new Error('此 Antigravity CLI 不支持供应商模型网关，请更新 agy。')
        // Authentication/discovery must never send a resumed turn to an
        // unconfigured supplier model. Enable this front on an explicit prompt.
        gateway = await startModelGateway(profile, models, true, proxyEnv)
        await connection.agent.request(
          'authenticate',
          {
            methodId: 'gateway',
            _meta: { gateway: { baseUrl: gateway.baseUrl, headers: gateway.headers } },
          },
          deadline(),
        )
      } else if (credentials?.apiKey) {
        if (!info.authMethods?.some((method) => method.id === 'gemini-api-key'))
          throw new Error('此 Antigravity CLI 不支持 Gemini API Key 登录，请更新 agy。')
        try {
          await connection.agent.request('authenticate', { methodId: 'gemini-api-key' }, deadline())
        } catch {
          throw new Error('Antigravity 无法使用当前 Gemini API Key，请检查执行机配置或供应商设置。')
        }
      }
      void connection.closed.then(async () => {
        gateway?.close()
        const owned = [...this.#opened.values()].filter((session) => session.client.connection === connection)
        for (const session of owned) {
          if (session.history.live) this.#finish(session, 'failed', 'Antigravity CLI 已断开连接。')
        }
        await closeCli(connection)
        for (const session of owned) {
          if (this.#opened.get(session.summary.id) === session && session.client.connection === connection)
            this.#opened.delete(session.summary.id)
        }
      })
      return { connection, info, gateway, unattended }
    } catch (err) {
      gateway?.close()
      await closeCli(connection)
      throw err
    }
  }

  async start() {
    await this.#client()
  }
  get hasActiveTurn() {
    return [...this.#opened.values()].some((session) => session.starting || session.history.live)
  }
  async #closeClients() {
    const starting = [...this.#clients.values(), ...this.#startingIsolated]
    const shared = await Promise.all(starting.map((pending) => pending.catch(() => undefined)))
    await Promise.all(
      [...new Set([...shared, ...this.#isolated])].map((client) => client && closeCli(client.connection)),
    )
    this.#permissionModes = undefined
    this.#models = []
    this.#modelsAt = 0
  }

  async #ensureRecovery() {
    if (this.#recovering) return this.#recovering
    const interrupted = this.#journal.pending().filter((id) => {
      const session = this.#opened.get(id)
      return !session || session.client.connection.signal.aborted || (!session.history.live && !session.starting)
    })
    if (!interrupted.length) return
    if (this.hasActiveTurn) throw clientError('其他 Antigravity 会话正在执行，待结束后恢复中断的会话。', 409)
    this.#recovering = this.#recover(interrupted).finally(() => {
      this.#recovering = undefined
    })
    return this.#recovering
  }

  async #recover(ids: string[]) {
    // AGY resumes interrupted native work when a server authenticates. Use a
    // single monolithic ACP process for reconciliation, never several workers.
    await this.#closeClients()
    const profile = this.opts.profile?.()
    const models = supplierModels(profile).slice(0, ACP_CATALOG_LIMIT)
    const client = await this.#connect(profile, models, false, true, true)
    try {
      for (const id of ids) {
        let native: SessionInfo | undefined
        const seen = new Set<string>()
        let cursor: string | undefined
        do {
          const page = await client.connection.agent.request('session/list', { cursor }, deadline())
          native = page.sessions.find((info) => publicId(info.sessionId) === id)
          cursor = page.nextCursor ?? undefined
          if (cursor && seen.has(cursor)) throw new Error('Antigravity 返回了重复的会话列表游标。')
          if (cursor) seen.add(cursor)
        } while (!native && cursor)
        if (native) {
          if (!this.#allowed(native)) throw clientError('中断的 Antigravity 会话位于工作区范围外。', 409)
          const cwd = await resolveDirectory(
            workspaceAccessRoots(this.opts.workspaceRoots, this.opts.workspaceMountedAccess),
            workspacePath(native.cwd),
          )
          const method = client.info.agentCapabilities?.sessionCapabilities?.resume ? 'session/resume' : 'session/load'
          await client.connection.agent.request(
            method,
            { sessionId: native.sessionId, cwd, mcpServers: [] },
            deadline(120_000),
          )
          await client.connection.agent.notify('session/cancel', { sessionId: native.sessionId })
          if (!client.info.agentCapabilities?.sessionCapabilities?.close)
            throw clientError('当前 Antigravity CLI 不支持安全恢复中断会话，请更新 agy。', 409)
          await client.connection.agent.request('session/close', { sessionId: native.sessionId }, deadline())
        }
        this.#journal.clear(id)
      }
    } finally {
      await closeCli(client.connection)
    }
  }

  async stop() {
    if (this.#stopping) return this.#stopping
    this.#stopping = (async () => {
      await this.#recovering?.catch(() => undefined)
      const running = [...this.#opened.values()].filter((session) => session.history.live)
      await Promise.all(
        running.map(async (session) => {
          try {
            if (session.activeTurn) session.activeTurn.cancelling = true
            await session.client.connection.agent.notify('session/cancel', { sessionId: session.nativeId })
            await this.#closeNative(session)
            this.#journal.clear(session.summary.id)
            if (session.history.live) this.#finish(session, 'interrupted')
          } catch {
            // Keep the journal entry until a later recovery confirms closure.
          }
        }),
      )
      await this.#closeClients()
    })().finally(() => {
      this.#stopping = undefined
    })
    return this.#stopping
  }

  async probe(): Promise<ProviderProbe> {
    const base = { id: this.id, displayName: this.displayName }
    try {
      const client = await this.#client()
      const { connection, info } = client
      const version = info.agentInfo?.version
      try {
        await connection.agent.request('session/list', { cwd: this.opts.workspaceRoots[0] }, deadline())
      } catch (err) {
        if (!authRequired(err)) throw err
        if (!this.#opened.size) await closeCli(connection) // Next probe picks up a login completed in a terminal.
        return { ...base, version, available: true, authenticated: false, detail: loginHint }
      }
      let detail: string | undefined
      if (!this.#permissionModes) {
        try {
          await this.#probeControls(client)
        } catch (error) {
          detail = catalogueError(error).message
        }
      }
      return {
        ...base,
        version,
        available: true,
        authenticated: true,
        permissionModes: this.#permissionModes ?? ['on-request'],
        ...(detail ? { detail } : {}),
      }
    } catch (err) {
      return { ...base, available: false, detail: (err as Error).message }
    }
  }

  #probeControls(client: AcpClient) {
    if (!client.info.agentCapabilities?.sessionCapabilities?.close) return
    // An empty probe session is closed immediately. Share it between status and model requests.
    this.#controlProbe ??= (async () => {
      const catalogue = this.#models
      const { controls, efforts } = await this.#inspectModelControls(client, this.opts.workspaceRoots[0], {
        prefetchEfforts: !client.gateway,
      })
      if (client.connection.signal.aborted || this.#stopping) return
      this.#permissionModes ??= permissionModes(controls, client)
      if (!client.gateway && catalogue === this.#models) this.#rememberModels(controls, efforts)
    })().finally(() => {
      this.#controlProbe = undefined
    })
    return this.#controlProbe
  }

  async #inspectModelControls(
    client: AcpClient,
    cwd: string,
    options: InspectionOptions = {},
  ): Promise<ModelInspection> {
    if (client.gateway) return this.#inspectControls(client, cwd, options)
    // A timed-out session/new can leave an ACP worker behind. Keep read-only
    // model discovery in a disposable front so closing it leaves live turns alone.
    const inspection = await this.#client(undefined, false, true)
    try {
      return await this.#inspectControls(inspection, cwd, options)
    } finally {
      await closeCli(inspection.connection)
    }
  }

  async #inspectControls(
    client: AcpClient,
    cwd: string,
    { model, prefetchEfforts }: InspectionOptions,
  ): Promise<ModelInspection> {
    const { agent } = client.connection
    if (!client.info.agentCapabilities?.sessionCapabilities?.close)
      throw clientError('当前 Antigravity CLI 不支持探测新会话的模型配置，请更新 agy。', 409)
    const startup = deadline(30_000)
    const result = await agent.request('session/new', { cwd, mcpServers: [] }, startup).catch((error) => {
      if (startup.cancellationSignal.aborted) throw clientError('Antigravity CLI 读取模型配置超时，请重试。', 504)
      throw error
    })
    try {
      const controls: Controls = result
      if (!model && !prefetchEfforts) return { controls }
      const current = modelControl(controls.configOptions ?? [], controls.models)
      if (model) {
        if (current?.current === model) return { controls }
        if (!current?.configId || !current.choices.some(({ value }) => value === model))
          throw clientError('Antigravity 当前无法获取选定模型的思考档位。', 400)
        return { controls: await this.#selectInspectionModel(agent, result.sessionId, current.configId, model) }
      }
      if (!current?.configId) return { controls }

      // Reuse the first probe session to avoid paying for another session/new on each model switch.
      const efforts = new Map<string, string[]>()
      const budget = deadline(750)
      for (const { value } of current.choices) {
        if (budget.cancellationSignal.aborted) break
        if (value === current.current) continue
        try {
          const selected = await this.#selectInspectionModel(agent, result.sessionId, current.configId, value, budget)
          efforts.set(value, thinkingLevels(selected))
        } catch {
          // An unread model keeps its on-demand lookup.
        }
      }
      return { controls, efforts }
    } finally {
      await agent.request('session/close', { sessionId: result.sessionId }, deadline())
    }
  }

  async #selectInspectionModel(
    agent: ClientConnection['agent'],
    sessionId: string,
    configId: string,
    model: string,
    timeout = deadline(),
  ): Promise<Controls> {
    const selected = await agent.request('session/set_config_option', { sessionId, configId, value: model }, timeout)
    if (modelControl(selected.configOptions ?? [])?.current !== model)
      throw clientError('Antigravity CLI 未应用选定的模型。', 502)
    return selected
  }

  async resolveDefaultModel(cwd: string): Promise<string> {
    const supplierDefault = supplierModels(this.opts.profile?.())[0]
    if (supplierDefault) return supplierDefault
    const client = await this.#client()
    const { controls } = await this.#inspectModelControls(client, cwd)
    const model = modelControl(controls.configOptions ?? [], controls.models)
    if (!model?.choices.some(({ value }) => value === model.current))
      throw clientError('Antigravity CLI 未报告可用的默认模型。', 503)
    return model.current
  }

  get modelsUpdatedAt() {
    return this.#modelsAt || undefined
  }

  async listModels(model?: string, refresh = false): Promise<ModelInfo[]> {
    const profile = this.opts.profile?.()
    const models = supplierModels(profile)
    if (models.length)
      return models.map((id) => ({
        id,
        displayName: id,
        efforts: [],
        contextWindow: profile?.modelContextWindows?.[id],
      }))
    try {
      if (refresh || !this.#models.length || Date.now() - this.#modelsAt >= MODEL_TTL_MS) {
        const previous = this.#models
        const client = await this.#client()
        if (previous === this.#models) await this.#probeControls(client)
        // A concurrent probe or live session can also supply a newer catalogue.
        // An empty inspection leaves the old one untouched and must not renew its TTL.
        if (previous === this.#models || !this.#models.length)
          throw clientError('Antigravity CLI 暂未返回可选模型，请重试。', 502)
      }
      if (model && this.#models.some((entry) => entry.id === model && entry.efforts === undefined)) {
        const client = await this.#client()
        const { controls } = await this.#inspectModelControls(client, this.opts.workspaceRoots[0], { model })
        if (!client.connection.signal.aborted && !this.#stopping) this.#rememberModels(controls)
      }
    } catch (error) {
      throw catalogueError(error)
    }
    return this.#models
  }

  async inspectModel(model: string): Promise<ModelInfo | null> {
    const models = await this.listModels(model)
    return models.find((item) => item.id === model && item.efforts !== undefined) ?? null
  }

  async listProjects() {
    return listWorkspaceProjects(this.opts.workspaceRoots)
  }

  #boundMetadata() {
    if (this.#known.size > MAX_KNOWN_SESSIONS) {
      for (const id of this.#known.keys()) {
        if (this.#known.size <= MAX_KNOWN_SESSIONS) break
        if (this.#opened.has(id) || this.#loading.has(id) || this.#closing.has(id)) continue
        this.#known.delete(id)
        this.#revisions.delete(id)
      }
    }
    if (this.#revisions.size > MAX_KNOWN_SESSIONS) {
      for (const id of this.#revisions.keys()) {
        if (this.#revisions.size <= MAX_KNOWN_SESSIONS) break
        if (this.#opened.has(id) || this.#known.has(id)) continue
        this.#revisions.delete(id)
      }
    }
  }

  #remember(info: SessionInfo, client: AcpClient, created = false) {
    const id = publicId(info.sessionId)
    let summary = this.#known.get(id)
    const time = Date.parse(info.updatedAt ?? '') || (created ? Date.now() : 0)
    const prefs = this.#prefs.get(id)
    if (!summary) {
      summary = {
        id,
        provider: this.id,
        title: '',
        preview: '',
        cwd: workspacePath(info.cwd),
        createdAt: time,
        updatedAt: time,
        needsAttention: false,
        status: 'idle',
        sandbox: prefs?.approvalPolicy === 'never' ? 'danger-full-access' : 'workspace-write',
        approvalPolicy: prefs?.approvalPolicy ?? 'on-request',
        canDelete: Boolean(client.info.agentCapabilities?.sessionCapabilities?.delete),
        ...(prefs?.pinned ? { pinned: true } : {}),
        ...(prefs?.archived ? { archived: true } : {}),
      }
      this.#known.set(id, summary)
      this.#boundMetadata()
    }
    if (info.updatedAt) {
      this.#revisions.set(id, info.updatedAt)
      const open = this.#opened.get(id)
      if (open && open.revision !== info.updatedAt) {
        // The native list also reports revisions written by our own prompts
        // (including delayed post-turn title/WAL flushes). Only a newer
        // external revision outside that settle window requires reloading.
        const ownPostTurnFlush = Boolean(open.finishedAt && time - open.finishedAt <= 5_000)
        if (!open.starting && !open.history.live && time > summary.updatedAt && !ownPostTurnFlush) open.stale = true
        else if (!open.stale) open.revision = info.updatedAt
      }
    }
    summary.title = prefs?.title ?? (info.title || summary.title)
    summary.updatedAt = Math.max(summary.updatedAt, time)
    return summary
  }

  #allowed(info: SessionInfo) {
    try {
      for (const dir of [info.cwd, ...(info.additionalDirectories ?? [])]) {
        const cwd = workspacePath(dir)
        if (!path.isAbsolute(cwd)) return false
        resolveInside(workspaceAccessRoots(this.opts.workspaceRoots, this.opts.workspaceMountedAccess), cwd)
      }
      return true
    } catch {
      return false
    }
  }

  async #discover(cwd: string | undefined, visit: (summary: SessionSummary) => boolean) {
    const client = await this.#client()
    const seen = new Set<string>()
    let cursor: string | undefined
    do {
      const page = await client.connection.agent.request(
        'session/list',
        { ...(cwd ? { cwd } : {}), cursor },
        deadline(),
      )
      for (const info of page.sessions) {
        if (this.#allowed(info) && visit(this.#remember(info, client))) return
      }
      cursor = page.nextCursor ?? undefined
      if (cursor && seen.has(cursor)) throw new Error('Antigravity 返回了重复的会话列表游标。')
      if (cursor) seen.add(cursor)
    } while (cursor)
  }

  async listSessions(opts: ListSessionsOptions = {}) {
    const found = new Map<string, SessionSummary>()
    const search = opts.search?.trim().toLowerCase()
    const include = (summary: SessionSummary) => {
      if (
        Boolean(summary.archived) === Boolean(opts.archived) &&
        (!opts.cwd || path.relative(opts.cwd, summary.cwd) === '') &&
        (!search || summary.title.toLowerCase().includes(search))
      )
        found.set(summary.id, summary)
    }
    // A new conversation may not appear in the native list until its first prompt.
    for (const open of this.#opened.values()) {
      if (open.history.live || !this.#revisions.has(open.summary.id)) include(open.summary)
    }
    try {
      await this.#discover(opts.cwd, (summary) => {
        include(summary)
        return false
      })
    } catch (err) {
      if (!(err instanceof AntigravityCliUnavailableError) && !authRequired(err)) throw err
    }
    return [...found.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, opts.limit)
  }

  async getSession(id: string) {
    if (!id.startsWith('agy:')) return null
    if (!this.#known.has(id)) await this.#discover(undefined, (s) => s.id === id)
    return this.#known.get(id) ?? null
  }

  #open(summary: SessionSummary, client: AcpClient, historyLoaded = false) {
    const session: OpenSession = {
      client,
      nativeId: summary.id.slice(4),
      summary,
      options: [],
      commands: [],
      starting: false,
      historyLoaded,
      revision: this.#revisions.get(summary.id),
      historyRevision: this.#historyRevision(summary.id.slice(4)),
      touched: Date.now(),
      history: new AgyTranscript(summary.id, this.#emit, this.#images),
    }
    this.#opened.set(summary.id, session)
    return session
  }

  #historyRevision(nativeId: string) {
    return (this.opts.historyRevision ?? nativeHistoryRevision)(nativeId)
  }

  #rememberModels(data: Controls, inspectedEfforts?: Map<string, string[]>) {
    const model = modelControl(data.configOptions ?? [], data.models)
    if (!model?.choices.length) return
    const efforts = thinkingLevels(data)
    const previous = new Map(this.#models.map((entry) => [entry.id, entry.efforts]))
    this.#models = model.choices.map(({ value, name }) => ({
      id: value,
      displayName: name,
      efforts: value === model.current ? efforts : (inspectedEfforts?.get(value) ?? previous.get(value)),
    }))
    this.#modelsAt = Date.now()
  }

  #controls(session: OpenSession, data: Controls) {
    if (data.modes) session.mode = data.modes
    const options = data.configOptions
    if (options) {
      const reportsModel = selectOption(options, 'model') || data.models !== undefined
      const hasModel = modelControl(session.options, session.legacyModels)
      session.options =
        hasModel && !reportsModel
          ? [...options, ...session.options.filter((option) => !options.some(({ id }) => id === option.id))]
          : options
    }
    if (data.models !== undefined) session.legacyModels = data.models
    else if (selectOption(data.configOptions ?? [], 'model')) session.legacyModels = undefined
    session.summary.permissionModes = permissionModes(
      { modes: session.mode, configOptions: session.options },
      session.client,
    )
    if (!session.client.unattended) this.#permissionModes = session.summary.permissionModes
    const model = modelControl(session.options, session.legacyModels)
    const effort = selectOption(session.options, 'thought_level')
    const current = model?.choices.some(({ value }) => value === model.current) ? model.current : undefined
    const { gateway } = session.client
    session.summary.model = current && gateway ? gateway.byAcpId.get(current) : current
    session.summary.reasoningEffort =
      !session.client.gateway && effort?.type === 'select' ? effort.currentValue : undefined
    if (!gateway) this.#rememberModels(data)
  }

  async #configure(session: OpenSession, opts: TurnOptions, forceModel = false) {
    const { connection, gateway } = session.client
    const modelId = opts.model && gateway ? acpModelId(opts.model) : opts.model
    if (modelId) {
      const model = modelControl(session.options, session.legacyModels)
      if (!model?.choices.some((entry) => entry.value === modelId))
        throw clientError('Antigravity 当前不提供选定的模型，请重新选择。', 400)
      if (forceModel || modelId !== model.current) {
        if (model.configId !== undefined) {
          this.#controls(
            session,
            await connection.agent.request(
              'session/set_config_option',
              { sessionId: session.nativeId, configId: model.configId, value: modelId },
              deadline(),
            ),
          )
        } else if (session.legacyModels) {
          await connection.agent.request('session/set_model', { sessionId: session.nativeId, modelId }, deadline())
          this.#controls(session, { models: { ...session.legacyModels, currentModelId: modelId } })
        }
      }
    }
    if (opts.effort) {
      const option = selectOption(session.options, 'thought_level')
      if (option?.type !== 'select' || !values(option).some((entry) => entry.value === opts.effort))
        throw clientError('Antigravity 当前不支持选定的思考强度，请重新选择。', 400)
      if (opts.effort !== option.currentValue)
        this.#controls(
          session,
          await connection.agent.request(
            'session/set_config_option',
            { sessionId: session.nativeId, configId: option.id, value: opts.effort },
            deadline(),
          ),
        )
    }
    if (modelId && session.summary.model !== opts.model) {
      if (gateway) session.stale = true
      else session.modelLookupFailed = true
      throw clientError(
        gateway ? 'Antigravity CLI 未应用选定的供应商模型。' : 'Antigravity CLI 未应用选定的模型。',
        502,
      )
    }
  }

  async #configureNativeTurn(session: OpenSession, opts: TurnOptions, previous?: string | null) {
    const control = modelControl(session.options, session.legacyModels)
    const available = control?.choices ?? []
    if (!available.length && (control || session.modelLookupFailed))
      throw clientError('Antigravity 未能获取可用模型。请检查执行机的 Antigravity 登录和网络连接后重试。', 503)
    const remembered = available.find(({ value }) => value === previous)?.value
    const model = opts.model || remembered || session.summary.model || available[0]?.value
    await this.#configure(session, { ...opts, model }, session.modelLookupFailed)
  }

  async #configurePermission(session: OpenSession, policy: ApprovalPolicy) {
    const mode = nativeMode(policy)
    const option = selectOption(session.options, 'mode')
    const current = option?.type === 'select' ? option.currentValue : session.mode?.currentModeId
    if (policy !== 'on-request' && !session.summary.permissionModes?.includes(policy))
      throw clientError('当前 Antigravity CLI 不支持所选权限模式。', 400)
    if (session.client.unattended !== (policy === 'never')) throw new Error('Antigravity 权限与执行进程不一致。')
    if (current && current !== mode) {
      if (option?.type === 'select') {
        this.#controls(
          session,
          await session.client.connection.agent.request(
            'session/set_config_option',
            { sessionId: session.nativeId, configId: option.id, value: mode },
            deadline(),
          ),
        )
        const applied = selectOption(session.options, 'mode')
        if (applied?.type !== 'select' || applied.currentValue !== mode)
          throw clientError('Antigravity CLI 未应用选定的权限模式。', 502)
      } else {
        await session.client.connection.agent.request(
          'session/set_mode',
          { sessionId: session.nativeId, modeId: mode },
          deadline(),
        )
        if (session.mode) session.mode.currentModeId = mode
      }
    }
    session.summary.approvalPolicy = policy
    session.summary.sandbox = policy === 'never' ? 'danger-full-access' : 'workspace-write'
    this.#prefs.set(session.summary.id, {
      approvalPolicy: policy,
      sandbox: session.summary.sandbox,
      model: session.client.gateway ? (session.summary.model ?? undefined) : undefined,
    })
  }

  async createSession(opts: CreateSessionOptions) {
    const policy = permissionFor(opts)
    const cwd = isBotWorkspacePath(this.opts.stateDir, opts.cwd)
      ? opts.cwd
      : await resolveDirectory(
          workspaceAccessRoots(this.opts.workspaceRoots, this.opts.workspaceMountedAccess),
          opts.cwd,
        )
    const model = opts.model || supplierModels(this.opts.profile?.())[0]
    const client = await this.#client(model, policy === 'never')
    const sessionMcp = opts.mcpServer
    const mcpServers: McpServer[] = sessionMcp
      ? [
          {
            type: 'http',
            name: sessionMcp.name,
            url: sessionMcp.url,
            headers: Object.entries(sessionMcp.headers ?? {}).map(([name, value]) => ({ name, value })),
          },
        ]
      : []
    let session: OpenSession | undefined
    try {
      const result = await client.connection.agent.request('session/new', { cwd, mcpServers }, deadline(30_000))
      const summary = this.#remember({ sessionId: result.sessionId, cwd }, client, true)
      session = this.#open(summary, client, true)
      this.#controls(session, result)
      await this.#configure(session, { model })
      await this.#configurePermission(session, policy)
      this.#prune(session)
      return summary
    } catch (err) {
      if (session) {
        try {
          await this.#discard(session)
          this.#known.delete(session.summary.id)
        } catch {
          // Keep the owner until a native close succeeds.
          session.stale = true
        }
      }
      if (authRequired(err)) throw clientError(loginHint, 409)
      throw err
    }
  }

  async #closeNative(session: OpenSession) {
    const { connection, info } = session.client
    if (connection.signal.aborted) return
    if (!info.agentCapabilities?.sessionCapabilities?.close)
      throw clientError('当前 Antigravity CLI 不支持安全关闭会话，请更新 agy。', 409)
    try {
      await connection.agent.request('session/close', { sessionId: session.nativeId }, deadline())
    } catch (err) {
      if (!(err instanceof RequestError) || err.code !== -32002) throw err
    }
  }

  async #detach(session: OpenSession) {
    const id = session.summary.id
    // Retain the old owner if ACP did not confirm the close. Retrying a load
    // must not attach a second worker to a possibly still-running session.
    await this.#closeNative(session)
    if (session.client.connection.signal.aborted) await closeCli(session.client.connection)
    if (this.#opened.get(id) === session) this.#opened.delete(id)
    await this.#release(session.client)
  }

  #discard(session: OpenSession) {
    const id = session.summary.id
    if (this.#opened.get(id) !== session) return
    const pending = this.#closing.get(id)
    if (pending) return pending
    const closing = this.#detach(session).finally(() => this.#closing.delete(id))
    this.#closing.set(id, closing)
    return closing
  }

  async #attach(session: OpenSession, replay: boolean) {
    const { connection, info } = session.client
    const cwd = isBotWorkspacePath(this.opts.stateDir, session.summary.cwd)
      ? session.summary.cwd
      : await resolveDirectory(
          workspaceAccessRoots(this.opts.workspaceRoots, this.opts.workspaceMountedAccess),
          session.summary.cwd,
        )
    const sessionMcp = this.opts.resolveSessionMcp?.(session.summary.id)
    const mcpServers: McpServer[] = sessionMcp
      ? [
          {
            type: 'http',
            name: sessionMcp.name,
            url: sessionMcp.url,
            headers: Object.entries(sessionMcp.headers ?? {}).map(([name, value]) => ({ name, value })),
          },
        ]
      : []
    const method = !replay && info.agentCapabilities?.sessionCapabilities?.resume ? 'session/resume' : 'session/load'
    const result = await connection.agent.request(
      method,
      { sessionId: session.nativeId, cwd, mcpServers },
      deadline(120_000),
    )
    if (method === 'session/load') session.historyLoaded = true
    this.#controls(session, result)
  }

  async #load(id: string, opts: LoadOptions = {}): Promise<OpenSession> {
    const { checkHistory = true, replay = true, unattended, model } = opts
    if (this.#recovering) await this.#recovering
    const owner = this.#opened.get(id)
    if (
      this.#journal.pending().includes(id) &&
      (!owner || owner.client.connection.signal.aborted || (!owner.history.live && !owner.starting))
    )
      await this.#ensureRecovery()
    const closing = this.#closing.get(id)
    if (closing) await closing
    const loading = this.#loading.get(id)
    if (loading) {
      const loaded = await loading
      if (!replay || loaded.historyLoaded || loaded.starting || loaded.history.live) return loaded
    }
    const existing = this.#opened.get(id)
    if (
      checkHistory &&
      existing &&
      !existing.starting &&
      !existing.history.live &&
      (existing.history.turns.length || this.#revisions.has(id))
    ) {
      const revision = this.#historyRevision(existing.nativeId)
      if (revision && revision !== existing.historyRevision) existing.stale = true
    }
    if (
      existing &&
      !existing.client.connection.signal.aborted &&
      (!existing.stale || existing.starting || existing.history.live) &&
      (!replay || existing.historyLoaded || existing.starting || existing.history.live)
    ) {
      existing.touched = Date.now()
      return existing
    }
    const pending = this.#restore(id, existing, { replay, unattended, model }).finally(() => this.#loading.delete(id))
    this.#loading.set(id, pending)
    return pending
  }

  async #restore(id: string, existing?: OpenSession, opts: Omit<LoadOptions, 'checkHistory'> = {}) {
    const summary = await this.getSession(id)
    if (!summary) throw new SessionNotFoundError(id)
    const models = supplierModels(this.opts.profile?.())
    const prefs = this.#prefs.get(id)
    const saved = prefs?.model
    const requestedModel = opts.model && models.includes(opts.model) ? opts.model : undefined
    const model = requestedModel ?? (saved && models.includes(saved) ? saved : models[0])
    const unattended = opts.unattended ?? (prefs?.approvalPolicy ?? summary.approvalPolicy) === 'never'
    const replay = opts.replay !== false
    // Hand off ownership before starting a new client. Closing a native AGY
    // session can cancel its execution, so never overlap the two attachments.
    if (existing) await this.#detach(existing)
    // A CLI process can keep a stale session snapshot even after close/load.
    // Use an isolated front when replacing an existing/stale attachment or
    // replaying history, while cold resume-only attaches reuse the shared
    // `--process-per-session` front to avoid paying a cold CLI spawn.
    const isolated = Boolean(existing || replay)
    const client = await this.#client(model, unattended, isolated)
    let session: OpenSession | undefined
    let attached = false
    try {
      session = this.#open(summary, client, false)
      await this.#attach(session, replay)
      attached = true
      if (session.historyLoaded) session.history.finish('completed')
      if (model) {
        await this.#configure(session, { model })
        this.#prefs.set(id, { model })
      }
      // Opening history reports the remembered selection. The next turn applies it.
      if (summary.approvalPolicy && !summary.permissionModes?.includes(summary.approvalPolicy)) {
        summary.approvalPolicy = 'on-request'
        summary.sandbox = 'workspace-write'
        this.#prefs.set(id, { approvalPolicy: 'on-request', sandbox: 'workspace-write' })
      }
      session.historyRevision = this.#historyRevision(session.nativeId)
      this.#prune(session)
      return session
    } catch (err) {
      if (session) {
        if (attached) {
          // This front was allocated solely for the failed attachment. If close
          // itself fails, terminate it before allowing another restore attempt.
          try {
            await this.#discard(session)
          } catch {
            if (isolated) await closeCli(client.connection)
            else if (this.#opened.get(id) === session) this.#opened.delete(id)
          }
        } else {
          if (this.#opened.get(id) === session) this.#opened.delete(id)
          await this.#release(client)
        }
      } else await this.#release(client)
      if (err instanceof RequestError && err.code === -32002) {
        this.#known.delete(id)
        throw new SessionNotFoundError(id)
      }
      if (authRequired(err)) throw clientError(loginHint, 409)
      throw err
    }
  }

  #prune(current: OpenSession) {
    const limit = Math.max(1, this.opts.maxOpenSessions ?? 6)
    const excess = this.#opened.size - this.#closing.size - limit
    if (excess <= 0) return
    const idle = [...this.#opened.values()].filter(
      (s) =>
        s !== current &&
        !s.starting &&
        !s.history.live &&
        !this.#loading.has(s.summary.id) &&
        !this.#closing.has(s.summary.id),
    )
    for (const session of idle.sort((a, b) => a.touched - b.touched).slice(0, excess)) {
      void this.#discard(session)?.catch(() => undefined)
    }
  }

  async getTranscript(id: string, opts: PageOptions = {}): Promise<Transcript | null> {
    if (!(await this.getSession(id))) return null
    const session = await this.#load(id, { checkHistory: !opts.cursor, replay: true })
    return { session: session.summary, ...session.history.page(opts) }
  }

  async resumeSession(id: string, opts?: { model?: string; approvalPolicy?: ApprovalPolicy }) {
    if (!(await this.getSession(id))) return null
    const unattended = opts?.approvalPolicy === 'never' ? true : opts?.approvalPolicy !== undefined ? false : undefined
    const session = await this.#load(id, { checkHistory: false, replay: false, unattended, model: opts?.model })
    this.#emit({ kind: 'commands.updated', threadId: id, commands: session.commands })
    return session.summary
  }

  async refreshSession(id: string) {
    const summary = await this.getSession(id)
    if (!summary) return null
    const open = this.#opened.get(id)
    if (
      open &&
      !open.starting &&
      !open.history.live &&
      !this.#loading.has(id) &&
      !this.#closing.has(id) &&
      !this.#historyRevision(open.nativeId) &&
      (open.history.turns.length || this.#revisions.has(id))
    ) {
      // The trajectory revision is checked in #load. Installations without a
      // readable native revision fall back to the ACP list's timestamp.
      try {
        await this.#discover(summary.cwd, (candidate) => candidate.id === id)
      } catch {
        // A transient metadata error must not prevent reading a cached chat.
      }
    }
    const session = await this.#load(id, { checkHistory: true, replay: true })
    this.#emit({ kind: 'commands.updated', threadId: id, commands: session.commands })
    return session.summary
  }

  async renameSession(id: string, name: string) {
    const summary = await this.getSession(id)
    if (!summary) throw new SessionNotFoundError(id)
    this.#prefs.set(id, { title: name })
    summary.title = name
    this.#emit({ kind: 'thread.title', threadId: id, title: name })
  }

  async archiveSession(id: string, archived = true) {
    const summary = await this.getSession(id)
    if (!summary) throw new SessionNotFoundError(id)
    this.#prefs.set(id, { archived })
    summary.archived = archived
  }

  async pinSession(id: string, pinned: boolean) {
    const summary = await this.getSession(id)
    if (!summary) throw new SessionNotFoundError(id)
    this.#prefs.set(id, { pinned })
    summary.pinned = pinned
  }

  async deleteSession(id: string) {
    const summary = await this.getSession(id)
    if (!summary) throw new SessionNotFoundError(id)
    if (!summary.canDelete) throw clientError('此版本的 Antigravity CLI 仅支持在终端内删除会话。', 501)
    const open = this.#opened.get(id)
    if (open?.history.live || open?.starting || this.#loading.has(id) || this.#closing.has(id))
      throw clientError('此 Antigravity 会话正在使用。', 409)
    const { connection } = open?.client ?? (await this.#client())
    await connection.agent.request('session/delete', { sessionId: id.slice(4) }, deadline())
    this.#opened.delete(id)
    if (open) await this.#release(open.client)
    this.#known.delete(id)
    this.#revisions.delete(id)
    this.#prefs.forget(id)
  }

  #update({ sessionId, update }: SessionNotification, connection: ClientConnection) {
    const id = publicId(sessionId)
    const session = this.#opened.get(id)
    if (!session || session.client.connection !== connection) return
    if (
      session.activeTurn &&
      (update.sessionUpdate === 'user_message_chunk' ||
        update.sessionUpdate === 'agent_message_chunk' ||
        update.sessionUpdate === 'agent_thought_chunk' ||
        update.sessionUpdate === 'tool_call')
    ) {
      this.#recordFirstEvent(session, session.activeTurn, update.sessionUpdate)
      this.#confirmDispatch(session, session.activeTurn)
    }
    switch (update.sessionUpdate) {
      case 'session_info_update':
        if (update.title && !this.#prefs.get(id)?.title) {
          session.summary.title = update.title
          if (session.history.live) this.#emit({ kind: 'thread.title', threadId: id, title: update.title })
        }
        if (!session.history.live && !session.starting)
          session.historyRevision = this.#historyRevision(session.nativeId)
        break
      case 'config_option_update':
        this.#controls(session, update)
        break
      case 'current_mode_update':
        if (session.mode) session.mode.currentModeId = update.currentModeId
        break
      case 'available_commands_update':
        session.commands = update.availableCommands.map((c) => c.name.replace(/^\//, ''))
        if (session.history.live) this.#emit({ kind: 'commands.updated', threadId: id, commands: session.commands })
        break
      default:
        if (session.history.live || this.#loading.has(id)) session.history.update(update)
    }
  }

  #status(id: string) {
    const session = this.#opened.get(id)
    if (!session) return
    const status: SessionStatus = this.#approvals.pendingStatus(id) ?? (session.history.live ? 'working' : 'idle')
    session.summary.status = status
    session.summary.needsAttention = status === 'waitingApproval' || status === 'waitingInput'
    this.#emit({ kind: 'session.status', threadId: id, status })
  }

  #recordFirstEvent(session: OpenSession, turn: ActiveTurn, eventType: string) {
    if (turn.firstEventRecorded || turn.submittedAt === undefined) return
    const current = session.history.turn
    if (!current) return
    turn.firstEventRecorded = true
    const now = performance.now()
    this.opts.onTurnFirstEvent?.({
      threadId: session.summary.id,
      turnId: current.id,
      firstEventMs: Math.round(now - turn.submittedAt),
      totalSinceStartMs: Math.round(now - turn.startedAt),
      eventType,
    })
  }

  #finish(session: OpenSession, status: TurnStatus, error?: string) {
    session.activeTurn = undefined
    session.history.finish(status, error)
    session.history.live = false
    const now = Date.now()
    session.finishedAt = now
    session.historyRevision = this.#historyRevision(session.nativeId)
    this.#approvals.clear(session.summary.id)
    session.summary.updatedAt = session.touched = now
    this.#status(session.summary.id)
  }

  #confirmDispatch(session: OpenSession, turn: ActiveTurn) {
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

  #submitPrompt(
    session: OpenSession,
    turn: ActiveTurn,
    prompt: ContentBlock[],
    context?: { lesson?: string; handoff?: string },
  ) {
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
    void session.client.connection.agent
      .request('session/prompt', { sessionId: session.nativeId, prompt: content })
      .then(
        ({ stopReason }) => {
          if (session.activeTurn === turn) {
            this.#recordFirstEvent(session, turn, `prompt_${stopReason}`)
            this.#confirmDispatch(session, turn)
          }
          this.#settlePrompt(session, turn, sequence, {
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
          this.#settlePrompt(session, turn, sequence, {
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

  #settlePrompt(session: OpenSession, turn: ActiveTurn, sequence: number, outcome: PromptOutcome) {
    if (session.activeTurn !== turn || !session.history.live) return
    if (session.client.connection.signal.aborted) {
      this.#finish(session, 'failed', 'Antigravity CLI 已断开连接。')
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
        this.#journal.clear(session.summary.id)
      } catch {
        /* Recover the unconfirmed entry later. */
      }
    }
    if (modelLookupFailed && !turn.cancelled && result.status !== 'interrupted') {
      const hint = 'Antigravity CLI 无法解析当前模型。再次发送时会重新连接原会话。'
      this.#finish(session, 'failed', result.error && !result.reported ? `${result.error}\n${hint}` : hint)
      return
    }
    this.#finish(session, turn.cancelled ? 'interrupted' : result.status, result.reported ? undefined : result.error)
  }

  async #selectForTurn(session: OpenSession, opts: TurnOptions) {
    const policy = permissionFor(opts)
    let model = opts.model || session.summary.model || undefined
    if (session.client.gateway && opts.effort) {
      // Older web clients sent the base model and effort separately.
      const variant = `${model}-${opts.effort}`
      if (supplierModels(this.opts.profile?.()).includes(variant)) model = variant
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
      if (session.client.gateway) await this.#configure(session, { model })
      else await this.#configureNativeTurn(session, opts)
      await this.#configurePermission(session, policy)
      return
    }
    if (!session.client.info.agentCapabilities?.sessionCapabilities?.close)
      throw clientError('当前 Antigravity CLI 不支持切换执行进程。', 400)
    // Keep the native session ID and the transcript already displayed on the phone.
    const previous = session.summary.model
    const previousClient = session.client
    // Do not bring up another front until the old worker has acknowledged close.
    await this.#closeNative(session)
    let next: AcpClient | undefined
    let attached = false
    const isolatedSwitch = Boolean(session.modelLookupFailed)
    try {
      next = await this.#client(model, unattended, isolatedSwitch)
      if (this.#opened.get(session.summary.id) !== session) throw new Error('Antigravity CLI 已断开连接。')
      session.client = next
      session.options = []
      session.mode = undefined
      session.legacyModels = undefined
      await this.#attach(session, false)
      attached = true
      if (next.gateway) await this.#configure(session, { model })
      else await this.#configureNativeTurn(session, opts, previous)
      await this.#configurePermission(session, policy)
      session.modelLookupFailed = false
    } catch (err) {
      // A fresh worker can attach successfully while its model catalogue is
      // empty or a requested model is unavailable. Keep the loaded history
      // and let the next send retry configuration or reattach without replay.
      if (attached && next && !next.gateway && !session.stale && !next.connection.signal.aborted) throw err
      if (this.#opened.get(session.summary.id) === session) {
        session.summary.model = previous
        if (next && session.client === next) {
          try {
            await this.#discard(session)
          } catch {
            if (isolatedSwitch) await closeCli(next.connection)
          }
        } else {
          // The previous worker was closed, but launching its replacement failed.
          this.#opened.delete(session.summary.id)
        }
      }
      throw err
    } finally {
      await this.#release(previousClient)
      if (next) await this.#release(next)
    }
  }

  get supportsLessonContext(): boolean {
    for (const session of this.#opened.values()) {
      if (session.client.info.agentCapabilities?.promptCapabilities?.embeddedContext) return true
    }
    return false
  }

  historyScope(): string {
    const profile = this.opts.profile?.()
    return createHash('sha256')
      .update(JSON.stringify([homedir(), profile?.id, profile?.updatedAt]))
      .digest('hex')
  }

  hasPendingTurnWork(id: string): boolean {
    const session = this.#opened.get(id)
    return Boolean(session && (session.starting || session.history.live))
  }

  async findDispatchedTurn(id: string, dispatchId: string): Promise<{ turnId: string } | null> {
    if (!(await this.getSession(id))) return null
    const existing = this.#opened.get(id)
    const session =
      existing &&
      !existing.client.connection.signal.aborted &&
      (existing.starting || existing.history.live || existing.history.dispatchedTurn(dispatchId))
        ? existing
        : await this.#load(id, { checkHistory: true, replay: true })
    const turn = session.history.dispatchedTurn(dispatchId)
    return turn ? { turnId: turn.id } : null
  }

  async getDispatchedTranscriptTurn(id: string, dispatchId: string, nativeTurnId: string, input?: AgentInput[]) {
    if (!(await this.getSession(id))) return null
    const existing = this.#opened.get(id)
    const session =
      existing &&
      !existing.client.connection.signal.aborted &&
      (existing.starting || existing.history.live || existing.history.dispatchedTurn(dispatchId))
        ? existing
        : await this.#load(id, { checkHistory: true, replay: true })
    const turn = session.history.dispatchedTurn(dispatchId)
    if (turn?.id !== nativeTurnId) return null
    const firstUser = turn.items.find((item) => item.kind === 'message' && item.role === 'user')
    if (!firstUser || firstUser.kind !== 'message' || firstUser.images?.length || !this.#images || !input) return turn
    // AGY 1.x sends images to the model but drops them from ACP history replay.
    const store = this.#images
    const images = capImages(input)
      .map((part) => (part.type === 'image' ? store.put(part.url) : null))
      .filter((token): token is string => token !== null)
    if (!images.length) return turn
    return { ...turn, items: turn.items.map((item) => (item === firstUser ? { ...firstUser, images } : item)) }
  }

  async startTurn(id: string, input: AgentInput[], opts: TurnOptions = {}) {
    let starting: OpenSession | undefined
    let submitted = false
    try {
      if (this.#stopping) throw clientError('Antigravity 正在关闭，请稍后重试。', 409)
      const policy = permissionFor(opts)
      const startedAt = performance.now()
      const previousSession = this.#opened.get(id)
      const session = await this.#load(id, {
        checkHistory: false,
        replay: false,
        unattended: policy === 'never',
        model: opts.model,
      })
      if (session.starting || session.history.live) throw clientError('此 Antigravity 会话正在运行。', 409)
      if (this.#recovering || this.#closing.has(id) || this.#loading.has(id) || this.#opened.get(id) !== session)
        throw clientError('此 Antigravity 会话正在重新连接，请重试。', 409)
      session.starting = true
      starting = session
      const configurationStartedAt = performance.now()
      const previousClient = session.client
      await this.#selectForTurn(session, opts)
      const configuredAt = performance.now()
      const capabilities = session.client.info.agentCapabilities?.promptCapabilities
      const prompt = promptBlocks(input, Boolean(capabilities?.image))
      const lessonContext =
        capabilities?.embeddedContext && session.historyLoaded && session.history.turns.length === 0
          ? opts.lessonContext
          : undefined
      const { connection } = session.client
      if (this.#opened.get(id) !== session || connection.signal.aborted) throw new Error('Antigravity CLI 已断开连接。')
      if (this.#stopping) throw clientError('Antigravity 正在关闭，请稍后重试。', 409)
      this.#journal.mark(id)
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
      this.#status(id)
      submitted = true
      this.#submitPrompt(session, turn, prompt, { lesson: lessonContext, handoff: opts.handoffContext })
      this.opts.onTurnTiming?.({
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

  #running(id: string, turnId: string) {
    const session = this.#opened.get(id)
    if (
      !session?.activeTurn ||
      !session.history.live ||
      session.history.turn?.id !== turnId ||
      session.client.connection.signal.aborted
    )
      throw clientError('Antigravity 回合已结束。', 409)
    return { session, turn: session.activeTurn, ...session.client }
  }

  async steer(id: string, turnId: string, input: AgentInput[]) {
    const { session, info, turn } = this.#running(id, turnId)
    if (turn.cancelling || this.#stopping) throw clientError('Antigravity 回合正在停止，请稍后重试。', 409)
    if (this.#approvals.pendingStatus(id) === 'waitingInput')
      throw clientError('Antigravity 正在等待回答，请先在提问卡片中提交答复。', 409)
    const prompt = promptBlocks(input, Boolean(info.agentCapabilities?.promptCapabilities?.image))
    this.#submitPrompt(session, turn, prompt)
  }

  async interrupt(id: string, turnId: string) {
    const { session, turn, connection } = this.#running(id, turnId)
    if (turn.cancelling) return
    turn.cancelling = true
    try {
      await connection.agent.notify('session/cancel', { sessionId: session.nativeId })
    } catch (error) {
      turn.cancelling = false
      throw error
    }
    if (session.activeTurn === turn) this.#approvals.clear(id)
  }

  async answerApproval(id: string, decision: ApprovalDecision, answers?: string[][]) {
    await this.#approvals.answer(id, decision, answers)
  }
}
