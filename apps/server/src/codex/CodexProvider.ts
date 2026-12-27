/**
 * AgentProvider implementation backed by `codex app-server`.
 *
 * This facade coordinates the Codex provider modules (`codexHelpers.ts`,
 * `codexModels.ts`, `codexApprovals.ts`, `codexSessions.ts`, `codexTurns.ts`)
 * and emits normalized AgentEvents. Nothing above this layer changes.
 */
import { EventEmitter } from 'node:events'
import path from 'node:path'
import type {
  AgentEvent,
  AgentInput,
  ApprovalDecision,
  BackgroundTerminalInfo,
  ModelInfo,
  Project,
  SessionStatus,
  SessionSummary,
  Transcript,
} from '@aiveos/protocol'
import { CodexGlobalError, type GlobalSkillLocation } from '../agents/codexGlobal.js'
import { NativeAgentConfigStore } from '../agents/nativeConfig.js'
import type { AgentConnection } from '../agents/profileRuntime.js'
import { ImageStore } from '../images/store.js'
import { QuotaCache } from '../providers/accountQuota.js'
import { listWorkspaceProjects } from '../providers/git.js'
import { SessionPrefsStore } from '../providers/sessionPrefs.js'
import { TurnRetryStore } from '../providers/turnRetries.js'
import type { CreateSessionOptions, ListSessionsOptions, SessionMcpServer, TurnOptions } from '../providers/types.js'
import { AppServerClient } from './AppServerClient.js'
import { answerCodexApproval, clearPendingCodexApprovals, handleCodexServerRequest } from './codexApprovals.js'
import {
  CODEX_MODEL_CACHE_TTL_MS,
  codexThreadRpc,
  computeCodexHistoryScope,
  createImageOptions,
  filedAs,
  lastPermissionPair,
  rememberCodexDispatch,
  rememberedPermission,
  type CodexContext,
  type CodexProviderOptions,
  type PendingApproval,
} from './codexHelpers.js'
import { fetchCodexModels, resolveCodexDefaultModel, type ModelCacheState } from './codexModels.js'
import {
  createCodexSession,
  deleteCodexSession,
  forkCodexSession,
  getCodexSession,
  listCodexSessions,
  resubscribeAllCodexSessions,
  resumeCodexSession,
} from './codexSessions.js'
import {
  findCodexDispatchedTurn,
  getCodexTranscript,
  handleCodexNotification,
  interruptCodexTurn,
  startCodexTurn,
  steerCodexTurn,
} from './codexTurns.js'
import { CodexQuota } from './quota.js'
import { AppServerSupervisor } from './supervisor.js'

export type { CodexProviderOptions } from './codexHelpers.js'

export class CodexProvider extends EventEmitter {
  readonly id = 'codex' as const
  readonly displayName = 'Codex'

  #quota = new CodexQuota(() => this.#client.request('account/rateLimits/read', {}))
  #gatewayQuota = new QuotaCache()
  #proxyEnv?: CodexProviderOptions['proxyEnv']
  #client: AppServerClient
  #supervisor: AppServerSupervisor
  #roots: string[]
  #pendingApprovals = new Map<string, PendingApproval>()
  /** threadId -> live status, maintained from status-changed notifications. */
  #status = new Map<string, SessionStatus>()
  #acceptedDispatches = new Map<string, string>()
  /** Threads loaded in the current app-server process. */
  #attached = new Set<string>()
  #retryNotices = new Map<string, Extract<AgentEvent, { kind: 'error' }>>()
  #retryHistory: TurnRetryStore
  #prefs: SessionPrefsStore
  #images?: ImageStore
  #onNotice: (line: string) => void
  #noticed = new Set<string>()
  #userAgent?: string
  #started = false
  #restartQueue = Promise.resolve()
  #releaseOnReconnect = false
  #connection?: AgentConnection
  #nativeConfig?: NativeAgentConfigStore
  #modelCache: ModelCacheState = { lastModels: [], lastModelsAt: 0, gatewayContributedModels: false }
  #modelsPending?: Promise<ModelInfo[]>
  #resolveSessionMcp?: (sessionId: string) => SessionMcpServer | undefined
  #ctx: CodexContext

  constructor(opts: CodexProviderOptions) {
    super()
    this.#proxyEnv = opts.proxyEnv
    this.#connection = opts.attachUrl ? undefined : opts.connection
    if (!opts.attachUrl && opts.stateDir) this.#nativeConfig = new NativeAgentConfigStore(opts.stateDir)
    this.#roots = opts.workspaceRoots
    this.#retryHistory = new TurnRetryStore(
      opts.stateDir ? path.join(opts.stateDir, 'codex-retries.json') : undefined,
      opts.onLog,
    )
    this.#onNotice = opts.onNotice ?? ((line) => this.emit('log', line))
    this.#resolveSessionMcp = opts.resolveSessionMcp
    this.#prefs = new SessionPrefsStore(
      opts.stateDir ? path.join(opts.stateDir, 'codex-sessions.json') : undefined,
      opts.onLog,
    )
    this.#images = opts.stateDir ? new ImageStore(path.join(opts.stateDir, 'images'), opts.onLog) : undefined
    this.#supervisor = new AppServerSupervisor({
      attachUrl: opts.attachUrl,
      port: opts.port,
      bin: opts.bin,
      agentsDir: opts.agentsDir,
      stateDir: opts.stateDir,
      onLog: opts.onLog,
      connection: opts.connection,
      proxyEnv: opts.proxyEnv,
    })
    this.#client = new AppServerClient({
      url: this.#supervisor.url,
      beforeReady: (request) => this.#supervisor.configureClient(request),
    })
    this.#ctx = {
      id: this.id,
      client: this.#client,
      supervisor: this.#supervisor,
      quota: this.#quota,
      pendingApprovals: this.#pendingApprovals,
      status: this.#status,
      acceptedDispatches: this.#acceptedDispatches,
      attached: this.#attached,
      retryNotices: this.#retryNotices,
      retryHistory: this.#retryHistory,
      prefs: this.#prefs,
      images: this.#images,
      noticed: this.#noticed,
      connection: this.#connection,
      nativeConfig: this.#nativeConfig,
      resolveSessionMcp: this.#resolveSessionMcp,
      ready: () => this.ready,
      supportsLessonContext: () => this.supportsLessonContext,
      emitEvent: (event) => this.emit('event', event),
      notice: (line) => this.#onNotice(line),
      remembered: (threadId) => rememberedPermission(this.#prefs, threadId),
      currentModelProvider: () => (this.#connection ? this.#supervisor.modelProvider : undefined),
      lastPair: (threadId) => lastPermissionPair(this.#prefs, threadId),
      filedAs: (threadId) => filedAs(this.#prefs, threadId),
      imageOptions: () => createImageOptions(this.#images),
      threadRpc: (threadId, method, params) => codexThreadRpc(this.#client, threadId, method, params),
      rememberDispatch: (threadId, dispatchId, turnId) =>
        rememberCodexDispatch(this.#acceptedDispatches, threadId, dispatchId, turnId),
      clearApproval: (requestId) => this.clearApproval(requestId),
      start: () => this.start(),
    }
    this.#wire()
  }

  async accountQuota(refresh: boolean) {
    const active = this.#connection?.()
    const env = { ...process.env, ...this.#proxyEnv?.() }
    if (active?.baseUrl)
      return this.#gatewayQuota.gateway(active.baseUrl, active.apiKey, env, refresh, undefined, active.name)
    const gateway = !active && this.#nativeConfig?.codexModelSource(true).gateway
    if (gateway) return this.#gatewayQuota.gateway(gateway.url.href, '', env, refresh, gateway.headers)
    const provider = this.#supervisor.modelProvider
    if (active?.apiKey || (provider && provider !== 'openai')) return null
    return this.#quota.read(refresh)
  }

  // ------------------------------------------------------------- lifecycle

  #wire() {
    this.#client.on('notification', (method, params) => handleCodexNotification(this.#ctx, method, params))
    this.#client.setServerRequestHandler((ctx) => handleCodexServerRequest(this.#ctx, ctx))

    this.#client.on('ready', (info) => {
      this.#quota.clear()
      this.#userAgent = info.userAgent
      this.emit('ready', info)
    })

    this.#client.on('reconnected', () => {
      // Subscriptions live in app-server memory and are gone after a restart.
      this.#attached.clear()
      if (this.#releaseOnReconnect) {
        this.#releaseOnReconnect = false
        return
      }
      this.emit('reconnected')
    })

    this.#client.on('disconnected', (err) => {
      clearPendingCodexApprovals(this.#ctx)
      this.emit('disconnected', err)
    })
    this.#client.on('error', (err) => this.emit('error', err))
    this.#supervisor.on('log', (line: string) => this.emit('log', line))
  }

  async start(): Promise<void> {
    if (this.#started) return
    await this.#supervisor.start()
    await this.#client.start()
    this.#started = true
  }

  async stop(): Promise<void> {
    this.#attached.clear()
    await this.#client.close()
    await this.#supervisor.stop()
    this.#started = false
  }

  /** Respawn with the current runtime/profile and wait for an authenticated connection. */
  restartAppServer(releaseSessions = false): Promise<void> {
    const restart = this.#restartQueue.then(async () => {
      this.#quota.clear()
      this.#modelCache.lastModels = []
      this.#modelCache.lastModelsAt = 0
      this.#modelCache.gatewayContributedModels = false
      clearPendingCodexApprovals(this.#ctx)
      if (releaseSessions) {
        this.#releaseOnReconnect = this.#started
        this.#attached.clear()
        this.#status.clear()
        this.#retryNotices.clear()
        this.#noticed.clear()
      }
      await this.#client.close()
      this.#started = false
      await this.#supervisor.restart()
      await this.#client.start()
      this.#started = true
    })
    this.#restartQueue = restart.catch(() => undefined)
    return restart
  }

  /** Subscribe to normalized events. Returns an unsubscribe function. */
  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.on('event', listener)
    return () => this.off('event', listener)
  }

  get ready(): boolean {
    return this.#client.isReady
  }

  get supportsLessonContext(): boolean {
    // The pinned app-server version is the first version verified by AiveOS
    // to render additionalContext marked untrusted as native tool output.
    const version = /^aiveos\/(\d+)\.(\d+)\.\d+(?:\s|$)/.exec(this.#userAgent ?? '')
    return this.ready && !!version && (Number(version[1]) > 0 || Number(version[2]) >= 174)
  }

  historyScope(): string {
    return computeCodexHistoryScope(this.#supervisor, this.#connection)
  }

  hasPendingTurnWork(threadId: string): boolean {
    const status = this.#status.get(threadId)
    return status === 'working' || status === 'waitingApproval' || status === 'waitingInput'
  }

  findDispatchedTurn(threadId: string, dispatchId: string): Promise<{ turnId: string } | null> {
    return findCodexDispatchedTurn(this.#ctx, threadId, dispatchId)
  }

  // --------------------------------------------------------------- probing

  get modelsUpdatedAt(): number | undefined {
    return this.#modelCache.lastModelsAt || undefined
  }

  async probe() {
    try {
      if (!this.ready) await this.start()
      const fresh =
        this.#modelCache.lastModels.length > 0 && Date.now() - this.#modelCache.lastModelsAt < CODEX_MODEL_CACHE_TTL_MS
      const models = fresh ? this.#modelCache.lastModels : await this.listModels()
      return {
        id: this.id,
        displayName: this.displayName,
        available: true,
        version: this.#userAgent ?? undefined,
        authenticated: true,
        detail: models.length ? undefined : 'no models reported',
      }
    } catch (err) {
      return {
        id: this.id,
        displayName: this.displayName,
        available: false,
        authenticated: false,
        detail: (err as Error).message,
      }
    }
  }

  resolveDefaultModel(cwd: string): Promise<string> {
    return resolveCodexDefaultModel(this.#ctx, cwd)
  }

  async listModels(_model?: string, refresh = false): Promise<ModelInfo[]> {
    if (!refresh && this.#modelsPending) return this.#modelsPending
    const pending = fetchCodexModels(this.#ctx, this.#modelCache, refresh).finally(() => {
      if (this.#modelsPending === pending) this.#modelsPending = undefined
    })
    if (!refresh) this.#modelsPending = pending
    return pending
  }

  async listGlobalSkills(): Promise<GlobalSkillLocation[]> {
    if (!this.ready) throw new Error('Codex is offline')
    const result = (await this.#client.request('skills/list', { cwds: this.#roots, forceReload: true })) as {
      data?: Array<{ skills?: GlobalSkillLocation[] }>
    }
    return (result.data ?? []).flatMap((entry) => entry.skills ?? [])
  }

  requestGlobalSettings = <T>(method: string, params?: unknown): Promise<T> => {
    if (!this.ready) return Promise.reject(new CodexGlobalError('codex_global_offline', 503))
    return this.#client.request<T>(method, params)
  }

  async listProjects(): Promise<Project[]> {
    return listWorkspaceProjects(this.#roots)
  }

  // -------------------------------------------------------------- sessions

  listSessions(opts: ListSessionsOptions = {}): Promise<SessionSummary[]> {
    return listCodexSessions(this.#ctx, opts)
  }

  getSession(threadId: string): Promise<SessionSummary | null> {
    return getCodexSession(this.#ctx, threadId)
  }

  createSession(opts: CreateSessionOptions): Promise<SessionSummary> {
    return createCodexSession(this.#ctx, opts)
  }

  resumeSession(
    threadId: string,
    opts: { model?: string; requireLoaded?: boolean } = {},
  ): Promise<SessionSummary | null> {
    return resumeCodexSession(this.#ctx, threadId, opts)
  }

  forkSessionFromTurn(threadId: string, turnId: string, title: string): Promise<SessionSummary> {
    return this.forkSession(threadId, { turnId, title })
  }

  forkSession(threadId: string, branch?: { turnId: string; title: string }): Promise<SessionSummary> {
    return forkCodexSession(this.#ctx, threadId, branch)
  }

  resubscribeAll(): Promise<void> {
    return resubscribeAllCodexSessions(this.#ctx)
  }

  getTranscript(
    threadId: string,
    opts: { limit?: number; cursor?: string; targetItems?: number } = {},
  ): Promise<Transcript | null> {
    return getCodexTranscript(this.#ctx, threadId, opts)
  }

  async renameSession(threadId: string, name: string): Promise<void> {
    await this.#ctx.threadRpc(threadId, 'thread/name/set', { name })
  }

  deleteSession(threadId: string): Promise<void> {
    return deleteCodexSession(this.#ctx, threadId)
  }

  async archiveSession(threadId: string, archived = true): Promise<void> {
    await this.#ctx.threadRpc(threadId, archived ? 'thread/archive' : 'thread/unarchive')
  }

  async pinSession(threadId: string, pinned: boolean): Promise<void> {
    this.#prefs.set(threadId, { pinned })
  }

  // ----------------------------------------------------------------- turns

  startTurn(
    threadId: string,
    rawInput: AgentInput[],
    opts?: TurnOptions,
  ): Promise<{ turnId: string; nativeAccepted?: boolean }> {
    return startCodexTurn(this.#ctx, threadId, rawInput, opts)
  }

  steer(threadId: string, turnId: string, rawInput: AgentInput[]): Promise<void> {
    return steerCodexTurn(this.#ctx, threadId, turnId, rawInput)
  }

  interrupt(threadId: string, turnId: string): Promise<void> {
    return interruptCodexTurn(this.#ctx, threadId, turnId)
  }

  // ------------------------------------------------------------- approvals

  answerApproval(requestId: string, decision: ApprovalDecision, answers?: string[][]): Promise<void> {
    return answerCodexApproval(this.#ctx, requestId, decision, answers)
  }

  clearApproval(requestId: string): void {
    this.#pendingApprovals.delete(requestId)
  }

  get pendingApprovalCount(): number {
    return this.#pendingApprovals.size
  }

  async listBackgroundTerminals(threadId: string): Promise<BackgroundTerminalInfo[]> {
    if (!this.ready) return []
    try {
      const response = (await this.#ctx.threadRpc(threadId, 'thread/backgroundTerminals/list', {})) as {
        data?: Array<{
          itemId?: string
          processId?: string
          command?: string
          cwd?: string | null
          osPid?: number | null
          cpuPercent?: number | null
          rssKb?: number | bigint | null
        }>
      }
      return (response?.data ?? [])
        .filter((entry) => typeof entry?.processId === 'string' && entry.processId.length > 0)
        .map((entry) => ({
          itemId: String(entry.itemId ?? entry.processId),
          processId: String(entry.processId),
          command: String(entry.command ?? ''),
          cwd: typeof entry.cwd === 'string' ? entry.cwd : null,
          osPid: typeof entry.osPid === 'number' ? entry.osPid : null,
          cpuPercent: typeof entry.cpuPercent === 'number' ? entry.cpuPercent : null,
          rssKb:
            typeof entry.rssKb === 'number'
              ? entry.rssKb
              : typeof entry.rssKb === 'bigint'
                ? Number(entry.rssKb)
                : null,
        }))
    } catch {
      return []
    }
  }

  async terminateBackgroundTerminal(threadId: string, processId: string): Promise<{ terminated: boolean }> {
    if (!this.ready) return { terminated: false }
    const response = (await this.#ctx.threadRpc(threadId, 'thread/backgroundTerminals/terminate', {
      processId,
    })) as { terminated?: boolean }
    return { terminated: Boolean(response?.terminated) }
  }
}
