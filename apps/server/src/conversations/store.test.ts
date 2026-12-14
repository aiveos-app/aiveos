import { mkdtempSync, rmdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentItem, SessionSummary } from '@aiveos/protocol'
import { describe, expect, it } from 'vitest'
import { ConversationStore } from './store.js'

const summary: SessionSummary = {
  id: 'legacy-claude',
  provider: 'claude',
  title: 'Original conversation',
  preview: '',
  cwd: '/workspace',
  status: 'idle',
  createdAt: 1,
  updatedAt: 1,
  needsAttention: false,
}

function message(id: string, text = id): AgentItem {
  return { id, kind: 'message', role: 'user', text }
}

describe('ConversationStore', () => {
  it('recovers queued sends, active bindings, and coverage after reopening the state directory', () => {
    const directory = mkdtempSync(join(tmpdir(), 'aiveos-conversations-'))
    let store = new ConversationStore(directory)
    try {
      const first = store.create(summary, { provider: 'claude', nativeSessionId: summary.id, scope: 'native' })
      const codex = store.addBinding(summary.id, {
        provider: 'codex',
        nativeSessionId: 'native-codex',
        scope: 'personal',
      })
      const input = [{ type: 'text', text: 'Continue' }] as const
      const send = store.enqueue(summary.id, 'send-1', [...input], { provider: 'codex', model: 'gpt-6' })
      expect(store.enqueue(summary.id, 'send-1', [...input], { provider: 'claude' })).toEqual(send)
      store.enqueue(summary.id, 'send-2', [...input], { provider: 'claude' })
      expect(
        store.updateOperation(
          summary.id,
          'send-1',
          {
            bindingId: codex.id,
            status: 'dispatching',
            handoff: 'The next step is to verify the migration.',
            handoffThrough: 24,
          },
          'queued',
        )?.status,
      ).toBe('dispatching')
      expect(store.updateOperation(summary.id, 'send-1', { status: 'dispatching' }, 'queued')).toBeUndefined()
      store.activateBinding(summary.id, codex.id, { model: 'gpt-6' })
      store.coverBinding(codex.id, 24)
      store.coverBinding(codex.id, 15)
      store.close()

      store = new ConversationStore(directory)
      expect(store.get(summary.id)).toMatchObject({
        activeBindingId: codex.id,
        summary: { id: summary.id, provider: 'codex', model: 'gpt-6' },
      })
      expect(store.findBinding(summary.id, 'claude', 'native')?.id).toBe(first.activeBindingId)
      expect(store.findBinding(summary.id, 'codex', 'unrelated')).toBeUndefined()
      expect(store.getBinding(codex.id)?.coveredThrough).toBe(24)
      expect(store.listOperations(summary.id)).toMatchObject([
        {
          id: 'send-1',
          status: 'dispatching',
          handoff: 'The next step is to verify the migration.',
          handoffThrough: 24,
        },
        { id: 'send-2', status: 'queued' },
      ])
      store.updateOperation(summary.id, 'send-1', { status: 'completed' })
      expect(store.listOperations(summary.id)).toMatchObject([{ id: 'send-2', status: 'queued' }])
      expect(store.getOperation(summary.id, 'send-1')?.status).toBe('completed')
      expect(store.listOperations(summary.id, { includeSettled: true })).toHaveLength(2)
    } finally {
      store.close()
      unlinkSync(join(directory, 'conversations.sqlite'))
      rmdirSync(directory)
    }
  })

  it('persists item upserts and continues presenting history from a page cursor', async () => {
    const store = new ConversationStore()
    try {
      const record = store.create(summary, { provider: 'claude', nativeSessionId: summary.id, scope: 'native' })
      const bindingId = record.activeBindingId
      if (!bindingId) throw new Error('Missing native binding for test conversation')
      const first = store.upsertTurn(
        summary.id,
        record.activeBindingId,
        {
          id: 'turn-1',
          status: 'completed',
          items: [message('item-1')],
        },
        'legacy-turn',
      )
      store.upsertTurn(
        summary.id,
        record.activeBindingId,
        {
          id: 'turn-2',
          status: 'inProgress',
          items: [message('item-2'), message('item-3')],
        },
        'live-turn',
      )
      store.upsertItem(summary.id, 'turn-2', message('item-2', 'updated'))
      const completed = store.upsertTurn(summary.id, record.activeBindingId, {
        id: 'turn-2',
        status: 'completed',
        items: [message('item-4')],
      })
      expect(completed.nativeTurnId).toBe('live-turn')
      expect(store.findNativeTurn(summary.id, bindingId, 'legacy-turn')).toEqual(first)
      expect(store.listTurns(summary.id, { after: first.seq })).toEqual([completed])

      const tail = await store.transcript(summary.id, { targetItems: 2 })
      expect(tail?.turns).toMatchObject([
        { id: 'turn-2', hasEarlierItems: true, items: [message('item-3'), message('item-4')] },
      ])
      expect(tail?.hasMore).toBe(true)
      const before = await store.transcript(summary.id, { targetItems: 2, cursor: tail?.nextCursor ?? undefined })
      expect(before?.turns).toMatchObject([
        { id: 'turn-1', items: [message('item-1')] },
        { id: 'turn-2', items: [message('item-2', 'updated')] },
      ])
      expect(before?.hasMore).toBe(false)
    } finally {
      store.close()
    }
  })

  it('rolls back nested and outer writes and keeps native aliases after deletion', async () => {
    const store = new ConversationStore()
    try {
      store.create(summary, { provider: 'claude', nativeSessionId: summary.id, scope: 'native' })
      expect(() =>
        store.transaction(() => {
          store.updateSummary(summary.id, { title: 'Rolled back' })
          throw new Error('abort')
        }),
      ).toThrow('abort')
      expect(store.get(summary.id)?.summary.title).toBe(summary.title)
      store.transaction(() => {
        expect(() =>
          store.transaction(() => {
            store.updateSummary(summary.id, { title: 'Rolled back again' })
            throw new Error('abort')
          }),
        ).toThrow('abort')
        store.updateSummary(summary.id, { pinned: true })
      })
      expect(store.get(summary.id)?.summary).toMatchObject({ title: summary.title, pinned: true })

      store.upsertTurn(summary.id, null, { id: 'public', status: 'completed', items: [message('1')] })
      store.enqueue(summary.id, 'send-1', [], { provider: 'claude' })
      store.remove(summary.id)
      expect(store.findNativeBinding('claude', summary.id, 'native')?.conversationId).toBe(summary.id)
      expect(store.get(summary.id)?.deleted).toBe(true)
      expect(store.listOperations(summary.id)).toEqual([])
      expect(store.listTurns(summary.id)).toEqual([])
      expect(await store.transcript(summary.id)).toBeNull()
      expect(store.list()).toEqual([])
    } finally {
      store.close()
    }
  })
})
