/**
 * The opencode AgentProvider.
 *
 * Transport is HTTP + SSE to either the user's own opencode service or a
 * private `opencode serve`; see `server.ts` for why attach-first matters. This
 * class is the facade over the opencode provider modules — `client.ts` is
 * transport, `transcript.ts` is grouping, `mapEvents.ts` is live state,
 * `permission.ts` is the permission vocabulary, and `opencode*.ts` hold the
 * cohesive session/turn/approval/replay operations.
 *
 * It never writes opencode's session files or database: sessions, messages and
 * permissions live there, and this is a client.
 */
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { homedir } from 'node:os'
import path from 'node:path'
import type {
  AgentEvent,
  AgentInput,
  ApprovalDecision,
  CodexMcpStatus,
  ModelInfo,
  Project,
  SessionSummary,
  Transcript,
} from '@aiveos/protocol'
import { AgentProfileError } from '../agents/profiles.js'
import { ImageStore } from '../images/store.js'
import { SessionPrefsStore } from '../providers/sessionPrefs.js'
import type {
  AgentProvider,
  CreateSessionOptions,
  ListSessionsOptions,
  ProviderProbe,
  TurnOptions,
} from '../providers/types.js'
import { OpencodeEventMapper } from './mapEvents.js'
import { answerOpencodeApproval } from './opencodeApprovals.js'
import {
  ensureOpencodeService,
  releaseConnectWaiters,
  resyncOpencode,
  startOpencodeLoop,
  waitOpencodeConnected,
} from './opencodeReplay.js'
import {
  archiveOpencodeSession,
  createOpencodeSession,
  deleteOpencodeSession,
  getOpencodeMcpStatus,
  getOpencodeSession,
  getOpencodeTranscript,
  listOpencodeModels,
  listOpencodeProjects,
  listOpencodeSessions,
  renameOpencodeSession,
  resolveOpencodeDefaultModel,
  resumeOpencodeSession,
} from './opencodeSessions.js'
import {
  contextWindowFor,
  profileLimitationOf,
  supportsLessonContextOf,
  type OpencodeProviderOptions,
  type OpencodeState,
} from './opencodeShared.js'
import {
  clearOpencodeLessonEntry,
  findOpencodeDispatchedTurn,
  getOpencodeDispatchedTranscriptTurn,
  hasPendingOpencodeTurnWork,
  interruptOpencodeTurn,
  startOpencodeTurn,
  steerOpencodeTurn,
} from './opencodeTurns.js'
import { OpencodeService } from './server.js'

export type { OpencodeProviderOptions }

export class OpencodeProvider extends EventEmitter implements AgentProvider {
  readonly id = 'opencode'
  readonly displayName = 'OpenCode'

  #state: OpencodeState

  constructor(opts: OpencodeProviderOptions) {
    super()
    const log = (line: string) => this.#log(line)
    const service = new OpencodeService({
      attachUrl: opts.attachUrl,
      port: opts.port,
      bin: opts.bin,
      password: opts.password,
      serviceFile: opts.serviceFile,
      noAttach: opts.noAttach,
      agentsDir: opts.agentsDir,
      cwd: opts.workspaceRoots[0],
      onLog: log,
      connection: opts.connection,
    })
    const prefs = new SessionPrefsStore(
      opts.stateDir ? path.join(opts.stateDir, 'opencode-sessions.json') : undefined,
      log,
    )
    const images = opts.stateDir ? new ImageStore(path.join(opts.stateDir, 'images')) : undefined
    const cwd = new Map<string, string>()
    const mapper = new OpencodeEventMapper({
      emit: (event) => this.#emit(event),
      cwdOf: (sessionID) => cwd.get(sessionID),
      contextWindowOf: (model) => contextWindowFor(this.#state, model),
      images,
      onLog: log,
    })
    this.#state = {
      id: this.id,
      opts,
      service,
      mapper,
      prefs,
      images,
      log,
      client: null,
      clientPassword: null,
      started: false,
      stopped: false,
      loopStarted: false,
      eventsConnected: false,
      connectWaiters: new Set(),
      sessions: new Map(),
      cwd,
      models: [],
      modelsAt: 0,
      modelsFetch: null,
      active: new Set(),
      activeAt: 0,
      noticed: new Set(),
      lessonEntries: new Map(),
      dispatches: new Map(),
    }
    service.on('exit', () => {
      this.#state.eventsConnected = false
    })
    service.on('restarted', () => {
      this.#state.eventsConnected = false
      void ensureOpencodeService(this.#state).catch((err) => log(`reconnect failed: ${(err as Error).message}`))
    })
  }

  get ready(): boolean {
    return this.#state.eventsConnected
  }

  async start(): Promise<void> {
    if (this.#state.started) return
    this.#state.started = true
    await ensureOpencodeService(this.#state)
    startOpencodeLoop(this.#state)
    // Do not return before the event stream is open: a prompt sent by a client
    // that connected during startup would otherwise miss its first turn.
    await waitOpencodeConnected(this.#state, 5_000)
  }

  async stop(): Promise<void> {
    this.#state.stopped = true
    this.#state.abort?.abort()
    this.#state.abort = undefined
    releaseConnectWaiters(this.#state)
    await Promise.all(
      Array.from(this.#state.lessonEntries, ([id, entry]) => clearOpencodeLessonEntry(this.#state, id, entry)),
    )
    await this.#state.service.stop()
    this.#state.eventsConnected = false
  }

  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.on('event', listener)
    return () => this.off('event', listener)
  }

  async probe(): Promise<ProviderProbe> {
    try {
      const status = await this.#state.service.status()
      if (!status.available) {
        return { id: this.id, displayName: this.displayName, available: false, detail: status.detail }
      }
      // A probe is often the first thing that touches the provider after a
      // startup failure; make sure a successful service also starts the event
      // loop rather than waiting for the first list request.
      void ensureOpencodeService(this.#state).catch((err) =>
        this.#log(`event stream start failed: ${(err as Error).message}`),
      )
      return {
        id: this.id,
        displayName: this.displayName,
        available: true,
        ...(status.version ? { version: status.version } : {}),
        detail: status.detail,
      }
    } catch (err) {
      return {
        id: this.id,
        displayName: this.displayName,
        available: false,
        detail: this.#state.service.lastError ?? (err as Error).message,
      }
    }
  }

  get modelsUpdatedAt() {
    return this.#state.modelsAt || undefined
  }

  listModels(_model?: string, refresh = false): Promise<ModelInfo[]> {
    return listOpencodeModels(this.#state, refresh)
  }

  listProjects(): Promise<Project[]> {
    return listOpencodeProjects(this.#state)
  }

  listSessions(opts: ListSessionsOptions = {}): Promise<SessionSummary[]> {
    return listOpencodeSessions(this.#state, opts)
  }

  getSession(sessionId: string): Promise<SessionSummary | null> {
    return getOpencodeSession(this.#state, sessionId)
  }

  getTranscript(
    sessionId: string,
    opts: { limit?: number; targetItems?: number; cursor?: string } = {},
  ): Promise<Transcript | null> {
    return getOpencodeTranscript(this.#state, sessionId, opts)
  }

  createSession(opts: CreateSessionOptions): Promise<SessionSummary> {
    return createOpencodeSession(this.#state, opts)
  }

  resumeSession(sessionId: string): Promise<SessionSummary | null> {
    return resumeOpencodeSession(this.#state, sessionId)
  }

  renameSession(sessionId: string, name: string): Promise<void> {
    return renameOpencodeSession(this.#state, sessionId, name)
  }

  deleteSession(sessionId: string): Promise<void> {
    return deleteOpencodeSession(this.#state, sessionId)
  }

  archiveSession(sessionId: string, archived = true): Promise<void> {
    return archiveOpencodeSession(this.#state, sessionId, archived)
  }

  async pinSession(sessionId: string, pinned: boolean): Promise<void> {
    this.#state.prefs.set(sessionId, { pinned })
  }

  async restartServer(): Promise<void> {
    await this.#state.modelsFetch?.catch(() => undefined)
    await this.#state.service.restart()
    this.#state.client = null
    this.#state.clientPassword = null
    this.#state.models = []
    this.#state.modelsAt = 0
    await ensureOpencodeService(this.#state)
  }

  get profileLimitation(): string | undefined {
    return profileLimitationOf(this.#state)
  }

  get supportsLessonContext(): boolean {
    return supportsLessonContextOf(this.#state)
  }

  async assertProfileManaged(): Promise<void> {
    await this.#state.service.ensure()
    if (this.profileLimitation) throw new AgentProfileError('agent_profile_external_service', 409)
  }

  mcpStatus(name: string): Promise<CodexMcpStatus> {
    return getOpencodeMcpStatus(this.#state, name)
  }

  historyScope(): string {
    const profile = this.#state.opts.connection?.()
    return createHash('sha256')
      .update(
        JSON.stringify([
          this.#state.opts.attachUrl,
          this.#state.opts.serviceFile,
          process.env.OPENCODE_DATA,
          process.env.OPENCODE_DB,
          homedir(),
          profile?.id,
          profile?.updatedAt,
        ]),
      )
      .digest('hex')
  }

  resolveDefaultModel(cwd: string): Promise<string | { model: string; effort?: string } | null> {
    return resolveOpencodeDefaultModel(this.#state, cwd)
  }

  hasPendingTurnWork(sessionId: string): boolean {
    return hasPendingOpencodeTurnWork(this.#state, sessionId)
  }

  findDispatchedTurn(sessionId: string, dispatchId: string): Promise<{ turnId: string } | null> {
    return findOpencodeDispatchedTurn(this.#state, sessionId, dispatchId)
  }

  getDispatchedTranscriptTurn(sessionId: string, dispatchId: string, nativeTurnId: string, input?: AgentInput[]) {
    return getOpencodeDispatchedTranscriptTurn(this.#state, sessionId, dispatchId, nativeTurnId, input)
  }

  startTurn(sessionId: string, input: AgentInput[], opts: TurnOptions = {}): Promise<{ turnId: string }> {
    return startOpencodeTurn(this.#state, sessionId, input, opts)
  }

  steer(sessionId: string, turnId: string, input: AgentInput[]): Promise<void> {
    return steerOpencodeTurn(this.#state, sessionId, turnId, input)
  }

  interrupt(sessionId: string, turnId: string): Promise<void> {
    return interruptOpencodeTurn(this.#state, sessionId, turnId)
  }

  answerApproval(requestId: string, decision: ApprovalDecision, answers?: string[][]): Promise<void> {
    return answerOpencodeApproval(this.#state, requestId, decision, answers)
  }

  async resubscribeAll(): Promise<void> {
    await resyncOpencode(this.#state)
  }

  #emit(event: AgentEvent): void {
    if (event.kind === 'turn.completed') {
      const entry = this.#state.lessonEntries.get(event.threadId)
      if (entry && (!entry.turnId || entry.turnId === event.turnId)) {
        entry.completedTurnId = event.turnId
        if (entry.turnId) void clearOpencodeLessonEntry(this.#state, event.threadId, entry)
      }
    }
    this.emit('event', event)
  }

  #log(line: string): void {
    if (this.#state.opts.onLog) this.#state.opts.onLog(line)
    else this.emit('log', line)
  }
}
