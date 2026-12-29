import { rmSync } from 'node:fs'
import type { AgentEvent, AgentInput, ConversationOperationSummary, SessionSummary } from '@aiveos/protocol'
import {
  SessionNotFoundError,
  type AgentProvider,
  type ListSessionsOptions,
  type TurnOptions,
} from '../providers/types.js'
import type { PageRequest } from '../providers/page.js'
import { handoffArchivePath } from './context.js'
import type { StoredSessionSummary } from './schema.js'
import type { ConversationStore } from './store.js'
import { ConversationDispatcher } from './serviceDispatch.js'
import { ConversationEventProcessor } from './serviceEvents.js'
import {
  ACTIVE,
  BUSY,
  displaySummary,
  displayTitle,
  eventThreadId,
  hasTitle,
  ID,
  messagePreview,
  toOperationSummary,
  validateEnqueueMessage,
  type Conversation,
  type ConversationSend,
  type ConversationServiceOptions,
  type DispatchEntry,
  type Operation,
  type ServiceRuntime,
} from './serviceHelpers.js'
import { forkConversation, resolveUncertainOperation, startLegacyTurn } from './serviceLifecycle.js'

export { eventThreadId }

export class ConversationService {
  #publish: (event: AgentEvent) => void = () => {}
  #adoptions = new Map<string, Promise<Conversation>>()
  #importEvents = new Map<string, AgentEvent[]>()
  #tasks = new Map<string, Promise<void>>()
  #timers = new Map<string, ReturnType<typeof setTimeout>>()
  #dispatch = new Map<string, DispatchEntry>()
  #receiptSince = new Map<string, number>()
  #lastEventAt = new Map<string, number>()
  #stopping = false
  #runtime: ServiceRuntime
  #dispatcher: ConversationDispatcher
  #events: ConversationEventProcessor

  constructor(
    readonly store: ConversationStore,
    private readonly options: ConversationServiceOptions,
  ) {
    const rt: ServiceRuntime = {
      store,
      options,
      importEvents: this.#importEvents,
      dispatch: this.#dispatch,
      receiptSince: this.#receiptSince,
      lastEventAt: this.#lastEventAt,
      isStopping: () => this.#stopping,
      scope: (provider) => this.#scope(provider),
      get: (id) => this.get(id),
      register: (provider, summary) => this.register(provider, summary),
      restorePreview: (summary) => this.#restorePreview(summary),
      publish: (event) => this.#publish(event),
      publishTitleChange: (prev, curr) => this.#publishTitleChange(prev, curr),
      publishOperation: (operation) => this.#publishOperation(operation),
      updateOperation: (operation, patch) => this.#update(operation, patch),
      schedule: (id, delay) => this.#schedule(id, delay),
      applyEvent: (binding, event, broadcast, loaded) => this.#events.apply(binding, event, broadcast, loaded),
      finishTurn: (binding, event, broadcast) => this.#events.finish(binding, event, broadcast),
      saveNativeTurn: (binding, turn) => this.#events.saveNativeTurn(binding, turn),
    }
    this.#runtime = rt
    this.#events = new ConversationEventProcessor(rt)
    this.#dispatcher = new ConversationDispatcher(rt)
  }

  supports(id: string): boolean {
    return typeof this.options.provider(id)?.findDispatchedTurn === 'function'
  }

  start(publish: (event: AgentEvent) => void): void {
    this.#publish = publish
    for (const { id, summary } of this.store.list()) {
      this.#restorePreview(summary)
      if (this.store.listOperations(id).some((op) => BUSY.has(op.status) || op.status === 'queued')) this.#schedule(id)
    }
  }

  async close(): Promise<void> {
    this.#stopping = true
    for (const timer of this.#timers.values()) clearTimeout(timer)
    this.#lastEventAt.clear()
    await Promise.allSettled(this.#tasks.values())
    await Promise.allSettled(this.#adoptions.values())
    this.store.close()
  }

  hasInFlight(): boolean {
    return this.#tasks.size > 0 || this.#receiptSince.size > 0
  }

  hasActiveProvider(provider: string): boolean {
    const state = this.store.activeProviderState(provider)
    if (state.hasActiveOrBusy) return true
    const runtime = this.options.provider(provider)
    const hasPendingTurnWork = runtime?.hasPendingTurnWork
    if (!hasPendingTurnWork) return false
    return state.activeNativeSessionIds.some((nativeSessionId) => hasPendingTurnWork.call(runtime, nativeSessionId))
  }

  #scope(provider: AgentProvider): string {
    return provider.historyScope?.() ?? provider.id
  }

  get(id: string): Conversation | undefined {
    return this.store.get(id) ?? undefined
  }

  /** Resolve a managed conversation to its active native provider and session id, if bound. */
  resolveActiveNative(id: string): { provider: string; nativeSessionId: string } | null {
    const conversation = this.get(id)
    if (!conversation?.activeBindingId) return null
    const binding = this.store.getBinding(conversation.activeBindingId)
    return binding ? { provider: binding.provider, nativeSessionId: binding.nativeSessionId } : null
  }

  async transcript(id: string, page: PageRequest) {
    const transcript = await this.store.transcript(id, page)
    if (!transcript) return null
    const permissionModes = this.options.provider(transcript.session.provider)?.permissionModes
    return {
      ...transcript,
      session: { ...displaySummary(transcript.session), ...(permissionModes ? { permissionModes } : {}) },
      canForkFromTurn: true,
      operations: this.store.listOperations(id).map((operation) => toOperationSummary(operation)),
    }
  }

  isChild(id: string): boolean {
    return !this.get(id) && this.store.hasNativeBinding(id)
  }

  register(provider: AgentProvider, summary: SessionSummary): SessionSummary {
    if (!this.supports(provider.id)) return summary
    const record = this.store.create(
      { ...summary, conversationManaged: true, canDelete: true },
      { provider: provider.id, nativeSessionId: summary.id, scope: this.#scope(provider) },
    )
    return displaySummary(record.summary)
  }

  mergeList(native: SessionSummary[], query: ListSessionsOptions & { provider?: string }): SessionSummary[] {
    const search = query.search?.toLowerCase()
    const own = this.store
      .list()
      .map(({ summary }) => displaySummary(summary))
      .filter(
        (summary) =>
          (!query.provider || query.provider === 'all' || query.provider === summary.provider) &&
          Boolean(summary.archived) === Boolean(query.archived) &&
          (!query.cwd || query.cwd === summary.cwd) &&
          (!search || (summary.title + ' ' + summary.preview).toLowerCase().includes(search)),
      )
    const boundKeys = native.length
      ? this.store.findBoundNativeKeys(
          native.map((summary) => ({ provider: summary.provider, nativeSessionId: summary.id })),
        )
      : new Set<string>()
    const merged = [...own, ...native.filter((summary) => !boundKeys.has(`${summary.provider}\0${summary.id}`))].sort(
      (a, b) => b.updatedAt - a.updatedAt,
    )
    return query.limit && query.limit > 0 ? merged.slice(0, query.limit) : merged
  }

  async #adopt(id: string): Promise<Conversation> {
    const existing = this.get(id)
    if (existing && !existing.deleted) return existing
    if (existing?.deleted || this.isChild(id)) throw new SessionNotFoundError(id)
    const pending = this.#adoptions.get(id)
    if (pending) return pending
    const adoption = this.#import(id)
    this.#adoptions.set(id, adoption)
    try {
      return await adoption
    } finally {
      this.#adoptions.delete(id)
    }
  }

  async #import(id: string): Promise<Conversation> {
    const provider = await this.options.locate(id)
    if (!provider || !this.supports(provider.id)) throw new Error('This agent does not support conversation switching')
    const key = JSON.stringify([provider.id, id])
    const buffered: AgentEvent[] = []
    this.#importEvents.set(key, buffered)
    try {
      return await this.#events.readLegacy(provider, id, buffered)
    } finally {
      this.#importEvents.delete(key)
    }
  }

  #restorePreview(summary: StoredSessionSummary): void {
    if (hasTitle(summary) || summary.preview.trim()) return
    const message = this.store.firstUserMessage(summary.id)
    if (message)
      this.store.updateSummary(summary.id, { preview: messagePreview(message.text, Boolean(message.images?.length)) })
  }

  updateMetadata(id: string, patch: Partial<Pick<SessionSummary, 'title' | 'archived' | 'pinned'>>): void {
    this.store.updateSummary(id, { ...patch, ...(patch.title === undefined ? {} : { manuallyNamed: true }) })
    if (patch.title !== undefined) this.#publish({ kind: 'thread.title', threadId: id, title: patch.title })
  }

  #publishTitleChange(previous: StoredSessionSummary, current: StoredSessionSummary): void {
    const title = displayTitle(current)
    if (title !== displayTitle(previous)) this.#publish({ kind: 'thread.title', threadId: current.id, title })
  }

  async enqueue(message: ConversationSend): Promise<ConversationOperationSummary> {
    validateEnqueueMessage(message, (id) => this.supports(id))
    const { target, input } = message
    const conversation = await this.#adopt(message.threadId)
    if (conversation.summary.archived) throw new Error('Open the archived conversation before sending a message')
    const selected = {
      provider: target.provider,
      model: target.model || undefined,
      useDefaultModel: target.useDefaultModel || undefined,
      effort: target.effort || undefined,
      sandbox: message.sandbox,
      approvalPolicy: message.approvalPolicy,
    }
    const previous = this.store.getOperation(conversation.id, message.clientMessageId)
    if (previous) {
      const {
        scope: _scope,
        resolvedEffort: _effort,
        effectivePermissions: _permissions,
        ...originalTarget
      } = previous.target
      if (
        JSON.stringify(previous.input) !== JSON.stringify(input) ||
        JSON.stringify(originalTarget) !== JSON.stringify(selected)
      ) {
        throw new Error('This message ID is already in use')
      }
      return toOperationSummary(previous)
    }
    if (this.store.listOperations(conversation.id).filter((op) => op.status === 'queued').length >= 32) {
      throw new Error('This conversation already has 32 queued messages')
    }
    const provider = this.options.provider(target.provider)!
    const operation = this.store.enqueue(conversation.id, message.clientMessageId, input, {
      ...selected,
      scope: this.#scope(provider),
    })
    this.#schedule(conversation.id)
    return this.#publishOperation(operation)
  }

  #publishOperation(operation: Operation): ConversationOperationSummary {
    const summary = toOperationSummary(operation)
    this.#publish({ kind: 'conversation.operation', threadId: operation.conversationId, operation: summary })
    return summary
  }

  #update(operation: Operation, patch: Parameters<ConversationStore['updateOperation']>[2]): void {
    const updated = this.store.updateOperation(operation.conversationId, operation.id, patch)
    if (updated) this.#publishOperation(updated)
  }

  cancel(id: string, operationId: string): void {
    const operation = this.store.getOperation(id, operationId)
    if (!operation || !['queued', 'failed'].includes(operation.status)) {
      throw new Error('Only queued or failed messages can be removed')
    }
    this.#update(operation, { status: 'cancelled' })
    this.#schedule(id)
  }

  async steerQueued(id: string, operationId: string): Promise<void> {
    await this.#run(id, async () => {
      const conversation = this.get(id)
      if (!conversation || conversation.deleted) throw new SessionNotFoundError(id)
      const operation = this.store.getOperation(id, operationId)
      if (operation?.status !== 'queued') {
        throw new Error('Only queued messages can steer the current turn')
      }
      const accepted = this.store.listOperations(id).find((op) => op.status === 'accepted' && op.turnId)
      const activeTurnId = accepted?.turnId ?? this.store.listTurns(id, { limit: 1 })[0]?.turn.id
      if (!activeTurnId) throw new Error('This turn is no longer active')
      const route = this.nativeRoute(id, activeTurnId, operation.target)
      await route.provider.steer(route.threadId, route.turnId, operation.input)
      this.#update(operation, { status: 'completed', turnId: activeTurnId })
    })
    this.#schedule(id)
  }

  async confirmSend(id: string, clientMessageId: string): Promise<ConversationOperationSummary | null> {
    if (typeof clientMessageId !== 'string' || !ID.test(clientMessageId))
      throw new Error('Invalid conversation message ID')
    const conversation = await this.#adopt(id)
    const operation = this.store.confirmSend(conversation.id, clientMessageId)
    return operation ? toOperationSummary(operation) : null
  }

  async retry(id: string, operationId: string, clientMessageId: string): Promise<ConversationOperationSummary> {
    if (typeof clientMessageId !== 'string' || !ID.test(clientMessageId))
      throw new Error('Invalid conversation message ID')
    const original = this.store.getOperation(id, operationId)
    const provider = original && this.options.provider(original.target.provider)
    if (!provider) throw new Error('The selected agent is unavailable')
    if (this.get(id)?.summary.archived) throw new Error('Open the archived conversation before sending a message')
    const retry = this.store.retry(id, operationId, clientMessageId, this.#scope(provider))
    if (retry.original) {
      this.#publishOperation(retry.original)
      this.#publishOperation(retry.operation)
      this.#schedule(id)
    }
    return toOperationSummary(retry.operation)
  }

  async resolve(id: string, operationId: string, action: 'check' | 'discard'): Promise<void> {
    const op = this.store.getOperation(id, operationId)
    if (!op || op.status !== 'uncertain') throw new Error('This message is not awaiting verification')
    if (action !== 'check' && action !== 'discard') throw new Error('Invalid recovery action')
    await this.#run(id, () =>
      resolveUncertainOperation(this.#runtime, (latest) => this.#dispatcher.reconcile(latest), id, operationId, action),
    )
    this.#schedule(id)
  }

  async startLegacy(id: string, input: AgentInput[], options: TurnOptions): Promise<{ turnId: string }> {
    let turnId: string | undefined
    await this.#run(id, async () => {
      turnId = await startLegacyTurn(this.#runtime, id, input, options)
    })
    if (!turnId) throw new Error('The conversation service is stopping')
    return { turnId }
  }

  #schedule(id: string, delay = 0): void {
    if (this.#stopping) return
    const pending = this.#timers.get(id)
    if (pending) {
      if (delay) return
      clearTimeout(pending)
    }
    const timer = setTimeout(() => {
      this.#timers.delete(id)
      if (!this.#tasks.has(id)) {
        void this.#run(id, () => this.#dispatcher.pump(id)).catch((error) => {
          this.options.warn(error, 'Conversation queue could not be processed')
          this.#schedule(id, 4000)
        })
      } else {
        this.#schedule(id, 500)
      }
    }, delay)
    timer.unref()
    this.#timers.set(id, timer)
  }

  async #run(id: string, task: () => Promise<void>): Promise<void> {
    while (this.#tasks.has(id)) await this.#tasks.get(id)?.catch(() => {})
    if (this.#stopping) return
    const running = Promise.resolve().then(task)
    this.#tasks.set(id, running)
    try {
      await running
    } finally {
      this.#tasks.delete(id)
    }
  }

  capture(provider: AgentProvider, event: AgentEvent): boolean {
    return this.#events.capture(provider, event)
  }

  async attach(id: string): Promise<SessionSummary | undefined> {
    const conversation = this.get(id)
    if (!conversation || conversation.deleted) return
    const binding = conversation.activeBindingId && this.store.getBinding(conversation.activeBindingId)
    const provider = binding && this.options.provider(binding.provider)
    if (binding && provider && this.#scope(provider) === binding.scope && !this.#dispatch.has(id)) {
      try {
        await provider.resumeSession(binding.nativeSessionId)
      } catch (error) {
        this.options.warn(error, 'Could not subscribe to the native conversation')
      }
    }
    this.#schedule(id)
    const current = this.get(id)
    return current && !current.deleted ? displaySummary(current.summary) : undefined
  }

  nativeRoute(
    id: string,
    turnId: string,
    target?: ConversationSend['target'],
  ): { provider: AgentProvider; threadId: string; turnId: string } {
    const conversation = this.get(id)
    const turn = this.store.getTurnMeta(id, turnId)
    const binding = turn?.bindingId && this.store.getBinding(turn.bindingId)
    const provider = binding && this.options.provider(binding.provider)
    if (
      !conversation ||
      conversation.deleted ||
      !turn?.nativeTurnId ||
      !binding ||
      !provider ||
      this.#scope(provider) !== binding.scope
    ) {
      throw new SessionNotFoundError(id)
    }
    if (turn.status !== 'inProgress' || binding.id !== conversation.activeBindingId)
      throw new Error('This turn is no longer active')
    const activeModel = turn.model ?? conversation.summary.model
    if (
      target &&
      (target.provider !== binding.provider ||
        (target.model && activeModel && target.model !== activeModel) ||
        target.useDefaultModel)
    ) {
      throw new Error('The selected agent or model changed. Queue this message for its intended target.')
    }
    return { provider, threadId: binding.nativeSessionId, turnId: turn.nativeTurnId }
  }

  remove(id: string): void {
    const conversation = this.get(id)
    if (
      ACTIVE.has(conversation?.summary.status ?? 'idle') ||
      this.store.listOperations(id).some((op) => BUSY.has(op.status))
    ) {
      throw new Error('Finish the current turn before deleting the conversation')
    }
    if (conversation?.activeBindingId) this.#lastEventAt.delete(conversation.activeBindingId)
    this.store.remove(id)
    if (this.options.handoffDirectory) {
      rmSync(handoffArchivePath(this.options.handoffDirectory, id), { force: true })
    }
  }

  fork(id: string, turnId?: string): SessionSummary {
    return forkConversation(this.#runtime, id, turnId)
  }
}
