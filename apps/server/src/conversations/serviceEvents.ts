import type { AgentEvent, TranscriptTurn } from '@aiveos/protocol'
import { SessionNotFoundError, type AgentProvider } from '../providers/types.js'
import {
  ACTIVE,
  BUSY,
  eventThreadId,
  hasTitle,
  logicalId,
  messagePreview,
  publicItem,
  UNTITLED,
  type Binding,
  type Conversation,
  type ServiceRuntime,
  type TurnCompletion,
} from './serviceHelpers.js'

export class ConversationEventProcessor {
  constructor(private readonly rt: ServiceRuntime) {}

  async readLegacy(provider: AgentProvider, id: string, buffered: AgentEvent[]): Promise<Conversation> {
    const scope = this.rt.scope(provider)
    const summary = await provider.getSession(id)
    if (!summary) throw new SessionNotFoundError(id)
    await this.rt.options.checkDirectory(summary.cwd)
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
    if (this.rt.scope(provider) !== scope)
      throw new Error('The agent configuration changed while reading this conversation')
    return this.rt.store.transaction(() => {
      this.rt.register(provider, summary)
      const conversation = this.rt.get(id)!
      const binding = this.rt.store.getBinding(conversation.activeBindingId!)!
      for (const turns of pages.reverse()) {
        for (const turn of turns) this.saveNativeTurn(binding, turn)
      }
      this.rt.restorePreview(conversation.summary)
      const current = this.rt.store.listTurns(id, { limit: 1 })[0]
      if (current?.turn.status === 'inProgress') this.rt.store.updateSummary(id, { status: 'working' })
      else if (ACTIVE.has(summary.status)) this.rt.store.updateSummary(id, { status: 'idle' })
      // Native listeners kept serving the legacy chat during the read. Journal
      // those events before either user or queued work sees the new binding.
      for (const event of buffered) this.apply(binding, event, false)
      this.rt.store.coverBinding(binding.id, this.rt.store.latestTurnSeq(id))
      return this.rt.get(id)!
    })
  }

  saveNativeTurn(binding: Binding, turn: TranscriptTurn): void {
    const id = logicalId(binding, turn.id)
    const existing = this.rt.store.getTurnMeta(binding.conversationId, id)
    this.rt.store.upsertTurn(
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

  finish(binding: Binding, event: TurnCompletion, broadcast = true): void {
    const id = binding.conversationId
    const { turnId: nativeTurnId, status, at = Date.now(), error } = event
    const turnId = logicalId(binding, nativeTurnId)
    const found = this.rt.store.getTurnMeta(id, turnId)
    if (!found) return
    this.rt.lastEventAt.delete(binding.id)
    const conversation = this.rt.get(id)
    const focused = conversation?.activeBindingId === binding.id && found.seq === this.rt.store.latestTurnSeq(id)
    const sessionStatus = status === 'failed' ? 'error' : 'idle'
    const operation = this.rt.store.listOperations(id).find((op) => BUSY.has(op.status) && op.turnId === turnId)
    this.rt.store.transaction(() => {
      this.rt.store.upsertTurn(
        id,
        binding.id,
        { ...found.metadata, id: found.id, status, completedAt: at, items: [] },
        nativeTurnId,
      )
      if (focused)
        this.rt.store.updateSummary(id, {
          updatedAt: Math.max(conversation.summary.updatedAt, at),
          status: sessionStatus,
          needsAttention: sessionStatus === 'error',
        })
      this.rt.store.coverBinding(binding.id, found.seq)
      if (operation)
        this.rt.store.updateOperation(id, operation.id, {
          status: status === 'failed' ? 'failed' : 'completed',
          ...(status === 'failed' ? { error: error?.message || 'The agent turn failed' } : { handoff: null }),
        })
    })
    if (broadcast) {
      if (operation) this.rt.publishOperation(this.rt.store.getOperation(id, operation.id)!)
      if (focused) {
        this.rt.publish({ ...event, threadId: id, turnId })
        this.rt.publish({ kind: 'session.status', threadId: id, status: sessionStatus })
      }
    }
    this.rt.schedule(id)
  }

  capture(provider: AgentProvider, event: AgentEvent): boolean {
    if (this.rt.isStopping()) return false
    const nativeId = eventThreadId(event)
    if (!nativeId) return false
    let binding = this.rt.store.findNativeBinding(provider.id, nativeId, this.rt.scope(provider))
    if (!binding) {
      const importing = this.rt.importEvents.get(JSON.stringify([provider.id, nativeId]))
      if (importing && event.kind !== 'delta') importing.push(event)
      const original = this.rt.store.findNativeBinding(provider.id, nativeId)
      const nativeTurn =
        event.kind === 'approval.requested' ? event.approval.turnId : 'turnId' in event ? event.turnId : undefined
      if (original && nativeTurn) {
        const known = this.rt.store.findNativeTurnMeta(original.conversationId, original.id, nativeTurn)
        if (known?.status === 'inProgress') binding = original
      }
      if (!binding) return Boolean(original)
    }
    const id = binding.conversationId
    const conversation = this.rt.get(id)
    if (!conversation || conversation.deleted) return true
    const pending = this.rt.dispatch.get(id)
    if (pending?.binding.id === binding.id) {
      if (event.kind !== 'delta' || pending.events.length < 500) pending.events.push(event)
      if (event.kind === 'turn.started' || event.kind === 'turn.completed') this.rt.schedule(id)
      return true
    }
    this.rt.lastEventAt.set(binding.id, Date.now())
    this.apply(binding, event, true, conversation)
    return true
  }

  apply(binding: Binding, event: AgentEvent, broadcast = true, loadedConversation?: Conversation): void {
    const id = binding.conversationId
    const conversation = loadedConversation ?? this.rt.get(id)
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
        this.rt.publish({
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
    const current = turnId ? this.rt.store.getTurnMeta(id, turnId) : undefined
    if (!active && !current && nativeTurnId) return
    if (
      current &&
      current.seq !== this.rt.store.latestTurnSeq(id) &&
      (event.kind === 'plan.updated' ||
        event.kind === 'diff.updated' ||
        event.kind === 'usage.updated' ||
        event.kind === 'delta' ||
        event.kind === 'error' ||
        event.kind === 'turn.started')
    )
      return
    if (nativeTurnId && turnId && !current) {
      this.rt.store.upsertTurn(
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
          this.rt.publish({
            ...event,
            threadId: id,
            turnId: turnId!,
            provider: binding.provider,
            model: current?.model ?? (active ? conversation.summary.model : undefined),
          })
        return
      case 'turn.completed':
        if (current && current.status !== 'inProgress') return
        this.finish(binding, event, broadcast)
        return
      case 'item.started':
      case 'item.updated':
      case 'item.completed': {
        const item = publicItem(binding, event.item)
        this.rt.store.upsertItem(id, turnId!, item)
        if (active && item.kind === 'message' && item.role === 'user' && !conversation.summary.preview.trim()) {
          const preview = messagePreview(item.text, Boolean(item.images?.length))
          if (preview) {
            const { summary } = this.rt.store.updateSummary(id, { preview })
            if (broadcast) this.rt.publishTitleChange(conversation.summary, summary)
          }
        }
        if (broadcast) this.rt.publish({ ...event, threadId: id, turnId: turnId!, item })
        return
      }
      case 'delta':
        if (broadcast)
          this.rt.publish({ ...event, threadId: id, turnId: turnId!, itemId: logicalId(binding, event.itemId) })
        return
      case 'session.status':
        this.rt.store.updateSummary(id, {
          status: event.status,
          needsAttention:
            event.status === 'waitingApproval' || event.status === 'waitingInput' || event.status === 'error',
        })
        if (!ACTIVE.has(event.status)) this.rt.schedule(id)
        break
      case 'thread.title': {
        if (event.title === null || UNTITLED.has(event.title.trim().toLowerCase()) || hasTitle(conversation.summary))
          return
        const firstTurn = this.rt.store.listTurns(id, { oldestFirst: true, limit: 1 })[0]
        if (firstTurn && firstTurn.bindingId !== binding.id) return
        const { summary } = this.rt.store.updateSummary(id, { title: event.title })
        if (broadcast) this.rt.publishTitleChange(conversation.summary, summary)
        return
      }
    }
    if (broadcast) this.rt.publish({ ...event, threadId: id, ...(turnId ? { turnId } : {}) })
  }
}
