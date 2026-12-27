import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { homedir } from 'node:os'
import path from 'node:path'
import type { AgentEvent, AgentInput, ApprovalDecision, ApprovalPolicy, ModelInfo, Transcript } from '@aiveos/protocol'
import { ImageStore } from '../images/store.js'
import { QuotaCache, readAgyQuota } from '../providers/accountQuota.js'
import { listWorkspaceProjects } from '../providers/git.js'
import { SessionPrefsStore } from '../providers/sessionPrefs.js'
import type { AgentProvider, CreateSessionOptions, ListSessionsOptions, ProviderProbe } from '../providers/types.js'
import { inspectAgyModel, listAgyModels, probeAgy, resolveAgyDefaultModel } from './agModels.js'
import { getAgyClient, stopAgyRuntime } from './agRuntime.js'
import {
  archiveAgySession,
  closeNativeSession,
  createAgySession,
  deleteAgySession,
  getAgySession,
  getAgyTranscript,
  listAgySessions,
  pinAgySession,
  refreshAgySession,
  renameAgySession,
  resumeAgySession,
} from './agSessions.js'
import {
  confirmTurnDispatch,
  emitSessionStatus,
  findAgyDispatchedTurn,
  finishSessionTurn,
  getAgyDispatchedTranscriptTurn,
  handleAgyUpdate,
  interruptAgyTurn,
  recordFirstEvent,
  startAgyTurn,
  steerAgyTurn,
} from './agTurns.js'
import { hasActiveAgyTurn, type AgState, type PageOptions, type ProviderOptions, type TurnOptions } from './agTypes.js'
import { AgyApprovals } from './approvals.js'
import { AgyTurnJournal } from './turnJournal.js'

export class AntigravityProvider implements AgentProvider {
  readonly id = 'antigravity'
  readonly displayName = 'Antigravity'
  #events = new EventEmitter()
  #quota = new QuotaCache()
  #state: AgState

  constructor(private opts: ProviderOptions) {
    const emit = (event: AgentEvent) => {
      this.#events.emit('event', event)
    }
    const prefs = new SessionPrefsStore(opts.stateDir && path.join(opts.stateDir, 'antigravity-sessions.json'))
    const journal = new AgyTurnJournal(opts.stateDir && path.join(opts.stateDir, 'antigravity-active-turns.json'))
    const images = opts.stateDir ? new ImageStore(path.join(opts.stateDir, 'images')) : undefined
    const approvals = new AgyApprovals(emit, (id) => emitSessionStatus(this.#state, id))
    this.#state = {
      id: this.id,
      displayName: this.displayName,
      opts,
      emit,
      clients: new Map(),
      startingIsolated: new Set(),
      isolated: new Set(),
      permissionModes: undefined,
      known: new Map(),
      revisions: new Map(),
      opened: new Map(),
      loading: new Map(),
      closing: new Map(),
      approvals,
      models: [],
      modelsAt: 0,
      images,
      prefs,
      journal,
      hooks: {
        onUpdate: (params, connection) => handleAgyUpdate(this.#state, params, connection),
        onFinish: (session, status, error) => finishSessionTurn(this.#state, session, status, error),
        onRecordFirstEvent: (session, turn, eventType) => recordFirstEvent(this.#state, session, turn, eventType),
        onConfirmDispatch: (session, turn) => confirmTurnDispatch(session, turn),
        onInterrupt: (id, turnId) => interruptAgyTurn(this.#state, id, turnId),
        onCloseNative: (session) => closeNativeSession(session),
      },
    }
  }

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

  subscribe(listener: (event: AgentEvent) => void) {
    this.#events.on('event', listener)
    return () => {
      this.#events.off('event', listener)
    }
  }

  async start() {
    await getAgyClient(this.#state)
  }

  get hasActiveTurn() {
    return hasActiveAgyTurn(this.#state)
  }

  stop() {
    return stopAgyRuntime(this.#state)
  }

  probe(): Promise<ProviderProbe> {
    return probeAgy(this.#state)
  }

  resolveDefaultModel(cwd: string): Promise<string> {
    return resolveAgyDefaultModel(this.#state, cwd)
  }

  get modelsUpdatedAt() {
    return this.#state.modelsAt || undefined
  }

  listModels(model?: string, refresh = false): Promise<ModelInfo[]> {
    return listAgyModels(this.#state, model, refresh)
  }

  inspectModel(model: string): Promise<ModelInfo | null> {
    return inspectAgyModel(this.#state, model)
  }

  async listProjects() {
    return listWorkspaceProjects(this.opts.workspaceRoots)
  }

  listSessions(opts: ListSessionsOptions = {}) {
    return listAgySessions(this.#state, opts)
  }

  getSession(id: string) {
    return getAgySession(this.#state, id)
  }

  createSession(opts: CreateSessionOptions) {
    return createAgySession(this.#state, opts)
  }

  getTranscript(id: string, opts: PageOptions = {}): Promise<Transcript | null> {
    return getAgyTranscript(this.#state, id, opts)
  }

  resumeSession(id: string, opts?: { model?: string; approvalPolicy?: ApprovalPolicy }) {
    return resumeAgySession(this.#state, id, opts)
  }

  refreshSession(id: string) {
    return refreshAgySession(this.#state, id)
  }

  renameSession(id: string, name: string) {
    return renameAgySession(this.#state, id, name)
  }

  archiveSession(id: string, archived = true) {
    return archiveAgySession(this.#state, id, archived)
  }

  pinSession(id: string, pinned: boolean) {
    return pinAgySession(this.#state, id, pinned)
  }

  deleteSession(id: string) {
    return deleteAgySession(this.#state, id)
  }

  get supportsLessonContext(): boolean {
    for (const session of this.#state.opened.values()) {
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
    const session = this.#state.opened.get(id)
    return Boolean(session && (session.starting || session.history.live))
  }

  findDispatchedTurn(id: string, dispatchId: string): Promise<{ turnId: string } | null> {
    return findAgyDispatchedTurn(this.#state, id, dispatchId)
  }

  getDispatchedTranscriptTurn(id: string, dispatchId: string, nativeTurnId: string, input?: AgentInput[]) {
    return getAgyDispatchedTranscriptTurn(this.#state, id, dispatchId, nativeTurnId, input)
  }

  startTurn(id: string, input: AgentInput[], opts: TurnOptions = {}) {
    return startAgyTurn(this.#state, id, input, opts)
  }

  steer(id: string, turnId: string, input: AgentInput[]) {
    return steerAgyTurn(this.#state, id, turnId, input)
  }

  interrupt(id: string, turnId: string) {
    return interruptAgyTurn(this.#state, id, turnId)
  }

  async answerApproval(id: string, decision: ApprovalDecision, answers?: string[][]) {
    await this.#state.approvals.answer(id, decision, answers)
  }
}
