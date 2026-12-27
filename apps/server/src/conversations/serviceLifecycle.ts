import { randomUUID } from 'node:crypto'
import type { AgentInput, SessionSummary } from '@aiveos/protocol'
import { SessionNotFoundError, type TurnOptions } from '../providers/types.js'
import {
  ACTIVE,
  displaySummary,
  displayTitle,
  logicalId,
  type Operation,
  type ServiceRuntime,
} from './serviceHelpers.js'

export async function resolveUncertainOperation(
  rt: ServiceRuntime,
  reconcile: (operation: Operation) => Promise<boolean>,
  id: string,
  operationId: string,
  action: 'check' | 'discard',
): Promise<void> {
  const latest = rt.store.getOperation(id, operationId)
  if (!latest || latest.status !== 'uncertain') return
  if (await reconcile(latest)) return
  if (rt.store.getOperation(id, operationId)?.status !== 'uncertain') return
  if (action !== 'discard') return

  const binding = latest.bindingId && rt.store.getBinding(latest.bindingId)
  const provider = binding && rt.options.provider(binding.provider)
  if (binding && provider) {
    if (provider.hasPendingTurnWork?.(binding.nativeSessionId))
      throw new Error('The agent is still running this message')
    if (rt.scope(provider) === binding.scope) {
      const session = await provider.getSession(binding.nativeSessionId)
      if (rt.store.getOperation(id, operationId)?.status !== 'uncertain') return
      if (session && ACTIVE.has(session.status)) throw new Error('The agent is still running this message')
    }
  }
  rt.dispatch.delete(id)
  rt.receiptSince.delete(id)
  if (binding) rt.lastEventAt.delete(binding.id)
  if (latest.turnId && binding) {
    const found = rt.store.getTurnMeta(id, latest.turnId)
    if (found?.status === 'inProgress') {
      rt.store.upsertTurn(
        id,
        binding.id,
        { ...found.metadata, id: found.id, status: 'interrupted', completedAt: Date.now(), items: [] },
        latest.nativeTurnId,
      )
      if (rt.get(id)?.activeBindingId === binding.id) {
        rt.store.updateSummary(id, { status: 'idle', needsAttention: false })
        rt.publish({ kind: 'turn.completed', threadId: id, turnId: latest.turnId, status: 'interrupted' })
        rt.publish({ kind: 'session.status', threadId: id, status: 'idle' })
      }
    }
  }
  rt.updateOperation(latest, { status: 'cancelled' })
}

export async function startLegacyTurn(
  rt: ServiceRuntime,
  id: string,
  input: AgentInput[],
  options: TurnOptions,
): Promise<string> {
  const conversation = rt.get(id)
  if (!conversation || conversation.deleted) throw new SessionNotFoundError(id)
  if (conversation.summary.archived) throw new Error('The conversation is archived')
  if (rt.store.listOperations(id).length) {
    throw new Error('This conversation has a pending message')
  }
  const binding = conversation.activeBindingId && rt.store.getBinding(conversation.activeBindingId)
  const provider = binding && rt.options.provider(binding.provider)
  if (!provider || !binding || rt.scope(provider) !== binding.scope) {
    throw new Error('Select an available agent in the conversation before sending')
  }
  await rt.options.checkDirectory(conversation.summary.cwd)
  const requested =
    options.sandbox || options.approvalPolicy
      ? options
      : {
          sandbox: conversation.summary.sandbox ?? undefined,
          approvalPolicy: conversation.summary.approvalPolicy ?? undefined,
        }
  const effective = { ...options, ...provider.normalizeTurnPermissions?.(requested) }
  const result = await rt.options.startTurn(provider, binding.nativeSessionId, input, effective)
  const turnId = logicalId(binding, result.turnId)
  const { model, effort, sandbox, approvalPolicy } = effective
  rt.store.updateSummary(id, {
    ...(model ? { model } : {}),
    ...(effort ? { reasoningEffort: effort } : {}),
    ...(sandbox ? { sandbox } : {}),
    ...(approvalPolicy ? { approvalPolicy } : {}),
  })
  const turn = rt.store.getTurnMeta(id, turnId)
  if (turn && model)
    rt.store.upsertTurn(id, binding.id, { ...turn.metadata, id: turn.id, model, items: [] }, result.turnId)
  return turnId
}

export function forkConversation(rt: ServiceRuntime, id: string, turnId?: string): SessionSummary {
  const source = rt.get(id)
  if (!source || source.deleted) throw new SessionNotFoundError(id)
  const anchor = turnId ? rt.store.getTurnMeta(id, turnId) : undefined
  if (turnId && (!anchor || anchor.status === 'inProgress')) throw new Error('The selected turn cannot be forked')
  const newId = randomUUID()
  const summary: SessionSummary = {
    ...displaySummary(source.summary),
    id: newId,
    title: `${displayTitle(source.summary) || 'New session'} (branch)`,
    ...(anchor?.provider ? { provider: anchor.provider, model: anchor.model } : {}),
    status: 'idle',
    pinned: false,
    archived: false,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    needsAttention: false,
  }
  return rt.store.transaction(() => {
    const result = rt.store.create(summary)
    const end = anchor?.seq ?? rt.store.latestTurnSeq(id)
    let after = 0
    while (after < end) {
      const rows = rt.store.listTurns(id, { after, before: end + 1, limit: 100, oldestFirst: true })
      if (!rows.length) break
      for (const row of rows) {
        after = row.seq
        if (row.turn.status !== 'inProgress') rt.store.upsertTurn(newId, null, row.turn)
      }
    }
    return result.summary
  })
}
