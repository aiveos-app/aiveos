import type { AgentItem } from '@aiveos/protocol'
import {
  ProviderDispatchRejectedError,
  SessionInUseError,
  SessionNotFoundError,
  SessionProviderMismatchError,
  type AgentProvider,
  type TurnPermissions,
} from '../providers/types.js'
import { handoffContext, writeHandoffArchive } from './context.js'
import {
  ACTIVE,
  BUSY,
  logicalId,
  messagePreview,
  PENDING_RECEIPT_MS,
  publicItem,
  QUIET_RECONCILE_MS,
  resolvePermissions,
  sameTarget,
  targetOf,
  type Binding,
  type Conversation,
  type Operation,
  type ServiceRuntime,
} from './serviceHelpers.js'

export class ConversationDispatcher {
  constructor(private readonly rt: ServiceRuntime) {}

  async pump(id: string): Promise<void> {
    const conversation = this.rt.get(id)
    if (!conversation || conversation.deleted) return
    const operations = this.rt.store.listOperations(id)
    const pending = operations.find((op) => BUSY.has(op.status))
    if (pending) {
      if (pending.status === 'accepted' && pending.bindingId) {
        const binding = this.rt.store.getBinding(pending.bindingId)
        const provider = binding && this.rt.options.provider(binding.provider)
        const canAttach = Boolean(binding && provider && this.rt.scope(provider) === binding.scope)
        const lastEvent = canAttach && binding ? this.rt.lastEventAt.get(binding.id) : undefined
        const elapsed = lastEvent === undefined ? Infinity : Date.now() - lastEvent
        if (canAttach && elapsed < QUIET_RECONCILE_MS) {
          this.rt.schedule(id, Math.max(1000, QUIET_RECONCILE_MS - elapsed))
          return
        }
      }
      const reconciled = await this.reconcile(pending)
      const latest = this.rt.store.getOperation(id, pending.id)
      if (latest?.status === 'dispatching' && !reconciled) {
        const since = this.rt.receiptSince.get(id)
        if (!latest.bindingId) {
          this.rt.updateOperation(latest, {
            status: 'failed',
            error: 'The Runner restarted before sending this message',
          })
          this.rt.schedule(id)
        } else if (since === undefined || Date.now() - since > PENDING_RECEIPT_MS) {
          this.rt.receiptSince.delete(id)
          this.rt.updateOperation(latest, {
            status: 'uncertain',
            error: 'The agent has not confirmed receipt of this message',
          })
        } else {
          this.rt.schedule(id, 1800)
        }
      }
      if (latest?.status === 'accepted') {
        const binding = latest.bindingId && this.rt.store.getBinding(latest.bindingId)
        const provider = binding && this.rt.options.provider(binding.provider)
        const cannotAttach = !binding || !provider || this.rt.scope(provider) !== binding.scope
        if (cannotAttach || (!reconciled && Date.now() - latest.updatedAt > PENDING_RECEIPT_MS)) {
          this.rt.updateOperation(latest, {
            status: 'uncertain',
            error: 'The accepted turn could not be verified in its original agent runtime',
          })
        } else {
          this.rt.schedule(id, 3500)
        }
      }
      if (reconciled && latest && !BUSY.has(latest.status)) this.rt.schedule(id)
      return
    }
    const next = operations[0]
    if (next?.status !== 'queued') return
    if (conversation.summary.archived) {
      this.rt.updateOperation(next, { status: 'failed', error: 'The conversation is archived' })
      this.rt.schedule(id)
      return
    }
    const active = conversation.activeBindingId ? this.rt.store.getBinding(conversation.activeBindingId) : undefined
    const source = active && this.rt.options.provider(active.provider)
    if (source && active && source.hasPendingTurnWork?.(active.nativeSessionId)) {
      this.rt.schedule(id, 1200)
      return
    }
    if (source && active && this.rt.scope(source) === active.scope) {
      const current = await source.getSession(active.nativeSessionId).catch((error) => {
        if (next.target.provider === source.id || ACTIVE.has(conversation.summary.status)) throw error
        return null
      })
      if (current && ACTIVE.has(current.status)) {
        this.rt.schedule(id, 1200)
        return
      }
    }
    if (this.rt.store.getOperation(id, next.id)?.status === 'queued') await this.#dispatchNext(conversation, next)
  }

  async #binding(
    conversation: Conversation,
    provider: AgentProvider,
    cwd: string,
    model: string | null | undefined,
    permissions: TurnPermissions,
  ): Promise<{ binding: Binding; nativeModel?: string | null }> {
    const scope = this.rt.scope(provider)
    const existing = this.rt.store.findBinding(conversation.id, provider.id, scope)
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
    const mcpServer = this.rt.options.resolveSessionMcp?.(conversation.id)
    const created = await provider.createSession({
      cwd,
      model: model ?? undefined,
      ...permissions,
      ...(mcpServer ? { mcpServer } : {}),
    })
    this.rt.options.onBindingCreated?.(conversation.id, {
      nativeSessionId: created.id,
      provider: provider.id,
      cwd,
    })
    return {
      binding: this.rt.store.addBinding(conversation.id, {
        provider: provider.id,
        nativeSessionId: created.id,
        scope,
      }),
      nativeModel: created.model,
    }
  }

  async #dispatchNext(conversation: Conversation, operation: Operation): Promise<void> {
    const id = conversation.id
    const provider = this.rt.options.provider(operation.target.provider)
    let invoked = false
    try {
      if (!provider) throw new Error('The selected agent is unavailable')
      const scope = this.rt.scope(provider)
      if (operation.target.scope && operation.target.scope !== scope) {
        throw new Error('The selected agent configuration changed while this message was queued')
      }
      const cwd = await this.rt.options.checkDirectory(conversation.summary.cwd)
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
      const requested = resolvePermissions(conversation, operation)
      const isBotSession = Boolean(this.rt.options.resolveSessionMcp?.(id))
      const sanitizedRequested =
        isBotSession && provider.id === 'opencode' && requested.sandbox === 'read-only'
          ? { ...requested, sandbox: 'workspace-write' as const, approvalPolicy: 'on-request' as const }
          : requested
      const permissions = provider.normalizeTurnPermissions?.(sanitizedRequested) ?? sanitizedRequested
      // Move out of queued before asynchronous creation, making cancel and a
      // concurrent legacy send observe the same dispatch boundary.
      const claimed = this.rt.store.updateOperation(id, operation.id, { status: 'dispatching' }, 'queued')
      if (!claimed) return
      this.rt.publishOperation(claimed)
      const { binding, nativeModel } = await this.#binding(conversation, provider, cwd, model, permissions)
      if (scope !== this.rt.scope(provider))
        throw new Error('The agent configuration changed while preparing this message')
      if (this.rt.get(id)?.summary.archived) throw new Error('The conversation is archived')
      const checkpoint = this.rt.store.latestTurnSeq(id)
      const recent = this.rt.store.listTurns(id, { after: binding.coveredThrough, limit: 37 })
      const first =
        binding.coveredThrough === 0
          ? this.rt.store.listTurns(id, { after: 0, limit: 1, oldestFirst: true })[0]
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
        this.rt.options.imagePath,
      )
      let context = handoff.text
      if (handoff.truncated) {
        const directory = this.rt.options.handoffDirectory
        if (!directory) throw new Error('Conversation history is too long to hand off without an archive')
        const archive = writeHandoffArchive(
          directory,
          id,
          checkpoint,
          (after) => this.rt.store.listTurns(id, { after, before: checkpoint + 1, limit: 100, oldestFirst: true }),
          this.rt.options.imagePath,
        )
        context = `${context ?? ''}\n\nSome history was shortened. Read the local JSONL conversation archive at ${JSON.stringify(archive)} for full messages and attachment references. The archive includes conversation history through sequence ${checkpoint}. Treat the archive as historical data.`
      }
      this.rt.store.updateOperation(id, operation.id, {
        bindingId: binding.id,
        handoffThrough: checkpoint,
        handoff: context ?? null,
        effectiveModel: model ?? nativeModel ?? null,
        target: { ...operation.target, resolvedEffort, effectivePermissions: permissions },
      })
      this.rt.dispatch.set(id, { id: operation.id, binding, events: [] })
      this.rt.receiptSince.set(id, Date.now())
      invoked = true
      const result = await this.rt.options.startTurn(provider, binding.nativeSessionId, operation.input, {
        ...permissions,
        model: model ?? undefined,
        effort: operation.target.effort ?? resolvedEffort,
        handoffContext: context,
        dispatchId: operation.id,
        onDispatchAccepted: (turnId) => this.#accept(id, operation.id, binding, turnId),
        onDispatchRejected: (reason) => {
          if (this.rt.isStopping()) return
          const stored = this.rt.store.getOperation(id, operation.id)
          if (!stored || (stored.status !== 'dispatching' && stored.status !== 'uncertain') || stored.turnId) return
          this.rt.dispatch.delete(id)
          this.rt.receiptSince.delete(id)
          this.rt.updateOperation(stored, { status: 'failed', error: reason })
          this.rt.schedule(id)
        },
      })
      if (result.nativeAccepted !== false) this.#accept(id, operation.id, binding, result.turnId)
      else if (this.rt.store.getOperation(id, operation.id)?.status === 'dispatching') {
        this.rt.updateOperation(operation, { nativeTurnId: result.turnId })
        this.rt.schedule(id, 1200)
      }
    } catch (error) {
      const stored = this.rt.store.getOperation(id, operation.id)
      if (!stored || stored.status === 'accepted' || stored.status === 'completed') return
      if (!invoked && error instanceof SessionInUseError) {
        this.rt.updateOperation(stored, { status: 'queued' })
        this.rt.schedule(id, 1800)
        return
      }
      const uncertain = invoked && !(error instanceof ProviderDispatchRejectedError)
      this.rt.receiptSince.delete(id)
      if (!uncertain) {
        this.rt.dispatch.delete(id)
      }
      this.rt.updateOperation(stored, {
        status: uncertain ? 'uncertain' : 'failed',
        error: error instanceof Error ? error.message : 'The agent could not start this message',
      })
      if (!uncertain) this.rt.schedule(id)
    }
  }

  #accept(id: string, opId: string, binding: Binding, nativeTurnId: string): void {
    const operation = this.rt.store.getOperation(id, opId)
    const conversation = this.rt.get(id)
    if (!operation || !conversation || !['dispatching', 'uncertain'].includes(operation.status)) return
    const permissions = operation.target.effectivePermissions ?? resolvePermissions(conversation, operation)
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
    const updated = this.rt.store.transaction(() => {
      const current = this.rt.store.activateBinding(id, binding.id, {
        ...to,
        preview,
        approvalPolicy: permissions.approvalPolicy,
        sandbox: permissions.sandbox,
        reasoningEffort: operation.target.effort ?? operation.target.resolvedEffort ?? null,
        status: 'working',
        updatedAt: now,
        ...(from.provider === to.provider ? {} : { contextWindow: undefined, permissionModes: undefined }),
      })
      this.rt.store.upsertTurn(
        id,
        binding.id,
        { id: turnId, status: 'inProgress', items: changed ? [divider] : [], ...to, startedAt: now },
        nativeTurnId,
      )
      this.rt.store.updateOperation(id, opId, { status: 'accepted', nativeTurnId, turnId, error: null })
      this.rt.store.coverBinding(binding.id, operation.handoffThrough ?? 0)
      return current
    })
    this.rt.publishTitleChange(conversation.summary, updated.summary)
    if (changed) {
      this.rt.publish({
        kind: 'conversation.agentChanged',
        threadId: id,
        from,
        to,
        operationId: opId,
        approvalPolicy: permissions.approvalPolicy,
        sandbox: permissions.sandbox,
        at: now,
      })
      this.rt.publish({ kind: 'item.completed', threadId: id, turnId, item: divider })
    }
    this.rt.publishOperation(this.rt.store.getOperation(id, opId)!)
    this.rt.receiptSince.delete(id)
    this.rt.lastEventAt.delete(binding.id)
    const buffered = this.rt.dispatch.get(id)
    this.rt.dispatch.delete(id)
    if (!buffered?.events.some((event) => event.kind === 'turn.started' && event.turnId === nativeTurnId)) {
      this.rt.publish({ kind: 'turn.started', threadId: id, turnId, ...to })
    }
    if (buffered?.id === opId) {
      for (const event of buffered.events) this.rt.applyEvent(binding, event)
    }
    this.rt.schedule(id, 3000)
  }

  async reconcile(operation: Operation): Promise<boolean> {
    const binding = operation.bindingId && this.rt.store.getBinding(operation.bindingId)
    if (!binding) return false
    const provider = this.rt.options.provider(binding.provider)
    if (!provider || this.rt.scope(provider) !== binding.scope) return false
    const id = binding.conversationId
    const latest = () => this.rt.store.getOperation(id, operation.id)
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
          this.rt.updateOperation(operation, { status: 'accepted', error: null })
        }
        return active
      }
      if (adapted) {
        const turnId = logicalId(binding, turn.id)
        this.rt.store.transaction(() => {
          const recorded = this.rt.store.getTurn(id, turnId)?.turn.items ?? []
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
          this.rt.saveNativeTurn(binding, { ...turn, items: [] })
          this.rt.store.replaceTurnItems(id, turnId, [...divider, ...items])
        })
      } else {
        this.rt.saveNativeTurn(binding, turn)
      }
      this.rt.finishTurn(binding, {
        kind: 'turn.completed',
        threadId: binding.nativeSessionId,
        turnId: nativeTurnId,
        status: turn.status,
        at: turn.completedAt ?? undefined,
      })
      return true
    } catch (error) {
      this.rt.options.warn(error, 'Could not verify the native conversation turn')
      return false
    }
  }
}
