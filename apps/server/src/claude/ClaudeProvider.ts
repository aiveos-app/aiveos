/**
 * AgentProvider implementation backed by the Claude Agent SDK.
 *
 * This facade coordinates the Claude provider modules (`liveState.ts`,
 * `approvalFlow.ts`, `summaryHelpers.ts`, `sessionOps.ts`, `transcriptOps.ts`,
 * `turnRunner.ts`) and implements `AgentProvider` while emitting normalized
 * AgentEvents. Nothing above this layer changes.
 */
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import path from 'node:path'
import { query } from '@anthropic-ai/claude-agent-sdk'
import type { Options } from '@anthropic-ai/claude-agent-sdk'
import type {
  AgentEvent,
  AgentInput,
  ApprovalDecision,
  ApprovalPolicy,
  ApprovalRequest,
  ModelInfo,
  Project,
  SessionSummary,
  Transcript,
  TranscriptTurn,
} from '@aiveos/protocol'
import { NativeAgentConfigStore } from '../agents/nativeConfig.js'
import type { AgentConnection } from '../agents/profileRuntime.js'
import { resolveClaudeBin } from '../agents/runtime.js'
import { ImageStore } from '../images/store.js'
import { QuotaCache, claudeQuota } from '../providers/accountQuota.js'
import { listWorkspaceProjects } from '../providers/git.js'
import type { PageRequest } from '../providers/page.js'
import { SessionPrefsStore } from '../providers/sessionPrefs.js'
import type {
  AgentProvider,
  CreateSessionOptions,
  ListSessionsOptions,
  ProviderProbe,
  SessionMcpServer,
  TurnOptions,
  TurnPermissions,
} from '../providers/types.js'
import { answerClaudeApproval, pendingApprovalsFor } from './approvalFlow.js'
import {
  buildClaudeBaseOptions,
  contextWindowField,
  createClaudeMapper,
  effectivePermissionMode,
  emptyStream,
  type ClaudeContext,
  type ClaudeProviderOptions,
  type LiveSession,
} from './liveState.js'
import { permissionModeFor, permissionOptionsFor } from './permission.js'
import {
  claudeConfigDir,
  claudeFullAccessAvailable,
  configDir,
  DEFAULT_EFFORT,
  isAuthenticated,
  label,
  sdkVersion,
  withTimeout,
} from './runtime.js'
import {
  createClaudeSession,
  deleteClaudeSession,
  forkClaudeSession,
  forkClaudeSessionFromTurn,
  getClaudeSession,
  listClaudeSessions,
  renameClaudeSession,
  resumeClaudeSession,
  stopAllClaudeSessions,
} from './sessionOps.js'
import { findClaudeDispatchedTurn, getClaudeDispatchedTranscriptTurn, getClaudeTranscript } from './transcriptOps.js'
import { interruptClaudeTurn, startClaudeTurn, steerClaudeTurn } from './turnRunner.js'

export type { ClaudeProviderOptions } from './liveState.js'

// ------------------------------------------------------------- the provider

export class ClaudeProvider extends EventEmitter implements AgentProvider {
  readonly id = 'claude'
  readonly displayName = 'Claude Code'
  readonly supportsLessonContext = true

  #roots: string[]
  #onLog?: (line: string) => void
  #onNotice: (line: string) => void
  #sessions = new Map<string, LiveSession>()
  #acceptedDispatches = new Set<string>()
  #sessionFiles = new Map<string, string>()
  #prefs: SessionPrefsStore
  #images?: ImageStore
  #agentsDir?: string
  #resolveSessionMcp?: (sessionId: string) => SessionMcpServer | undefined
  #quota = new QuotaCache()
  #nativeQuota?: NativeAgentConfigStore
  #connection?: AgentConnection
  /** Learned from the first `system:init`; until then probe reports the SDK's. */
  #cliVersion: string | null = null
  #resolvedModels = new Map<string, string>()
  #catalogueContextWindows = new Map<string, number>()
  #initCache?: { key: string; value: unknown; expiresAt: number }
  #initPending?: { key: string; promise: Promise<unknown | null> }
  #started = false
  #ctx: ClaudeContext

  constructor(opts: ClaudeProviderOptions) {
    super()
    if (opts.stateDir) this.#nativeQuota = new NativeAgentConfigStore(opts.stateDir)
    this.#connection = opts.connection
    this.#roots = opts.workspaceRoots
    this.#onLog = opts.onLog
    // Falls back to the log line so a caller that only wired `onLog` still
    // receives it — the notice must not be droppable by omission.
    this.#onNotice = opts.onNotice ?? ((line) => this.#log(line))
    this.#prefs = new SessionPrefsStore(
      opts.stateDir ? path.join(opts.stateDir, 'claude-sessions.json') : undefined,
      opts.onLog,
    )
    this.#images = opts.stateDir ? new ImageStore(path.join(opts.stateDir, 'images'), opts.onLog) : undefined
    this.#agentsDir = opts.agentsDir
    this.#resolveSessionMcp = opts.resolveSessionMcp
    this.#ctx = {
      id: this.id,
      roots: this.#roots,
      sessions: this.#sessions,
      acceptedDispatches: this.#acceptedDispatches,
      sessionFiles: this.#sessionFiles,
      prefs: this.#prefs,
      images: this.#images,
      connection: this.#connection,
      resolveSessionMcp: this.#resolveSessionMcp,
      resolvedModels: this.#resolvedModels,
      permissionModes: () => this.permissionModes,
      setCliVersion: (version) => {
        this.#cliVersion = version
      },
      emitEvent: (event) => this.#emit(event),
      log: (line) => this.#log(line),
      notice: (line) => this.#onNotice(line),
      profileContextWindow: (model) => this.#profileContextWindow(model),
      baseOptions: (cwd, lessonContext) => buildClaudeBaseOptions(this.#ctx, this.#agentsDir, cwd, lessonContext),
      makeMapper: (sessionId) => createClaudeMapper(this.#ctx, sessionId),
    }
  }

  async accountQuota(refresh: boolean) {
    const profile = this.#connection?.()
    const source = this.#nativeQuota?.claudeQuotaSource()
    const env = source?.env ?? process.env
    const base = profile?.baseUrl || env.ANTHROPIC_BASE_URL
    const key = profile?.apiKey || (!profile?.baseUrl && (env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY))
    if (base) return key ? this.#quota.gateway(base, key, env, refresh, undefined, profile?.name) : null
    if (key || env.CLAUDE_CODE_USE_VERTEX === '1' || env.CLAUDE_CODE_USE_BEDROCK === '1') return null
    return this.#quota.read(['claude', source?.revision, profile?.id], refresh, async () => {
      const q = query({ prompt: emptyStream(), options: this.#ctx.baseOptions(process.cwd()) })
      try {
        const response = await withTimeout(
          q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }),
          20000,
        )
        return claudeQuota(response?.rate_limits)
      } finally {
        q.close()
      }
    })
  }

  // ------------------------------------------------------------- lifecycle

  async start(): Promise<void> {
    this.#started = true
  }

  async stop(): Promise<void> {
    this.#started = false
    this.#initCache = undefined
    this.#initPending = undefined
    stopAllClaudeSessions(this.#ctx)
  }

  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.on('event', listener)
    return () => this.off('event', listener)
  }

  #emit(event: AgentEvent): void {
    this.emit('event', event)
  }

  #log(line: string): void {
    this.#onLog?.(line)
    this.emit('log', line)
  }

  // --------------------------------------------------------------- probing

  async probe(): Promise<ProviderProbe> {
    try {
      const init = await this.#readInit()
      if (!init) {
        return {
          id: this.id,
          displayName: this.displayName,
          available: false,
          authenticated: false,
          detail: 'the Claude CLI did not respond to initialization',
        }
      }
      const account = (init as any).account
      const authenticated = isAuthenticated(account)
      return {
        id: this.id,
        displayName: this.displayName,
        available: true,
        version: this.#cliVersion ?? `sdk ${sdkVersion()}`,
        authenticated,
        permissionModes: this.permissionModes,
        detail: authenticated
          ? account?.apiProvider
            ? `api: ${account.apiProvider}`
            : undefined
          : `no credentials (tokenSource: none) in ${configDir()} — the CLI is using its built-in model catalogue`,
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

  get permissionModes(): ApprovalPolicy[] {
    const modes: ApprovalPolicy[] = ['on-request', 'untrusted', 'auto']
    if (claudeFullAccessAvailable()) modes.push('never')
    return modes
  }

  normalizeTurnPermissions({ sandbox, approvalPolicy }: TurnPermissions): TurnPermissions | undefined {
    const requested = permissionModeFor(sandbox, approvalPolicy)
    const effective = effectivePermissionMode(requested)
    if (requested !== effective) return permissionOptionsFor(effective)
  }

  async listModels(_model?: string, refresh = false): Promise<ModelInfo[]> {
    const init = await this.#readInit(refresh)
    const models = (init as any)?.models ?? []
    if (!models.length) return []
    this.#resolvedModels.clear()
    this.#catalogueContextWindows.clear()
    const result: ModelInfo[] = models.map((m: any) => {
      this.#resolvedModels.set(String(m.value), String(m.resolvedModel ?? m.value))
      const contextWindow = contextWindowField(m).contextWindow
      if (contextWindow) this.#catalogueContextWindows.set(String(m.value), contextWindow)
      return {
        id: m.value,
        displayName: label(m),
        efforts: m.supportsEffort ? m.supportedEffortLevels : undefined,
        defaultEffort: m.supportsEffort ? DEFAULT_EFFORT : undefined,
        ...contextWindowField(m),
      }
    })
    const profile = this.#connection?.()
    const visible = profile?.models.length ? result.filter((model) => profile.models.includes(model.id)) : result
    const configured = profile?.model
    if (configured) {
      const entry = visible.find((model) => model.id === configured) ?? {
        id: configured,
        displayName: configured,
        ...contextWindowField({ contextWindow: this.#profileContextWindow(configured) }),
      }
      return [entry, ...visible.filter((model) => model.id !== configured)]
    }
    return visible
  }

  /** Spawn a throwaway query purely to ask it about itself, then close it. */
  async #readInit(refresh = false): Promise<unknown | null> {
    const profile = this.#connection?.()
    const key = JSON.stringify([resolveClaudeBin(this.#agentsDir), claudeConfigDir(), profile?.id, profile?.updatedAt])
    if (!refresh && this.#initCache && this.#initCache.key === key && Date.now() < this.#initCache.expiresAt) {
      return this.#initCache.value
    }
    if (!refresh && this.#initPending && this.#initPending.key === key) {
      return this.#initPending.promise
    }
    const pending = (async () => {
      const q = query({ prompt: emptyStream(), options: this.#ctx.baseOptions(process.cwd()) })
      try {
        const init = await withTimeout(q.initializationResult(), 60_000)
        if (init) this.#initCache = { key, value: init, expiresAt: Date.now() + 30_000 }
        return init
      } finally {
        try {
          q.close()
        } catch {
          // Nothing to close.
        }
      }
    })().finally(() => {
      if (this.#initPending?.promise === pending) this.#initPending = undefined
    })
    this.#initPending = { key, promise: pending }
    return pending
  }

  async listProjects(): Promise<Project[]> {
    return listWorkspaceProjects(this.#roots)
  }

  // -------------------------------------------------------------- sessions

  listSessions(opts: ListSessionsOptions = {}): Promise<SessionSummary[]> {
    return listClaudeSessions(this.#ctx, opts)
  }

  getSession(sessionId: string): Promise<SessionSummary | null> {
    return getClaudeSession(this.#ctx, sessionId)
  }

  createSession(opts: CreateSessionOptions): Promise<SessionSummary> {
    return createClaudeSession(this.#ctx, opts)
  }

  resumeSession(sessionId: string): Promise<SessionSummary | null> {
    return resumeClaudeSession(this.#ctx, sessionId)
  }

  forkSessionFromTurn(sessionId: string, turnId: string, title: string): Promise<SessionSummary> {
    return forkClaudeSessionFromTurn(this.#ctx, sessionId, turnId, title)
  }

  forkSession(sessionId: string, branch?: { upToMessageId: string; title: string }): Promise<SessionSummary> {
    return forkClaudeSession(this.#ctx, sessionId, branch)
  }

  async archiveSession(sessionId: string, archived = true): Promise<void> {
    this.#prefs.set(sessionId, { archived })
  }

  async pinSession(sessionId: string, pinned: boolean): Promise<void> {
    this.#prefs.set(sessionId, { pinned })
  }

  renameSession(sessionId: string, name: string): Promise<void> {
    return renameClaudeSession(this.#ctx, sessionId, name)
  }

  deleteSession(sessionId: string): Promise<void> {
    return deleteClaudeSession(this.#ctx, sessionId)
  }

  // ------------------------------------------------------------ transcript

  getTranscript(sessionId: string, opts: PageRequest = {}): Promise<Transcript | null> {
    return getClaudeTranscript(this.#ctx, sessionId, opts)
  }

  // ----------------------------------------------------------------- turns

  historyScope(): string {
    const profile = this.#connection?.()
    return createHash('sha256')
      .update(JSON.stringify([claudeConfigDir(), profile?.id, profile?.updatedAt]))
      .digest('hex')
  }

  async resolveDefaultModel(): Promise<string> {
    return this.#connection?.()?.model || 'default'
  }

  hasPendingTurnWork(sessionId: string): boolean {
    const session = this.#sessions.get(sessionId)
    return Boolean(
      session && (session.run || session.pending.length || session.draining.size || session.approvals.size),
    )
  }

  findDispatchedTurn(sessionId: string, dispatchId: string): Promise<{ turnId: string } | null> {
    return findClaudeDispatchedTurn(this.#ctx, sessionId, dispatchId)
  }

  getDispatchedTranscriptTurn(
    sessionId: string,
    dispatchId: string,
    nativeTurnId: string,
  ): Promise<TranscriptTurn | null> {
    return getClaudeDispatchedTranscriptTurn(this.#ctx, sessionId, dispatchId, nativeTurnId)
  }

  startTurn(
    sessionId: string,
    rawInput: AgentInput[],
    opts?: TurnOptions,
  ): Promise<{ turnId: string; nativeAccepted?: boolean }> {
    return startClaudeTurn(this.#ctx, sessionId, rawInput, opts)
  }

  steer(sessionId: string, turnId: string, rawInput: AgentInput[]): Promise<void> {
    return steerClaudeTurn(this.#ctx, sessionId, turnId, rawInput)
  }

  interrupt(sessionId: string, turnId: string): Promise<void> {
    return interruptClaudeTurn(this.#ctx, sessionId, turnId)
  }

  // ------------------------------------------------------------- approvals

  answerApproval(requestId: string, decision: ApprovalDecision, answers?: string[][]): Promise<void> {
    return answerClaudeApproval(this.#ctx, requestId, decision, answers)
  }

  pendingApprovalsFor(sessionId: string): ApprovalRequest[] {
    return pendingApprovalsFor(this.#ctx, sessionId)
  }

  // --------------------------------------------------------------- helpers

  #profileContextWindow(model?: string | null): number | undefined {
    if (!model) return undefined
    const value = this.#connection?.()?.modelContextWindows?.[model]
    if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value
    return this.#catalogueContextWindows.get(model)
  }
}
