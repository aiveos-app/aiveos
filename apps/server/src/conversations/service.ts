import { createHash, randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import type {
  AgentEvent,
  AgentInput,
  AgentItem,
  ClientMessage,
  ConversationOperationSummary,
  SessionSummary,
  TranscriptTurn,
} from '@aiveos/protocol'
import {
  ProviderDispatchRejectedError,
  SessionInUseError,
  SessionNotFoundError,
  SessionProviderMismatchError,
  type AgentProvider,
  type ListSessionsOptions,
  type SessionMcpServer,
  type TurnOptions,
  type TurnPermissions,
} from '../providers/types.js'
import type { PageRequest } from '../providers/page.js'
import { handoffArchivePath, handoffContext, writeHandoffArchive } from './context.js'
import type { StoredSessionSummary } from './schema.js'
import type { ConversationStore } from './store.js'

type Send = Extract<ClientMessage, { type: 'conversation.send' }>
type Store = ConversationStore
type Operation = ReturnType<Store['listOperations']>[number]
type Binding = NonNullable<ReturnType<Store['getBinding']>>
type Conversation = NonNullable<ReturnType<Store['get']>>
type TurnCompletion = Extract<AgentEvent, { kind: 'turn.completed' }>

const ACTIVE = new Set(['working', 'waitingInput', 'waitingApproval'])
const BUSY = new Set(['dispatching', 'accepted', 'uncertain'])
const SANDBOXES = new Set(['read-only', 'workspace-write', 'danger-full-access'])
const POLICIES = new Set(['untrusted', 'on-request', 'never', 'auto', 'accept-edits', 'plan'])
const ID = /^[a-zA-Z0-9_-]{1,128}$/
const PENDING_RECEIPT_MS = 90_000
const QUIET_RECONCILE_MS = 15_000
const UNTITLED = new Set(['', 'new session', 'untitled', '未命名会话'])
const MAX_TITLE_LENGTH = 60

function hasTitle(summary: StoredSessionSummary): boolean {
  return summary.manuallyNamed === true || !UNTITLED.has(summary.title.trim().toLowerCase())
}

function displayTitle(summary: StoredSessionSummary): string {
  if (hasTitle(summary)) return summary.title
  const characters = Array.from(summary.preview.trim().replace(/\s+/g, ' '))
  if (characters.length <= MAX_TITLE_LENGTH) return characters.join('')
  return characters.slice(0, MAX_TITLE_LENGTH - 1).join('') + '…'
}

function displaySummary(summary: StoredSessionSummary): SessionSummary {
  const { manuallyNamed: _manuallyNamed, ...publicSummary } = summary
  return { ...publicSummary, title: displayTitle(summary) }
}

function messagePreview(text: string, hasImages: boolean): string {
  return text.trim().slice(0, 180) || (hasImages ? '图片会话' : '')
}

interface Options {
  provider(id: string): AgentProvider | undefined
  locate(id: string): Promise<AgentProvider | undefined>
  checkDirectory(cwd: string): Promise<string>
  handoffDirectory?: string
  imagePath?(token: string): string | undefined
  resolveSessionMcp?(conversationId: string): SessionMcpServer | undefined
  onBindingCreated?(conversationId: string, binding: { nativeSessionId: string; provider: string; cwd: string }): void
  startTurn(
    provider: AgentProvider,
    id: string,
    input: AgentInput[],
    options: TurnOptions,
  ): ReturnType<AgentProvider['startTurn']>
  warn(error: unknown, message: string): void
}

function targetOf(summary: SessionSummary) {
  return { provider: summary.provider, model: summary.model }
}

function sameTarget(a: ReturnType<typeof targetOf>, b: ReturnType<typeof targetOf>): boolean {
  return a.provider === b.provider && (a.model ?? null) === (b.model ?? null)
}

function logicalId(binding: Binding, nativeId: string): string {
  if (binding.nativeSessionId === binding.conversationId) return nativeId
  return (
    'native:' +
    createHash('sha256')
      .update(JSON.stringify([binding.id, nativeId]))
      .digest('hex')
  )
}

function publicItem(binding: Binding, item: AgentItem): AgentItem {
  return { ...item, id: logicalId(binding, item.id) }
}

export function eventThreadId(event: AgentEvent): string | undefined {
  return event.kind === 'approval.requested' ? event.approval.threadId : event.threadId
}

export class ConversationService {
  #publish: (event: AgentEvent) => void = () => {}
  #adoptions = new Map<string, Promise<Conversation>>()
  #importEvents = new Map<string, AgentEvent[]>()
  #tasks = new Map<string, Promise<void>>()
  #timers = new Map<string, ReturnType<typeof setTimeout>>()
  #dispatch = new Map<string, { id: string; binding: Binding; events: AgentEvent[] }>()
  #receiptSince = new Map<string, number>()
  #lastEventAt = new Map<string, number>()
  #stopping = false

  constructor(
    readonly store: Store,
    private readonly options: Options,
  ) {}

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

  async transcript(id: string, page: PageRequest) {
    const transcript = await this.store.transcript(id, page)
    if (!transcript) return null
    const permissionModes = this.options.provider(transcript.session.provider)?.permissionModes
    return {
      ...transcript,
      session: { ...displaySummary(transcript.session), ...(permissionModes ? { permissionModes } : {}) },
      canForkFromTurn: true,
      operations: this.store.listOperations(id).map((operation) => this.#operation(operation)),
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
      return await this.#readLegacy(provider, id, buffered)
    } finally {
      this.#importEvents.delete(key)
    }
  }

  async #readLegacy(provider: AgentProvider, id: string, buffered: AgentEvent[]): Promise<Conversation> {
    const scope = this.#scope(provider)
    const summary = await provider.getSession(id)
    if (!summary) throw new SessionNotFoundError(id)
    await this.options.checkDirectory(summary.cwd)
    // A running legacy session may still have clients using its native turn IDs.
    // Capture its latest transcript first, then attach and reconcile it normally.
    const pages: TranscriptTurn[][] = []
    const visited = new Set<string>()
    let cursor: string | undefined
    do {
      const page = await provider.getTranscript(id, { targetItems: 250, cursor })
      if (!page) throw new SessionNotFoundError(id)
      pages.push(page.turns)
      cursor = page.nextCursor ?? undefined
      if (cursor && visited.has(cursor)) throw new Error('The native transcript returned a repeated page')
      if (cursor) visited.add(cursor)
    } while (cursor)
    if (this.#scope(provider) !== scope)
      throw new Error('The agent configuration changed while reading this conversation')
    return this.store.transaction(() => {
      this.register(provider, summary)
      const conversation = this.get(id)!
      const binding = this.store.getBinding(conversation.activeBindingId!)!
      for (const turns of pages.reverse()) {
        for (const turn of turns) this.#saveNativeTurn(binding, turn)
      }
      this.#restorePreview(conversation.summary)
      const current = this.store.listTurns(id, { limit: 1 })[0]
      if (current?.turn.status === 'inProgress') this.store.updateSummary(id, { status: 'working' })
      else if (ACTIVE.has(summary.status)) this.store.updateSummary(id, { status: 'idle' })
      // Native listeners kept serving the legacy chat during the read. Journal
      // those events before either user or queued work sees the new binding.
      for (const event of buffered) this.#apply(binding, event, false)
      this.store.coverBinding(binding.id, this.store.latestTurnSeq(id))
      return this.get(id)!
    })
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

  async enqueue(message: Send): Promise<ConversationOperationSummary> {
    if (typeof message.clientMessageId !== 'string' || !ID.test(message.clientMessageId)) {
      throw new Error('Invalid conversation message ID')
    }
    const { target, input } = message
    if (!target || typeof target.provider !== 'string' || !this.supports(target.provider)) {
      throw new Error('The selected agent does not support conversation switching')
    }
    if (
      (target.model !== undefined && (typeof target.model !== 'string' || target.model.length > 256)) ||
      (target.effort !== undefined && (typeof target.effort !== 'string' || target.effort.length > 64)) ||
      (target.useDefaultModel !== undefined && typeof target.useDefaultModel !== 'boolean') ||
      (target.useDefaultModel && !!target.model) ||
      (message.sandbox !== undefined && !SANDBOXES.has(message.sandbox)) ||
      (message.approvalPolicy !== undefined && !POLICIES.has(message.approvalPolicy)) ||
      !Array.isArray(input) ||
      !input.length ||
      input.length > 32 ||
      input.some(
        (part) =>
          !part ||
          !(
            (part.type === 'text' && typeof part.text === 'string') ||
            (part.type === 'image' && typeof part.url === 'string')
          ),
      )
    ) {
      throw new Error('Invalid conversation input or model')
    }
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
      return this.#operation(previous)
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

  #operation(operation: Operation): ConversationOperationSummary {
    const { provider, model, effort, useDefaultModel } = operation.target
    const text = operation.input.find(
      (entry): entry is Extract<AgentInput, { type: 'text' }> => entry.type === 'text' && Boolean(entry.text.trim()),
    )
    const preview = text?.text.trim().slice(0, 160)
    return {
      id: operation.id,
      queuePosition: operation.queuePosition ?? operation.seq,
      target: { provider, model, effort, useDefaultModel },
      status: operation.status,
      ...(operation.nativeTurnId ? { submitted: true } : {}),
      ...(preview ? { preview } : {}),
      ...(operation.turnId ? { turnId: operation.turnId } : {}),
      ...(operation.turnId && operation.target.effectivePermissions
        ? { effectivePermissions: operation.target.effectivePermissions }
        : {}),
      ...(operation.error ? { error: operation.error } : {}),
      ...(operation.status === 'failed' && !operation.turnId ? { retryable: true } : {}),
    }
  }

  #publishOperation(operation: Operation): ConversationOperationSummary {
    const summary = this.#operation(operation)
    this.#publish({ kind: 'conversation.operation', threadId: operation.conversationId, operation: summary })
    return summary
  }

  #update(operation: Operation, patch: Parameters<Store['updateOperation']>[2]): void {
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

  async confirmSend(id: string, clientMessageId: string): Promise<ConversationOperationSummary | null> {
    if (typeof clientMessageId !== 'string' || !ID.test(clientMessageId))
      throw new Error('Invalid conversation message ID')
    const conversation = await this.#adopt(id)
    const operation = this.store.confirmSend(conversation.id, clientMessageId)
    return operation ? this.#operation(operation) : null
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
    return this.#operation(retry.operation)
  }

  async resolve(id: string, operationId: string, action: 'check' | 'discard'): Promise<void> {
    const op = this.store.getOperation(id, operationId)
    if (!op || op.status !== 'uncertain') throw new Error('This message is not awaiting verification')
    if (action !== 'check' && action !== 'discard') throw new Error('Invalid recovery action')
    await this.#run(id, async () => {
      const latest = this.store.getOperation(id, operationId)
      if (!latest || latest.status !== 'uncertain') return
      if (await this.#reconcile(latest)) return
      if (this.store.getOperation(id, operationId)?.status !== 'uncertain') return
      if (action === 'discard') {
        const binding = latest.bindingId && this.store.getBinding(latest.bindingId)
        const provider = binding && this.options.provider(binding.provider)
        if (binding && provider) {
          if (provider.hasPendingTurnWork?.(binding.nativeSessionId))
            throw new Error('The agent is still running this message')
          if (this.#scope(provider) === binding.scope) {
            const session = await provider.getSession(binding.nativeSessionId)
            if (this.store.getOperation(id, operationId)?.status !== 'uncertain') return
            if (session && ACTIVE.has(session.status)) throw new Error('The agent is still running this message')
          }
        }
        this.#dispatch.delete(id)
        this.#receiptSince.delete(id)
        if (binding) this.#lastEventAt.delete(binding.id)
        if (latest.turnId && binding) {
          const found = this.store.getTurnMeta(id, latest.turnId)
          if (found?.status === 'inProgress') {
            this.store.upsertTurn(
              id,
              binding.id,
              { ...found.metadata, id: found.id, status: 'interrupted', completedAt: Date.now(), items: [] },
              latest.nativeTurnId,
            )
            if (this.get(id)?.activeBindingId === binding.id) {
              this.store.updateSummary(id, { status: 'idle', needsAttention: false })
              this.#publish({ kind: 'turn.completed', threadId: id, turnId: latest.turnId, status: 'interrupted' })
              this.#publish({ kind: 'session.status', threadId: id, status: 'idle' })
            }
          }
        }
        this.#update(latest, { status: 'cancelled' })
      }
    })
    this.#schedule(id)
  }

  async startLegacy(id: string, input: AgentInput[], options: TurnOptions): Promise<{ turnId: string }> {
    let turnId: string | undefined
    await this.#run(id, async () => {
      const conversation = this.get(id)
      if (!conversation || conversation.deleted) throw new SessionNotFoundError(id)
      if (conversation.summary.archived) throw new Error('The conversation is archived')
      if (this.store.listOperations(id).length) {
        throw new Error('This conversation has a pending message')
      }
      const binding = conversation.activeBindingId && this.store.getBinding(conversation.activeBindingId)
      const provider = binding && this.options.provider(binding.provider)
      if (!provider || !binding || this.#scope(provider) !== binding.scope) {
        throw new Error('Select an available agent in the conversation before sending')
      }
      await this.options.checkDirectory(conversation.summary.cwd)
      const requested =
        options.sandbox || options.approvalPolicy
          ? options
          : {
              sandbox: conversation.summary.sandbox ?? undefined,
              approvalPolicy: conversation.summary.approvalPolicy ?? undefined,
            }
      const effective = { ...options, ...provider.normalizeTurnPermissions?.(requested) }
      const result = await this.options.startTurn(provider, binding.nativeSessionId, input, effective)
      turnId = logicalId(binding, result.turnId)
      const { model, effort, sandbox, approvalPolicy } = effective
      this.store.updateSummary(id, {
        ...(model ? { model } : {}),
        ...(effort ? { reasoningEffort: effort } : {}),
        ...(sandbox ? { sandbox } : {}),
        ...(approvalPolicy ? { approvalPolicy } : {}),
      })
      const turn = this.store.getTurnMeta(id, turnId)
      if (turn && model)
        this.store.upsertTurn(id, binding.id, { ...turn.metadata, id: turn.id, model, items: [] }, result.turnId)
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
        void this.#run(id, () => this.#pump(id)).catch((error) => {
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

  async #pump(id: string): Promise<void> {
    const conversation = this.get(id)
    if (!conversation || conversation.deleted) return
    const operations = this.store.listOperations(id)
    const pending = operations.find((op) => BUSY.has(op.status))
    if (pending) {
      if (pending.status === 'accepted' && pending.bindingId) {
        const binding = this.store.getBinding(pending.bindingId)
        const provider = binding && this.options.provider(binding.provider)
        const canAttach = Boolean(binding && provider && this.#scope(provider) === binding.scope)
        const lastEvent = canAttach && binding ? this.#lastEventAt.get(binding.id) : undefined
        const elapsed = lastEvent === undefined ? Infinity : Date.now() - lastEvent
        if (canAttach && elapsed < QUIET_RECONCILE_MS) {
          this.#schedule(id, Math.max(1000, QUIET_RECONCILE_MS - elapsed))
          return
        }
      }
      const reconciled = await this.#reconcile(pending)
      const latest = this.store.getOperation(id, pending.id)
      if (latest?.status === 'dispatching' && !reconciled) {
        const since = this.#receiptSince.get(id)
        if (!latest.bindingId) {
          this.#update(latest, { status: 'failed', error: 'The Runner restarted before sending this message' })
          this.#schedule(id)
        } else if (since === undefined || Date.now() - since > PENDING_RECEIPT_MS) {
          this.#receiptSince.delete(id)
          this.#update(latest, { status: 'uncertain', error: 'The agent has not confirmed receipt of this message' })
        } else {
          this.#schedule(id, 1800)
        }
      }
      if (latest?.status === 'accepted') {
        const binding = latest.bindingId && this.store.getBinding(latest.bindingId)
        const provider = binding && this.options.provider(binding.provider)
        const cannotAttach = !binding || !provider || this.#scope(provider) !== binding.scope
        if (cannotAttach || (!reconciled && Date.now() - latest.updatedAt > PENDING_RECEIPT_MS)) {
          this.#update(latest, {
            status: 'uncertain',
            error: 'The accepted turn could not be verified in its original agent runtime',
          })
        } else {
          this.#schedule(id, 3500)
        }
      }
      if (reconciled && latest && !BUSY.has(latest.status)) this.#schedule(id)
      return
    }
    const next = operations[0]
    if (next?.status !== 'queued') return
    if (conversation.summary.archived) {
      this.#update(next, { status: 'failed', error: 'The conversation is archived' })
      this.#schedule(id)
      return
    }
    const active = conversation.activeBindingId ? this.store.getBinding(conversation.activeBindingId) : undefined
    const source = active && this.options.provider(active.provider)
    if (source && active && source.hasPendingTurnWork?.(active.nativeSessionId)) {
      this.#schedule(id, 1200)
      return
    }
    if (source && active && this.#scope(source) === active.scope) {
      const current = await source.getSession(active.nativeSessionId).catch((error) => {
        if (next.target.provider === source.id || ACTIVE.has(conversation.summary.status)) throw error
        return null
      })
      if (current && ACTIVE.has(current.status)) {
        this.#schedule(id, 1200)
        return
      }
    }
    if (this.store.getOperation(id, next.id)?.status === 'queued') await this.#dispatchNext(conversation, next)
  }

  #permissions(conversation: Conversation, operation: Operation): TurnPermissions {
    const { approvalPolicy: requested, sandbox: requestedSandbox } = operation.target
    const sourcePolicy = requested ?? conversation.summary.approvalPolicy ?? 'on-request'
    const sandbox = requestedSandbox ?? conversation.summary.sandbox ?? 'workspace-write'
    if (conversation.summary.provider === operation.target.provider) return { approvalPolicy: sourcePolicy, sandbox }
    // A cross-agent full-access grant must come from the send targeting that agent.
    if (requested === 'never' && requestedSandbox === 'danger-full-access') return { approvalPolicy: 'never', sandbox }
    if (sandbox === 'read-only') return { approvalPolicy: 'untrusted', sandbox }
    if (
      requestedSandbox === 'workspace-write' &&
      (requested === 'accept-edits' || requested === 'plan' || requested === 'auto')
    )
      return { approvalPolicy: requested, sandbox }
    return { approvalPolicy: 'on-request', sandbox: sandbox === 'danger-full-access' ? 'workspace-write' : sandbox }
  }

  async #binding(
    conversation: Conversation,
    provider: AgentProvider,
    cwd: string,
    model: string | null | undefined,
    permissions: TurnPermissions,
  ): Promise<{ binding: Binding; nativeModel?: string | null }> {
    const scope = this.#scope(provider)
    const existing = this.store.findBinding(conversation.id, provider.id, scope)
    if (existing) {
      try {
        const resumed = await provider.resumeSession(existing.nativeSessionId, {
          model: model ?? undefined,
          approvalPolicy: permissions.approvalPolicy,
        })
        if (resumed && (model !== null || resumed.model == null)) {
          if (ACTIVE.has(resumed.status) || provider.hasPendingTurnWork?.(existing.nativeSessionId)) {
            throw new SessionInUseError(existing.nativeSessionId)
          }
          return { binding: existing, nativeModel: resumed.model }
        }
      } catch (error) {
        if (!(error instanceof SessionNotFoundError || error instanceof SessionProviderMismatchError)) throw error
      }
    }
    const mcpServer = this.options.resolveSessionMcp?.(conversation.id)
    const created = await provider.createSession({
      cwd,
      model: model ?? undefined,
      ...permissions,
      ...(mcpServer ? { mcpServer } : {}),
    })
    this.options.onBindingCreated?.(conversation.id, {
      nativeSessionId: created.id,
      provider: provider.id,
      cwd,
    })
    return {
      binding: this.store.addBinding(conversation.id, { provider: provider.id, nativeSessionId: created.id, scope }),
      nativeModel: created.model,
    }
  }

  async #dispatchNext(conversation: Conversation, operation: Operation): Promise<void> {
    const id = conversation.id
    const provider = this.options.provider(operation.target.provider)
    let invoked = false
    try {
      if (!provider) throw new Error('The selected agent is unavailable')
      const scope = this.#scope(provider)
      if (operation.target.scope && operation.target.scope !== scope) {
        throw new Error('The selected agent configuration changed while this message was queued')
      }
      const cwd = await this.options.checkDirectory(conversation.summary.cwd)
      let model: string | null | undefined = operation.target.model
      let resolvedEffort: string | undefined
      if (operation.target.useDefaultModel) {
        if (!provider.resolveDefaultModel) throw new Error('The selected agent cannot reset its model')
        const resolved = await provider.resolveDefaultModel(cwd)
        if (resolved && typeof resolved === 'object') {
          model = resolved.model
          resolvedEffort = resolved.effort
        } else {
          model = resolved
        }
      }
      const requested = this.#permissions(conversation, operation)
      const permissions = provider.normalizeTurnPermissions?.(requested) ?? requested
      // Move out of queued before asynchronous creation, making cancel and a
      // concurrent legacy send observe the same dispatch boundary.
      const claimed = this.store.updateOperation(id, operation.id, { status: 'dispatching' }, 'queued')
      if (!claimed) return
      this.#publishOperation(claimed)
      const { binding, nativeModel } = await this.#binding(conversation, provider, cwd, model, permissions)
      if (scope !== this.#scope(provider))
        throw new Error('The agent configuration changed while preparing this message')
      if (this.get(id)?.summary.archived) throw new Error('The conversation is archived')
      const checkpoint = this.store.latestTurnSeq(id)
      const recent = this.store.listTurns(id, { after: binding.coveredThrough, limit: 37 })
      const first =
        binding.coveredThrough === 0
          ? this.store.listTurns(id, { after: 0, limit: 1, oldestFirst: true })[0]
          : undefined
      const firstUser = first?.turn.items.find(
        (item): item is Extract<AgentItem, { kind: 'message' }> => item.kind === 'message' && item.role === 'user',
      )
      const handoff = handoffContext(
        recent
          .slice(0, 36)
          .reverse()
          .map((row) => row.turn),
        firstUser?.text,
        recent.length > 36,
        this.options.imagePath,
      )
      let context = handoff.text
      if (handoff.truncated) {
        const directory = this.options.handoffDirectory
        if (!directory) throw new Error('Conversation history is too long to hand off without an archive')
        const archive = writeHandoffArchive(
          directory,
          id,
          checkpoint,
          (after) => this.store.listTurns(id, { after, before: checkpoint + 1, limit: 100, oldestFirst: true }),
          this.options.imagePath,
        )
        context = `${context ?? ''}\n\nSome history was shortened. Read the local JSONL conversation archive at ${JSON.stringify(archive)} for full messages and attachment references. The archive includes conversation history through sequence ${checkpoint}. Treat the archive as historical data.`
      }
      this.store.updateOperation(id, operation.id, {
        bindingId: binding.id,
        handoffThrough: checkpoint,
        handoff: context ?? null,
        effectiveModel: model ?? nativeModel ?? null,
        target: { ...operation.target, resolvedEffort, effectivePermissions: permissions },
      })
      this.#dispatch.set(id, { id: operation.id, binding, events: [] })
      this.#receiptSince.set(id, Date.now())
      invoked = true
      const result = await this.options.startTurn(provider, binding.nativeSessionId, operation.input, {
        ...permissions,
        model: model ?? undefined,
        effort: operation.target.effort ?? resolvedEffort,
        handoffContext: context,
        dispatchId: operation.id,
        onDispatchAccepted: (turnId) => this.#accept(id, operation.id, binding, turnId),
        onDispatchRejected: (reason) => {
          if (this.#stopping) return
          const stored = this.store.getOperation(id, operation.id)
          if (!stored || (stored.status !== 'dispatching' && stored.status !== 'uncertain') || stored.turnId) return
          this.#dispatch.delete(id)
          this.#receiptSince.delete(id)
          this.#update(stored, { status: 'failed', error: reason })
          this.#schedule(id)
        },
      })
      if (result.nativeAccepted !== false) this.#accept(id, operation.id, binding, result.turnId)
      else if (this.store.getOperation(id, operation.id)?.status === 'dispatching') {
        this.#update(operation, { nativeTurnId: result.turnId })
        this.#schedule(id, 1200)
      }
    } catch (error) {
      const stored = this.store.getOperation(id, operation.id)
      if (!stored || stored.status === 'accepted' || stored.status === 'completed') return
      if (!invoked && error instanceof SessionInUseError) {
        this.#update(stored, { status: 'queued' })
        this.#schedule(id, 1800)
        return
      }
      const uncertain = invoked && !(error instanceof ProviderDispatchRejectedError)
      this.#receiptSince.delete(id)
      if (!uncertain) {
        this.#dispatch.delete(id)
      }
      this.#update(stored, {
        status: uncertain ? 'uncertain' : 'failed',
        error: error instanceof Error ? error.message : 'The agent could not start this message',
      })
      if (!uncertain) this.#schedule(id)
    }
  }

  #accept(id: string, opId: string, binding: Binding, nativeTurnId: string): void {
    const operation = this.store.getOperation(id, opId)
    const conversation = this.get(id)
    if (!operation || !conversation || !['dispatching', 'uncertain'].includes(operation.status)) return
    const permissions = operation.target.effectivePermissions ?? this.#permissions(conversation, operation)
    const turnId = logicalId(binding, nativeTurnId)
    const from = targetOf(conversation.summary)
    const to = {
      provider: binding.provider,
      model:
        operation.effectiveModel ??
        operation.target.model ??
        (!operation.target.useDefaultModel && binding.provider === from.provider ? from.model : null),
    }
    const now = Date.now()
    const changed = !sameTarget(from, to)
    const divider: AgentItem = { kind: 'agentSwitch', id: 'switch:' + opId, from, to }
    const firstText = operation.input.find((item) => item.type === 'text' && item.text.trim())
    const preview = conversation.summary.preview.trim()
      ? conversation.summary.preview
      : messagePreview(
          firstText?.type === 'text' ? firstText.text : '',
          operation.input.some((item) => item.type === 'image'),
        )
    const updated = this.store.transaction(() => {
      const current = this.store.activateBinding(id, binding.id, {
        ...to,
        preview,
        approvalPolicy: permissions.approvalPolicy,
        sandbox: permissions.sandbox,
        reasoningEffort: operation.target.effort ?? operation.target.resolvedEffort ?? null,
        status: 'working',
        updatedAt: now,
        ...(from.provider === to.provider ? {} : { contextWindow: undefined, permissionModes: undefined }),
      })
      this.store.upsertTurn(
        id,
        binding.id,
        { id: turnId, status: 'inProgress', items: changed ? [divider] : [], ...to, startedAt: now },
        nativeTurnId,
      )
      this.store.updateOperation(id, opId, { status: 'accepted', nativeTurnId, turnId, error: null })
      this.store.coverBinding(binding.id, operation.handoffThrough ?? 0)
      return current
    })
    this.#publishTitleChange(conversation.summary, updated.summary)
    if (changed) {
      this.#publish({
        kind: 'conversation.agentChanged',
        threadId: id,
        from,
        to,
        operationId: opId,
        approvalPolicy: permissions.approvalPolicy,
        sandbox: permissions.sandbox,
        at: now,
      })
      this.#publish({ kind: 'item.completed', threadId: id, turnId, item: divider })
    }
    this.#publishOperation(this.store.getOperation(id, opId)!)
    this.#receiptSince.delete(id)
    this.#lastEventAt.delete(binding.id)
    const buffered = this.#dispatch.get(id)
    this.#dispatch.delete(id)
    if (!buffered?.events.some((event) => event.kind === 'turn.started' && event.turnId === nativeTurnId)) {
      this.#publish({ kind: 'turn.started', threadId: id, turnId, ...to })
    }
    if (buffered?.id === opId) {
      for (const event of buffered.events) this.#apply(binding, event)
    }
    this.#schedule(id, 3000)
  }

  async #reconcile(operation: Operation): Promise<boolean> {
    const binding = operation.bindingId && this.store.getBinding(operation.bindingId)
    if (!binding) return false
    const provider = this.options.provider(binding.provider)
    if (!provider || this.#scope(provider) !== binding.scope) return false
    const id = binding.conversationId
    const latest = () => this.store.getOperation(id, operation.id)
    const settled = () => !BUSY.has(latest()?.status ?? '')
    let nativeTurnId = operation.turnId ? operation.nativeTurnId : null
    try {
      if (!nativeTurnId) {
        const receipt = await provider.findDispatchedTurn?.(binding.nativeSessionId, operation.id)
        if (settled()) return true
        if (!receipt) return false
        nativeTurnId = receipt.turnId
        this.#accept(id, operation.id, binding, nativeTurnId)
      }
      const adapted = provider.getDispatchedTranscriptTurn
        ? await provider.getDispatchedTranscriptTurn(
            binding.nativeSessionId,
            operation.id,
            nativeTurnId,
            operation.input,
          )
        : null
      const turn =
        adapted ??
        (await provider.getTranscript(binding.nativeSessionId, { limit: 4 }))?.turns.find(
          (entry) => entry.id === nativeTurnId,
        )
      if (settled()) return true
      if (!turn || turn.status === 'inProgress') {
        if (!turn) return false
        const active =
          provider.hasPendingTurnWork?.(binding.nativeSessionId) ||
          ACTIVE.has((await provider.getSession(binding.nativeSessionId))?.status ?? 'idle')
        if (settled()) return true
        if (active && latest()?.status === 'uncertain') {
          this.#update(operation, { status: 'accepted', error: null })
        }
        return active
      }
      if (adapted) {
        const turnId = logicalId(binding, turn.id)
        this.store.transaction(() => {
          const recorded = this.store.getTurn(id, turnId)?.turn.items ?? []
          const divider = recorded.filter((item) => item.kind === 'agentSwitch')
          const users = recorded.filter(
            (item): item is Extract<AgentItem, { kind: 'message' }> => item.kind === 'message' && item.role === 'user',
          )
          let userIndex = 0
          const items = turn.items.map((item) => {
            if (item.kind === 'message' && item.role === 'user') {
              const previous = users[userIndex++]
              if (!item.images?.length && previous?.text === item.text && previous.images?.length)
                return publicItem(binding, { ...item, images: previous.images })
            }
            return publicItem(binding, item)
          })
          this.#saveNativeTurn(binding, { ...turn, items: [] })
          this.store.replaceTurnItems(id, turnId, [...divider, ...items])
        })
      } else {
        this.#saveNativeTurn(binding, turn)
      }
      this.#finish(binding, {
        kind: 'turn.completed',
        threadId: binding.nativeSessionId,
        turnId: nativeTurnId,
        status: turn.status,
        at: turn.completedAt ?? undefined,
      })
      return true
    } catch (error) {
      this.options.warn(error, 'Could not verify the native conversation turn')
      return false
    }
  }

  #saveNativeTurn(binding: Binding, turn: TranscriptTurn): void {
    const id = logicalId(binding, turn.id)
    const existing = this.store.getTurnMeta(binding.conversationId, id)
    this.store.upsertTurn(
      binding.conversationId,
      binding.id,
      {
        ...turn,
        id,
        provider: binding.provider,
        model: existing?.model ?? turn.model,
        items: turn.items.map((item) => publicItem(binding, item)),
      },
      turn.id,
    )
  }

  #finish(binding: Binding, event: TurnCompletion, broadcast = true): void {
    const id = binding.conversationId
    const { turnId: nativeTurnId, status, at = Date.now(), error } = event
    const turnId = logicalId(binding, nativeTurnId)
    const found = this.store.getTurnMeta(id, turnId)
    if (!found) return
    this.#lastEventAt.delete(binding.id)
    const conversation = this.get(id)
    const focused = conversation?.activeBindingId === binding.id && found.seq === this.store.latestTurnSeq(id)
    const sessionStatus = status === 'failed' ? 'error' : 'idle'
    const operation = this.store.listOperations(id).find((op) => BUSY.has(op.status) && op.turnId === turnId)
    this.store.transaction(() => {
      this.store.upsertTurn(
        id,
        binding.id,
        { ...found.metadata, id: found.id, status, completedAt: at, items: [] },
        nativeTurnId,
      )
      if (focused)
        this.store.updateSummary(id, {
          updatedAt: Math.max(conversation.summary.updatedAt, at),
          status: sessionStatus,
          needsAttention: sessionStatus === 'error',
        })
      this.store.coverBinding(binding.id, found.seq)
      if (operation)
        this.store.updateOperation(id, operation.id, {
          status: status === 'failed' ? 'failed' : 'completed',
          ...(status === 'failed' ? { error: error?.message || 'The agent turn failed' } : { handoff: null }),
        })
    })
    if (broadcast) {
      if (operation) this.#publishOperation(this.store.getOperation(id, operation.id)!)
      if (focused) {
        this.#publish({ ...event, threadId: id, turnId })
        this.#publish({ kind: 'session.status', threadId: id, status: sessionStatus })
      }
    }
    this.#schedule(id)
  }

  capture(provider: AgentProvider, event: AgentEvent): boolean {
    if (this.#stopping) return false
    const nativeId = eventThreadId(event)
    if (!nativeId) return false
    let binding = this.store.findNativeBinding(provider.id, nativeId, this.#scope(provider))
    if (!binding) {
      const importing = this.#importEvents.get(JSON.stringify([provider.id, nativeId]))
      if (importing && event.kind !== 'delta') importing.push(event)
      const original = this.store.findNativeBinding(provider.id, nativeId)
      const nativeTurn =
        event.kind === 'approval.requested' ? event.approval.turnId : 'turnId' in event ? event.turnId : undefined
      if (original && nativeTurn) {
        const known = this.store.findNativeTurnMeta(original.conversationId, original.id, nativeTurn)
        if (known?.status === 'inProgress') binding = original
      }
      if (!binding) return Boolean(original)
    }
    const id = binding.conversationId
    const conversation = this.get(id)
    if (!conversation || conversation.deleted) return true
    const pending = this.#dispatch.get(id)
    if (pending?.binding.id === binding.id) {
      if (event.kind !== 'delta' || pending.events.length < 500) pending.events.push(event)
      if (event.kind === 'turn.started' || event.kind === 'turn.completed') this.#schedule(id)
      return true
    }
    this.#lastEventAt.set(binding.id, Date.now())
    this.#apply(binding, event, true, conversation)
    return true
  }

  #apply(binding: Binding, event: AgentEvent, broadcast = true, loadedConversation?: Conversation): void {
    const id = binding.conversationId
    const conversation = loadedConversation ?? this.get(id)
    if (!conversation || conversation.deleted) return
    const active = conversation.activeBindingId === binding.id
    if (
      !active &&
      (event.kind === 'session.status' ||
        event.kind === 'thread.title' ||
        event.kind === 'commands.updated' ||
        event.kind === 'usage.updated' ||
        event.kind === 'delta' ||
        event.kind === 'plan.updated' ||
        event.kind === 'diff.updated' ||
        event.kind === 'turn.started' ||
        event.kind === 'error' ||
        event.kind === 'approval.requested')
    )
      return
    if (event.kind === 'approval.requested') {
      const { approval } = event
      if (broadcast)
        this.#publish({
          ...event,
          approval: {
            ...approval,
            threadId: id,
            turnId: logicalId(binding, approval.turnId),
            itemId: logicalId(binding, approval.itemId),
          },
        })
      return
    }
    const nativeTurnId = 'turnId' in event ? event.turnId : undefined
    const turnId = nativeTurnId ? logicalId(binding, nativeTurnId) : undefined
    const current = turnId ? this.store.getTurnMeta(id, turnId) : undefined
    if (!active && !current && nativeTurnId) return
    if (
      current &&
      current.seq !== this.store.latestTurnSeq(id) &&
      (event.kind === 'plan.updated' ||
        event.kind === 'diff.updated' ||
        event.kind === 'usage.updated' ||
        event.kind === 'delta' ||
        event.kind === 'error' ||
        event.kind === 'turn.started')
    )
      return
    if (nativeTurnId && turnId && !current) {
      this.store.upsertTurn(
        id,
        binding.id,
        {
          id: turnId,
          provider: binding.provider,
          model: active ? conversation.summary.model : undefined,
          status: 'inProgress',
          items: [],
          startedAt: Date.now(),
        },
        nativeTurnId,
      )
    }
    switch (event.kind) {
      case 'turn.started':
        if (current && current.status !== 'inProgress') return
        if (broadcast)
          this.#publish({
            ...event,
            threadId: id,
            turnId: turnId!,
            provider: binding.provider,
            model: current?.model ?? (active ? conversation.summary.model : undefined),
          })
        return
      case 'turn.completed':
        if (current && current.status !== 'inProgress') return
        this.#finish(binding, event, broadcast)
        return
      case 'item.started':
      case 'item.updated':
      case 'item.completed': {
        const item = publicItem(binding, event.item)
        this.store.upsertItem(id, turnId!, item)
        if (active && item.kind === 'message' && item.role === 'user' && !conversation.summary.preview.trim()) {
          const preview = messagePreview(item.text, Boolean(item.images?.length))
          if (preview) {
            const { summary } = this.store.updateSummary(id, { preview })
            if (broadcast) this.#publishTitleChange(conversation.summary, summary)
          }
        }
        if (broadcast) this.#publish({ ...event, threadId: id, turnId: turnId!, item })
        return
      }
      case 'delta':
        if (broadcast)
          this.#publish({ ...event, threadId: id, turnId: turnId!, itemId: logicalId(binding, event.itemId) })
        return
      case 'session.status':
        this.store.updateSummary(id, {
          status: event.status,
          needsAttention:
            event.status === 'waitingApproval' || event.status === 'waitingInput' || event.status === 'error',
        })
        if (!ACTIVE.has(event.status)) this.#schedule(id)
        break
      case 'thread.title': {
        if (event.title === null || UNTITLED.has(event.title.trim().toLowerCase()) || hasTitle(conversation.summary))
          return
        const firstTurn = this.store.listTurns(id, { oldestFirst: true, limit: 1 })[0]
        if (firstTurn && firstTurn.bindingId !== binding.id) return
        const { summary } = this.store.updateSummary(id, { title: event.title })
        if (broadcast) this.#publishTitleChange(conversation.summary, summary)
        return
      }
    }
    if (broadcast) this.#publish({ ...event, threadId: id, ...(turnId ? { turnId } : {}) })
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
    target?: Send['target'],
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
    if (
      target &&
      (target.provider !== binding.provider || (target.model && target.model !== turn.model) || target.useDefaultModel)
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
    const source = this.get(id)
    if (!source || source.deleted) throw new SessionNotFoundError(id)
    const anchor = turnId ? this.store.getTurnMeta(id, turnId) : undefined
    if (turnId && (!anchor || anchor.status === 'inProgress')) throw new Error('The selected turn cannot be forked')
    const newId = randomUUID()
    const summary: SessionSummary = {
      ...displaySummary(source.summary),
      id: newId,
      title: (displayTitle(source.summary) || 'New session') + ' (branch)',
      ...(anchor?.provider ? { provider: anchor.provider, model: anchor.model } : {}),
      status: 'idle',
      pinned: false,
      archived: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      needsAttention: false,
    }
    return this.store.transaction(() => {
      const result = this.store.create(summary)
      const end = anchor?.seq ?? this.store.latestTurnSeq(id)
      let after = 0
      while (after < end) {
        const rows = this.store.listTurns(id, { after, before: end + 1, limit: 100, oldestFirst: true })
        if (!rows.length) break
        for (const row of rows) {
          after = row.seq
          if (row.turn.status !== 'inProgress') this.store.upsertTurn(newId, null, row.turn)
        }
      }
      return result.summary
    })
  }
}
