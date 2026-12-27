/**
 * The opencode AgentProvider.
 *
 * Transport is HTTP + SSE to either the user's own opencode service or a
 * private `opencode serve`; see `server.ts` for why attach-first matters. This
 * class is the only place that knows both the wire and the app's provider
 * contract — `client.ts` is transport, `transcript.ts` is grouping,
 * `mapEvents.ts` is live state, `permission.ts` is the permission vocabulary.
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
import { capImages, ImageStore } from '../images/store.js'
import { AgentProfileError } from '../agents/profiles.js'
import { CodexGlobalError } from '../agents/codexGlobal.js'
import {
  OPENCODE_PROFILE_PROVIDER,
  opencodeProfileModelId,
  opencodeProfileModelRef,
  type AgentConnection,
} from '../agents/profileRuntime.js'
import { MODEL_TTL_MS } from '../providers/modelCache.js'
import { SessionPrefsStore } from '../providers/sessionPrefs.js'
import {
  ProviderDispatchRejectedError,
  SessionNotFoundError,
  UnknownApprovalError,
  type AgentProvider,
  type CreateSessionOptions,
  type ListSessionsOptions,
  type ProviderProbe,
  type TurnOptions,
} from '../providers/types.js'
import { OpencodeClient, OpencodeHttpError } from './client.js'
import { OpencodeEventMapper } from './mapEvents.js'
import { cardFromPair, pairFor, rulesetFor } from './permission.js'
import { OpencodeService } from './server.js'
import { fetchTranscript, findDispatchMessage, findTranscriptTurn, promptBody } from './transcript.js'
import {
  asEventFrame,
  asModelRef,
  asRecord,
  asString,
  type OpencodeEventFrame,
  type OpencodeForm,
  type OpencodeInboxUser,
  type OpencodeMessageList,
  type OpencodeModelInfo,
  type OpencodeProjectInfo,
  type OpencodeSessionInfo,
  type OpencodeSessionList,
} from './types.js'

interface LessonEntry {
  path: string
  turnId?: string
  completedTurnId?: string
  cleanupPending?: boolean
  removal?: Promise<void>
}

type PendingDispatch = {
  id: string
  accepted?: TurnOptions['onDispatchAccepted']
  turnId?: string
  submitted?: boolean
}

const LESSON_ENTRY_TIMEOUT_MS = 500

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

interface ModelEntry {
  info: OpencodeModelInfo
  composite: string
}

const MODEL_STARTUP_RETRY_DELAYS = [250, 500, 750]
const ACTIVE_TTL_MS = 2_000
const RECONNECT_DELAYS = [500, 1_000, 2_000, 5_000, 10_000, 15_000]

function composite(model: { providerID: string; id: string }): string {
  return `${model.providerID}/${model.id}`
}

function splitComposite(value: string): { providerID: string; id: string } | null {
  const index = value.indexOf('/')
  if (index <= 0 || index === value.length - 1) return null
  return { providerID: value.slice(0, index), id: value.slice(index + 1) }
}

function promptFiles(input: AgentInput[]) {
  return capImages(input)
    .filter(
      (part): part is { type: 'image'; url: string } =>
        part.type === 'image' && /^data:image\/[a-z0-9.+-]+;base64,/i.test(part.url),
    )
    .map(({ url }, index) => ({ uri: url, source: { type: 'inline' as const }, name: `image-${index + 1}` }))
}

function joinText(input: AgentInput[]): string {
  return input
    .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export class OpencodeProvider extends EventEmitter implements AgentProvider {
  readonly id = 'opencode'
  readonly displayName = 'OpenCode'

  #opts: OpencodeProviderOptions
  #service: OpencodeService
  #client: OpencodeClient | null = null
  #clientPassword: string | null = null
  #mapper: OpencodeEventMapper
  #prefs: SessionPrefsStore
  #images?: ImageStore
  #started = false
  #stopped = false
  #loopStarted = false
  #abort?: AbortController
  #eventsConnected = false
  #connectWaiters = new Set<() => void>()

  #sessions = new Map<string, OpencodeSessionInfo>()
  #cwd = new Map<string, string>()
  #models: ModelEntry[] = []
  #modelsAt = 0
  #modelsFetch: Promise<void> | null = null
  #active = new Set<string>()
  #activeAt = 0
  #noticed = new Set<string>()
  #lessonEntries = new Map<string, LessonEntry>()
  #dispatches = new Map<string, PendingDispatch>()

  constructor(opts: OpencodeProviderOptions) {
    super()
    this.#opts = opts
    this.#service = new OpencodeService({
      attachUrl: opts.attachUrl,
      port: opts.port,
      bin: opts.bin,
      password: opts.password,
      serviceFile: opts.serviceFile,
      noAttach: opts.noAttach,
      agentsDir: opts.agentsDir,
      cwd: opts.workspaceRoots[0],
      onLog: (line) => this.#log(line),
      connection: opts.connection,
    })
    this.#prefs = new SessionPrefsStore(
      opts.stateDir ? path.join(opts.stateDir, 'opencode-sessions.json') : undefined,
      (line) => this.#log(line),
    )
    if (opts.stateDir) this.#images = new ImageStore(path.join(opts.stateDir, 'images'))
    this.#mapper = new OpencodeEventMapper({
      emit: (event) => this.#emit(event),
      cwdOf: (sessionID) => this.#cwd.get(sessionID),
      contextWindowOf: (model) => this.#contextWindow(model),
      images: this.#images,
      onLog: (line) => this.#log(line),
    })
    this.#service.on('exit', () => {
      this.#eventsConnected = false
    })
    this.#service.on('restarted', () => {
      this.#eventsConnected = false
      void this.#ensureService().catch((err) => this.#log(`reconnect failed: ${(err as Error).message}`))
    })
  }

  get ready(): boolean {
    return this.#eventsConnected
  }

  async start(): Promise<void> {
    if (this.#started) return
    this.#started = true
    await this.#ensureService()
    this.#startLoop()
    // Do not return before the event stream is open: a prompt sent by a client
    // that connected during startup would otherwise miss its first turn.
    await this.#waitConnected(5_000)
  }

  async stop(): Promise<void> {
    this.#stopped = true
    this.#abort?.abort()
    this.#abort = undefined
    this.#releaseConnectWaiters()
    await Promise.all(Array.from(this.#lessonEntries, ([id, entry]) => this.#clearLessonEntry(id, entry)))
    await this.#service.stop()
    this.#eventsConnected = false
  }

  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.on('event', listener)
    return () => this.off('event', listener)
  }

  async probe(): Promise<ProviderProbe> {
    try {
      const status = await this.#service.status()
      if (!status.available) {
        return { id: this.id, displayName: this.displayName, available: false, detail: status.detail }
      }
      // A probe is often the first thing that touches the provider after a
      // startup failure; make sure a successful service also starts the event
      // loop rather than waiting for the first list request.
      void this.#ensureService().catch((err) => this.#log(`event stream start failed: ${(err as Error).message}`))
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
        detail: this.#service.lastError ?? (err as Error).message,
      }
    }
  }

  get modelsUpdatedAt() {
    return this.#modelsAt || undefined
  }

  async listModels(_model?: string, refresh = false): Promise<ModelInfo[]> {
    if (refresh || !this.#modelsFresh()) await this.#ensureService({ refresh })
    const profile = this.#opts.connection?.()
    const allowed = profile?.models.length
      ? new Set(
          profile.models
            .map((model) => opencodeProfileModelId(model))
            .filter((model): model is string => Boolean(model)),
        )
      : null
    const visible = allowed
      ? this.#models.filter(
          (model) => model.info.providerID === OPENCODE_PROFILE_PROVIDER && allowed.has(model.info.modelID),
        )
      : this.#models
    const configured = opencodeProfileModelId(profile?.model)
    const ordered =
      configured && !this.profileLimitation
        ? [
            ...visible.filter((model) => model.composite === opencodeProfileModelRef(configured)),
            ...visible.filter((model) => model.composite !== opencodeProfileModelRef(configured)),
          ]
        : visible
    return ordered.map(({ info, composite: id }) => ({
      id,
      displayName: info.name,
      efforts: [
        'default',
        ...(info.variants ?? []).map((variant) => variant.id).filter((value) => value !== 'default'),
      ],
      defaultEffort: 'default',
    }))
  }

  async listProjects(): Promise<Project[]> {
    await this.#ensureService()
    const rows = await this.#requireClient().get<OpencodeProjectInfo[]>('/api/project')
    return (rows ?? []).map((project) => ({
      id: project.id,
      name: project.name ?? path.basename(project.canonical),
      path: project.canonical,
      isGitRepo: Boolean(project.vcs),
      gitBranch: null,
    }))
  }

  // ---------------------------------------------------------------- sessions

  async listSessions(opts: ListSessionsOptions = {}): Promise<SessionSummary[]> {
    await this.#ensureService()
    const params = new URLSearchParams()
    params.set('limit', String(opts.limit ?? 50))
    if (opts.cwd) params.set('directory', opts.cwd)
    if (opts.search) params.set('search', opts.search)
    params.set('archived', opts.archived ? 'true' : 'false')
    const response = await this.#requireClient().get<OpencodeSessionList>(`/api/session?${params.toString()}`)
    await this.#refreshActive().catch(() => undefined)
    const summaries: SessionSummary[] = []
    for (const info of response.data ?? []) {
      this.#remember(info)
      summaries.push(this.#summary(info))
    }
    return summaries
  }

  async getSession(sessionId: string): Promise<SessionSummary | null> {
    try {
      await this.#ensureService()
      const response = await this.#requireClient().get<{ data: OpencodeSessionInfo }>(
        `/api/session/${encodeURIComponent(sessionId)}`,
      )
      this.#remember(response.data)
      await this.#refreshActive().catch(() => undefined)
      return this.#summary(response.data)
    } catch (err) {
      if (err instanceof OpencodeHttpError && err.status === 404) return null
      throw err
    }
  }

  async getTranscript(
    sessionId: string,
    opts: { limit?: number; targetItems?: number; cursor?: string } = {},
  ): Promise<Transcript | null> {
    await this.#ensureService()
    const session = await this.getSession(sessionId)
    if (!session) return null
    const items = this.#mapper.isRunning(sessionId) ? this.#mapper.itemsFor(sessionId) : []
    const fetched = await fetchTranscript(
      (request) => this.#messagePage(sessionId, request),
      { ...opts, sessionId, cwd: session.cwd, images: this.#images },
      items.length ? { id: this.#mapper.currentTurnId(sessionId), status: 'inProgress', items } : undefined,
    )
    return {
      session,
      turns: fetched.turns,
      ...(fetched.nextCursor ? { nextCursor: fetched.nextCursor } : {}),
      ...(fetched.hasMore ? { hasMore: true } : {}),
    }
  }

  async createSession(opts: CreateSessionOptions): Promise<SessionSummary> {
    await this.#ensureService()
    const card = cardFromPair(opts.sandbox, opts.approvalPolicy)
    const model = this.#modelRef(opts.model)
    const response = await this.#requireClient().post<{ data: OpencodeSessionInfo }>('/api/session', {
      location: { directory: opts.cwd },
      ...(model ? { model } : {}),
      agent: 'build',
      permissions: rulesetFor(card),
    })
    const info = response.data
    this.#remember(info)
    this.#prefs.set(info.id, {
      ...(opts.model ? { model: opts.model } : {}),
      effort: 'default',
      sandbox: pairFor(card).sandbox,
      approvalPolicy: pairFor(card).approvalPolicy,
    })
    return this.#summary(info)
  }

  async resumeSession(sessionId: string): Promise<SessionSummary | null> {
    const session = await this.getSession(sessionId)
    if (!session) return null
    this.#mapper.track(sessionId)
    this.#mapper.replayRunning(sessionId)
    this.#mapper.replayPending(sessionId)
    await this.#refreshPending(sessionId).catch((err) =>
      this.#log(`pending approvals for ${sessionId} failed: ${(err as Error).message}`),
    )
    this.#noticeUnattended(sessionId)
    return session
  }

  async renameSession(sessionId: string, name: string): Promise<void> {
    await this.#ensureService()
    try {
      await this.#requireClient().patch(`/api/session/${encodeURIComponent(sessionId)}`, { title: name })
    } catch (err) {
      throw this.#notFoundOr(err, sessionId)
    }
    const cached = this.#sessions.get(sessionId)
    if (cached) cached.title = name
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.#ensureService()
    try {
      await this.#requireClient().del(`/api/session/${encodeURIComponent(sessionId)}`)
    } catch (err) {
      if (!(err instanceof OpencodeHttpError && err.status === 404)) throw err
    }
    this.#prefs.forget(sessionId)
    this.#sessions.delete(sessionId)
    this.#cwd.delete(sessionId)
    this.#mapper.forget(sessionId)
  }

  async archiveSession(sessionId: string, archived = true): Promise<void> {
    await this.#ensureService()
    try {
      await this.#requireClient().patch(`/api/session/${encodeURIComponent(sessionId)}`, { archived })
    } catch (err) {
      throw this.#notFoundOr(err, sessionId)
    }
  }

  async pinSession(sessionId: string, pinned: boolean): Promise<void> {
    this.#prefs.set(sessionId, { pinned })
  }

  async restartServer(): Promise<void> {
    await this.#modelsFetch?.catch(() => undefined)
    await this.#service.restart()
    this.#client = null
    this.#clientPassword = null
    this.#models = []
    this.#modelsAt = 0
    await this.#ensureService()
  }

  get profileLimitation(): string | undefined {
    return this.#opts.attachUrl || this.#service.mode === 'attach' ? 'agent_profile_external_service' : undefined
  }

  get supportsLessonContext(): boolean {
    return this.#service.mode === 'managed'
  }

  async assertProfileManaged(): Promise<void> {
    await this.#service.ensure()
    if (this.profileLimitation) throw new AgentProfileError('agent_profile_external_service', 409)
  }

  async mcpStatus(name: string): Promise<CodexMcpStatus> {
    try {
      await this.#ensureService()
      const directory = this.#opts.workspaceRoots[0]
      const query = directory ? '?' + new URLSearchParams({ 'location[directory]': directory }) : ''
      const { data } = await this.#requireClient().get<{ data: unknown[] }>('/api/mcp' + query)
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

  // ------------------------------------------------------------------ turns

  historyScope(): string {
    const profile = this.#opts.connection?.()
    return createHash('sha256')
      .update(
        JSON.stringify([
          this.#opts.attachUrl,
          this.#opts.serviceFile,
          process.env.OPENCODE_DATA,
          process.env.OPENCODE_DB,
          homedir(),
          profile?.id,
          profile?.updatedAt,
        ]),
      )
      .digest('hex')
  }

  async resolveDefaultModel(cwd: string): Promise<string | { model: string; effort?: string } | null> {
    await this.#ensureService()
    const configured = opencodeProfileModelRef(this.#opts.connection?.()?.model)
    if (configured && !this.profileLimitation) return configured
    const query = new URLSearchParams({ 'location[directory]': cwd })
    const client = this.#requireClient()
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

  hasPendingTurnWork(sessionId: string): boolean {
    return (
      this.#dispatches.has(sessionId) ||
      this.#mapper.isRunning(sessionId) ||
      this.#mapper.pendingFor(sessionId).length > 0 ||
      (Date.now() - this.#activeAt < ACTIVE_TTL_MS && this.#active.has(sessionId))
    )
  }

  async findDispatchedTurn(sessionId: string, dispatchId: string): Promise<{ turnId: string } | null> {
    await this.#ensureService()
    const inFlight = this.#dispatches.get(sessionId)
    if (inFlight?.id === dispatchId && inFlight.turnId) return { turnId: inFlight.turnId }
    try {
      const inbox = await this.#requireClient()
        .get<{ data: OpencodeInboxUser[] }>(`/api/session/${encodeURIComponent(sessionId)}/inbox`)
        .catch((error: unknown) => {
          if (error instanceof OpencodeHttpError && [404, 405].includes(error.status)) return null
          throw error
        })
      const queued = inbox?.data?.find(
        (entry) => entry.type === 'user' && entry.payload?.metadata?.aiveosDispatchId === dispatchId,
      )
      const id = queued?.id ?? (await findDispatchMessage((page) => this.#messagePage(sessionId, page), dispatchId))
      return id ? { turnId: `oc:turn:${id}` } : null
    } catch (error) {
      if (error instanceof OpencodeHttpError && error.status === 404) return null
      throw error
    }
  }

  async getDispatchedTranscriptTurn(
    sessionId: string,
    _dispatchId: string,
    nativeTurnId: string,
    input?: AgentInput[],
  ) {
    await this.#ensureService()
    const cwd = this.#cwd.get(sessionId) ?? (await this.getSession(sessionId))?.cwd
    const turn = await findTranscriptTurn((page) => this.#messagePage(sessionId, page), nativeTurnId, {
      cwd,
      images: this.#images,
    })
    if (turn && turn.status !== 'inProgress') this.#mapper.clearFinishedTurn(sessionId, turn.id)
    if (!turn || !input || !this.#images) return turn
    const user = turn.items.find((item) => item.kind === 'message' && item.role === 'user')
    if (!user || user.kind !== 'message' || user.images?.length) return turn
    const images = this.#images
    const tokens = capImages(input)
      .map((part) => (part.type === 'image' ? images.put(part.url) : null))
      .filter((token): token is string => token !== null)
    return tokens.length
      ? { ...turn, items: turn.items.map((item) => (item === user ? { ...user, images: tokens } : item)) }
      : turn
  }

  async startTurn(sessionId: string, input: AgentInput[], opts: TurnOptions = {}): Promise<{ turnId: string }> {
    if (!opts.dispatchId) return this.#submitTurn(sessionId, input, opts)
    if (
      opts.sandbox === 'read-only' ||
      (opts.approvalPolicy && !['on-request', 'never'].includes(opts.approvalPolicy)) ||
      (opts.sandbox &&
        opts.approvalPolicy &&
        (opts.sandbox === 'danger-full-access') !== (opts.approvalPolicy === 'never'))
    ) {
      throw new ProviderDispatchRejectedError('请为 OpenCode 选择支持的权限模式。')
    }
    if (this.hasPendingTurnWork(sessionId))
      throw new ProviderDispatchRejectedError('OpenCode 会话仍在运行，请待结束后重试。')
    const dispatch: PendingDispatch = { id: opts.dispatchId, accepted: opts.onDispatchAccepted }
    this.#dispatches.set(sessionId, dispatch)
    try {
      return await this.#submitTurn(sessionId, input, opts, dispatch)
    } catch (error) {
      const rejected = error instanceof OpencodeHttpError && [400, 401, 404, 409, 422].includes(error.status)
      if (!dispatch.turnId && (!dispatch.submitted || rejected)) {
        throw new ProviderDispatchRejectedError(error instanceof Error ? error.message : String(error), {
          cause: error,
        })
      }
      throw error
    } finally {
      this.#dispatches.delete(sessionId)
    }
  }

  async #submitTurn(sessionId: string, input: AgentInput[], opts: TurnOptions, dispatch?: PendingDispatch) {
    await this.#ensureService()
    await this.#waitConnected(2_000)
    const previousEntry = this.#lessonEntries.get(sessionId)
    if (previousEntry?.cleanupPending) {
      await this.#clearLessonEntry(sessionId, previousEntry)
    }
    this.#mapper.track(sessionId)
    const card = cardFromPair(opts.sandbox, opts.approvalPolicy)
    const model = this.#modelRef(opts.model)
    const variant = opts.effort && opts.effort !== 'default' ? opts.effort : undefined

    // Agent first: switching it may reset session-level rules, so the
    // permission PATCH must be the last write before the prompt.
    await this.#requireClient().post(`/api/session/${encodeURIComponent(sessionId)}/agent`, { agent: 'build' })
    if (model) {
      await this.#requireClient().post(`/api/session/${encodeURIComponent(sessionId)}/model`, {
        model: { ...model, ...(variant ? { variant } : {}) },
      })
    }
    // Re-assert the card last. Anything less and the card on screen stops
    // matching what the next turn runs under.
    await this.#requireClient().patch(`/api/session/${encodeURIComponent(sessionId)}`, {
      permissions: rulesetFor(card),
    })

    this.#prefs.set(sessionId, {
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.effort ? { effort: opts.effort } : {}),
      sandbox: pairFor(card).sandbox,
      approvalPolicy: pairFor(card).approvalPolicy,
    })

    const files = promptFiles(input)

    const entry =
      opts.lessonContext && this.supportsLessonContext
        ? await this.#attachLessonEntry(sessionId, opts.lessonContext)
        : undefined
    try {
      if (dispatch) dispatch.submitted = true
      const response = await this.#requireClient().post<{ data: OpencodeInboxUser }>(
        `/api/session/${encodeURIComponent(sessionId)}/prompt`,
        {
          ...promptBody(joinText(input), opts.dispatchId, opts.handoffContext),
          ...(files.length > 0 ? { files } : {}),
          delivery: 'queue',
        },
      )
      const turnId = this.#mapper.beginTurn(sessionId, response.data, { startOnReceipt: !dispatch })
      if (dispatch) this.#confirmDispatch(dispatch, turnId)
      if (entry) {
        entry.turnId = turnId
        if (entry.completedTurnId === turnId) void this.#clearLessonEntry(sessionId, entry)
      }
      return { turnId }
    } catch (err) {
      if (entry) await this.#clearLessonEntry(sessionId, entry)
      throw err
    }
  }

  #confirmDispatch(dispatch: PendingDispatch, turnId: string): void {
    if (dispatch.turnId) return
    dispatch.turnId = turnId
    try {
      dispatch.accepted?.(turnId)
    } catch (error) {
      this.#log(`could not save OpenCode dispatch receipt: ${(error as Error).message}`)
    }
  }

  async #attachLessonEntry(sessionId: string, context: string): Promise<LessonEntry | undefined> {
    if (this.#lessonEntries.has(sessionId)) return
    const entry = {
      path: `/api/experimental/session/${encodeURIComponent(sessionId)}/instructions/entries/aiveos.lessons`,
    }
    this.#lessonEntries.set(sessionId, entry)
    try {
      await this.#requireClient().request(
        'PUT',
        entry.path,
        { value: { reference: context } },
        {
          signal: AbortSignal.timeout(LESSON_ENTRY_TIMEOUT_MS),
        },
      )
      return entry
    } catch (err) {
      if (err instanceof OpencodeHttpError && [404, 405].includes(err.status)) this.#lessonEntries.delete(sessionId)
      else await this.#clearLessonEntry(sessionId, entry)
      this.#log('OpenCode Lessons context is unavailable for this turn')
    }
  }

  #clearLessonEntry(sessionId: string, entry: LessonEntry): Promise<void> {
    entry.cleanupPending = true
    if (entry.removal) return entry.removal
    if (!this.#client || !this.supportsLessonContext) return Promise.resolve()
    entry.removal = this.#client
      .del(entry.path, { signal: AbortSignal.timeout(LESSON_ENTRY_TIMEOUT_MS) })
      .then(() => {
        this.#lessonEntries.delete(sessionId)
      })
      .catch((err) => {
        if (err instanceof OpencodeHttpError && err.status === 404) this.#lessonEntries.delete(sessionId)
        else this.#log('OpenCode Lessons context could not be removed')
      })
      .finally(() => {
        entry.removal = undefined
      })
    return entry.removal
  }

  async steer(sessionId: string, _turnId: string, input: AgentInput[]): Promise<void> {
    await this.#ensureService()
    await this.#waitConnected(2_000)
    this.#mapper.track(sessionId)
    const files = promptFiles(input)
    await this.#requireClient().post(`/api/session/${encodeURIComponent(sessionId)}/prompt`, {
      text: joinText(input),
      ...(files.length > 0 ? { files } : {}),
      delivery: 'steer',
    })
  }

  async interrupt(sessionId: string, _turnId: string): Promise<void> {
    await this.#ensureService()
    try {
      await this.#requireClient().post(`/api/session/${encodeURIComponent(sessionId)}/interrupt`, {})
    } catch (err) {
      throw this.#notFoundOr(err, sessionId)
    }
  }

  async answerApproval(requestId: string, decision: ApprovalDecision, answers?: string[][]): Promise<void> {
    const entry = this.#mapper.pending(requestId)
    if (!entry) throw new UnknownApprovalError(requestId)
    await this.#ensureService()
    if (entry.kind === 'permission') {
      const id = requestId.slice('opencode:permission:'.length)
      const reply = this.#mapper.permissionReply(decision)
      try {
        await this.#requireClient().post(
          `/api/session/${encodeURIComponent(entry.sessionID)}/permission/${encodeURIComponent(id)}/reply`,
          { decision: reply },
        )
      } catch (err) {
        if (err instanceof OpencodeHttpError && err.status === 404) {
          this.#mapper.resolve(requestId)
          throw new UnknownApprovalError(requestId)
        }
        throw err
      }
      this.#mapper.resolve(requestId)
      if (decision === 'cancel') await this.interrupt(entry.sessionID, '').catch(() => undefined)
      return
    }

    if (decision !== 'accept') {
      // Forms have no "reject and continue" in the API. Stop the turn so the
      // sheet does not leave the agent blocked on an answer it will never get.
      await this.interrupt(entry.sessionID, '').catch(() => undefined)
      this.#mapper.resolve(requestId)
      return
    }

    const answer = this.#mapper.formAnswer(requestId, answers)
    const id = requestId.slice('opencode:form:'.length)
    try {
      await this.#requireClient().post(
        `/api/session/${encodeURIComponent(entry.sessionID)}/form/${encodeURIComponent(id)}/reply`,
        { answer },
      )
    } catch (err) {
      if (err instanceof OpencodeHttpError && err.status === 404) {
        this.#mapper.resolve(requestId)
        throw new UnknownApprovalError(requestId)
      }
      throw err
    }
    this.#mapper.resolve(requestId)
  }

  async resubscribeAll(): Promise<void> {
    await this.#resync()
  }

  // ---------------------------------------------------------------- service

  async #ensureService(modelRequest?: { refresh: boolean }): Promise<void> {
    if (this.#stopped) throw new Error('opencode provider is stopped')
    const base = await this.#service.ensure()
    const normalizedBase = base.replace(/\/+$/, '')
    const password = this.#service.password ?? null
    if (!this.#client || this.#client.baseUrl !== normalizedBase || this.#clientPassword !== password) {
      this.#client = new OpencodeClient({ baseUrl: base, password: password ?? undefined })
      this.#clientPassword = password
    }
    this.#startLoop()
    const models = this.#fetchModels(modelRequest?.refresh)
    if (modelRequest) await models
    else void models.catch(() => undefined)
  }

  #requireClient(): OpencodeClient {
    const client = this.#client
    if (!client) throw new Error('opencode client is not ready')
    return client
  }

  #modelsFresh(): boolean {
    return this.#models.length > 0 && Date.now() - this.#modelsAt < MODEL_TTL_MS
  }

  /** Model list, cached and single-flighted; also fills the context-window map. */
  #fetchModels(refresh = false): Promise<void> {
    if (!refresh && this.#modelsFresh()) return Promise.resolve()
    if (this.#modelsFetch) return this.#modelsFetch
    this.#modelsFetch = this.#loadModels().finally(() => {
      this.#modelsFetch = null
    })
    return this.#modelsFetch
  }

  async #loadModels(): Promise<void> {
    const client = this.#requireClient()
    const endpoint = '/api/model?types=chat'
    let response = await client.get<{ data: OpencodeModelInfo[] }>(endpoint)
    // OpenCode 2.4 may report an empty catalogue while its providers initialize.
    if (this.#modelsAt === 0) {
      for (const delay of MODEL_STARTUP_RETRY_DELAYS) {
        if (response.data?.length || this.#stopped) break
        await sleep(delay)
        if (this.#stopped || this.#client !== client) return
        response = await client.get<{ data: OpencodeModelInfo[] }>(endpoint)
      }
    }
    if (this.#client !== client || this.#stopped) throw new Error('OpenCode model request interrupted')
    const models = (response.data ?? [])
      .filter((model) => model.enabled !== false && model.type !== 'decision' && model.type !== 'image')
      .map((info) => ({ info, composite: composite({ providerID: info.providerID, id: info.modelID }) }))
    if (!models.length && this.#models.length) throw new Error('OpenCode returned no chat models')
    this.#models = models
    this.#modelsAt = Date.now()
  }

  #startLoop(): void {
    if (this.#loopStarted || this.#stopped) return
    this.#loopStarted = true
    void this.#eventLoop()
  }

  async #eventLoop(): Promise<void> {
    let attempt = 0
    while (!this.#stopped) {
      try {
        await this.#ensureService()
        await this.#resync()
        this.#abort = new AbortController()
        await this.#requireClient().streamEvents(
          (frame) => this.#onFrame(frame),
          this.#abort.signal,
          () => {
            this.#eventsConnected = true
            attempt = 0
            this.#releaseConnectWaiters()
          },
        )
      } catch (err) {
        this.#eventsConnected = false
        if (this.#stopped) return
        this.#log(`event stream lost: ${(err as Error).message}`)
      }
      this.#eventsConnected = false
      const delay = RECONNECT_DELAYS[Math.min(attempt, RECONNECT_DELAYS.length - 1)] ?? 15_000
      attempt++
      await sleep(delay)
      if (this.#stopped) return
      await this.#ensureService().catch((err) => this.#log(`reconnect failed: ${(err as Error).message}`))
    }
  }

  #releaseConnectWaiters(): void {
    for (const resolve of [...this.#connectWaiters]) resolve()
  }

  #waitConnected(timeoutMs: number): Promise<void> {
    if (this.#eventsConnected || this.#stopped) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        this.#connectWaiters.delete(done)
        resolve()
      }
      const timer = setTimeout(done, timeoutMs)
      timer.unref?.()
      this.#connectWaiters.add(done)
    })
  }

  #onFrame(raw: unknown): void {
    const frame = asEventFrame(raw)
    if (!frame) return
    const sessionID = asString(frame.data.sessionID)
    if (sessionID && frame.location?.directory) this.#cwd.set(sessionID, frame.location.directory)
    if (frame.type === 'session.created') {
      const info = this.#fromCreated(frame)
      // Do not replace a full row (cost/tokens/model) with this event's
      // partial one; the event is only here to learn the id and directory.
      if (info && !this.#sessions.has(info.id)) this.#remember(info)
    }
    this.#mapper.handle(frame)
    if (sessionID && this.#mapper.tracked(sessionID)) {
      if (frame.type === 'session.execution.started') this.#active.add(sessionID)
      if (
        ['session.execution.succeeded', 'session.execution.failed', 'session.execution.interrupted'].includes(
          frame.type,
        )
      ) {
        this.#active.delete(sessionID)
      }
    }
    if (sessionID && frame.type === 'session.inbox.enqueued') {
      const dispatch = this.#dispatches.get(sessionID)
      const item = asRecord(frame.data.item)
      const metadata = asRecord(asRecord(item?.payload)?.metadata)
      const messageId = asString(frame.data.inboxID)
      if (dispatch && item?.type === 'user' && metadata?.aiveosDispatchId === dispatch.id && messageId) {
        this.#confirmDispatch(dispatch, `oc:turn:${messageId}`)
      }
    }
    if (frame.type === 'session.renamed') {
      const id = asString(frame.data.sessionID)
      const title = asString(frame.data.title)
      const cached = id ? this.#sessions.get(id) : undefined
      if (cached && title) cached.title = title
    }
  }

  #fromCreated(frame: OpencodeEventFrame): OpencodeSessionInfo | null {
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

  async #resync(): Promise<void> {
    this.#activeAt = 0
    try {
      await this.#refreshActive()
      this.#mapper.clearInactive(new Set([...this.#active, ...this.#dispatches.keys()]))
      await Promise.all(
        [...this.#active].map(async (id) => {
          this.#mapper.track(id)
          if (this.#mapper.isRunning(id)) return
          try {
            const { turns } = await fetchTranscript((page) => this.#messagePage(id, page), {
              limit: 1,
              sessionId: id,
              cwd: this.#cwd.get(id),
              images: this.#images,
            })
            if (turns[0]?.status === 'inProgress') this.#mapper.restoreRunning(id, turns[0])
          } catch (error) {
            this.#log(`active OpenCode history for ${id} failed: ${(error as Error).message}`)
          }
        }),
      )
    } catch (error) {
      this.#log(`active sessions failed: ${(error as Error).message}`)
    }
    await this.#refreshPending().catch((err) => this.#log(`pending approvals failed: ${(err as Error).message}`))
    for (const id of this.#active) {
      this.#mapper.track(id)
      this.#mapper.replayRunning(id)
    }
  }

  async #refreshActive(): Promise<void> {
    if (Date.now() - this.#activeAt < ACTIVE_TTL_MS) return
    const response = await this.#requireClient().get<{ data: Record<string, unknown> }>('/api/session/active')
    this.#active = new Set(Object.keys(response.data ?? {}))
    this.#activeAt = Date.now()
  }

  async #refreshPending(sessionID?: string): Promise<void> {
    const [permissions, forms] = await Promise.all([
      this.#requireClient().get<{ data: unknown[] }>('/api/permission/request'),
      this.#requireClient().get<{ data: unknown[] }>('/api/form'),
    ])
    const permissionRows = (permissions.data ?? []) as Record<string, unknown>[]
    const formRows = (forms.data ?? []) as OpencodeForm[]
    const seen = new Set<string>()
    for (const row of permissionRows) {
      const id = asString(row.sessionID)
      if (!id || (sessionID && id !== sessionID)) continue
      this.#mapper.track(id)
      seen.add(`opencode:permission:${asString(row.id) ?? ''}`)
      this.#mapper.handle({ id: 'sync', created: Date.now(), type: 'permission.asked', data: row })
    }
    for (const row of formRows) {
      const id = asString(row.sessionID)
      if (!id || (sessionID && id !== sessionID)) continue
      this.#mapper.track(id)
      seen.add(`opencode:form:${asString(row.id) ?? ''}`)
      this.#mapper.handle({ id: 'sync', created: Date.now(), type: 'form.created', data: { form: row } })
    }
    const sessions = sessionID ? [sessionID] : [...this.#mapper.pendingSessions()]
    for (const id of sessions) {
      for (const approval of this.#mapper.pendingFor(id)) {
        if (!seen.has(approval.requestId)) this.#mapper.resolve(approval.requestId)
      }
    }
  }

  // --------------------------------------------------------------- sessions

  #remember(info: OpencodeSessionInfo): void {
    this.#sessions.set(info.id, info)
    this.#cwd.set(info.id, info.location.directory)
    this.#mapper.track(info.id)
  }

  #summary(info: OpencodeSessionInfo): SessionSummary {
    const prefs = this.#prefs.get(info.id)
    const pending = this.#mapper.pendingFor(info.id)
    const waiting = pending.some((entry) => entry.type === 'userInput')
    const approval = pending.length > 0
    const active = this.#active.has(info.id) || this.#mapper.isRunning(info.id)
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
      provider: this.id,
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

  #noticeUnattended(sessionID: string): void {
    if (this.#noticed.has(sessionID)) return
    const prefs = this.#prefs.get(sessionID)
    if (!prefs?.sandbox || !prefs.approvalPolicy) return
    if (cardFromPair(prefs.sandbox, prefs.approvalPolicy) !== 'unattended') return
    this.#noticed.add(sessionID)
    this.#opts.onNotice?.(`opencode session ${sessionID} restored on 完全放行`)
  }

  #messagePage(
    sessionID: string,
    opts: { order?: 'asc' | 'desc'; cursor?: string; limit?: number },
  ): Promise<OpencodeMessageList> {
    const params = new URLSearchParams()
    if (opts.cursor) params.set('cursor', opts.cursor)
    else params.set('order', opts.order ?? 'desc')
    if (opts.limit) params.set('limit', String(opts.limit))
    return this.#requireClient().get<OpencodeMessageList>(
      `/api/session/${encodeURIComponent(sessionID)}/message?${params.toString()}`,
    )
  }

  #modelRef(value: string | undefined): { providerID: string; id: string } | null {
    if (!value) {
      const configured = opencodeProfileModelId(this.#opts.connection?.()?.model)
      return configured && !this.profileLimitation ? { providerID: OPENCODE_PROFILE_PROVIDER, id: configured } : null
    }
    const parsed = splitComposite(value)
    if (parsed) return parsed
    const known = this.#models.find((entry) => entry.info.modelID === value)
    if (known) return { providerID: known.info.providerID, id: known.info.modelID }
    return { providerID: 'opencode', id: value }
  }

  #contextWindow(model: { providerID: string; id: string } | null): number | undefined {
    if (!model) return undefined
    const found = this.#models.find(
      (entry) => entry.info.providerID === model.providerID && entry.info.modelID === model.id,
    )
    return found?.info.limit.context
  }

  #notFoundOr(err: unknown, sessionID: string): Error {
    if (err instanceof OpencodeHttpError && err.status === 404) return new SessionNotFoundError(sessionID)
    return err as Error
  }

  #emit(event: AgentEvent): void {
    if (event.kind === 'turn.completed') {
      const entry = this.#lessonEntries.get(event.threadId)
      if (entry && (!entry.turnId || entry.turnId === event.turnId)) {
        entry.completedTurnId = event.turnId
        if (entry.turnId) void this.#clearLessonEntry(event.threadId, entry)
      }
    }
    this.emit('event', event)
  }

  #log(line: string): void {
    if (this.#opts.onLog) this.#opts.onLog(line)
    else this.emit('log', line)
  }
}
