import { mkdtempSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handoffArchivePath } from './context.js'
import { ConversationStore } from './store.js'
import { FakeProvider, openService, runQueue, send } from './serviceTestHarness.js'

describe('ConversationService handoff and recovery', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('exposes an unverified accepted turn after a profile replacement and can clear it without a second send', async () => {
    const store = new ConversationStore()
    const claude = new FakeProvider('claude')
    const codex = new FakeProvider('codex')
    const { service, close } = openService(store, claude, codex)
    try {
      const { id } = service.register(claude, await claude.createSession({ cwd: '/worktree' }))
      await service.enqueue(send(id, 'old', 'claude', 'claude1', 'One original send'))
      await runQueue()
      claude.scope = 'different-runtime'
      await vi.advanceTimersByTimeAsync(3800)
      expect(store.getOperation(id, 'old')?.status).toBe('uncertain')
      await service.resolve(id, 'old', 'discard')
      expect(store.getOperation(id, 'old')?.status).toBe('cancelled')
      expect((await store.transcript(id))?.turns[0]?.status).toBe('interrupted')
      expect(claude.starts).toHaveLength(1)
    } finally {
      await close()
    }
  })

  it('keeps a receipt for a settled send and fences out a late original send that was unseen', async () => {
    const store = new ConversationStore()
    const claude = new FakeProvider('claude')
    const codex = new FakeProvider('codex')
    const { service, close } = openService(store, claude, codex)
    try {
      const { id } = service.register(claude, await claude.createSession({ cwd: '/worktree' }))
      await service.enqueue(send(id, 'already', 'codex', 'gpt-6', 'Already received'))
      await runQueue()
      codex.finish('OK')
      expect(await service.confirmSend(id, 'already')).toMatchObject({
        status: 'completed',
        target: { provider: 'codex' },
      })
      expect(await service.confirmSend(id, 'late')).toBeNull()
      await expect(service.enqueue(send(id, 'late', 'codex', 'gpt-6', 'Late network request'))).rejects.toThrow(
        'already in use',
      )
      await runQueue()
      expect(codex.starts).toHaveLength(1)
    } finally {
      await close()
    }
  })

  it('resets an existing agent to its resolved default and records the actual selected model', async () => {
    const store = new ConversationStore()
    const claude = new FakeProvider('claude')
    const codex = new FakeProvider('codex')
    const { service, close } = openService(store, claude, codex)
    try {
      const { id } = service.register(claude, await claude.createSession({ cwd: '/worktree', model: 'other-model' }))
      const request = {
        ...send(id, 'default', 'claude', 'unused', 'Reset to agent default'),
        target: { provider: 'claude', useDefaultModel: true },
      }
      await service.enqueue(request)
      await runQueue()
      expect(claude.starts).toHaveLength(1)
      expect(claude.starts[0].sessionId).toBe(id)
      expect(claude.starts[0].options?.model).toBe('default-model')
      expect(service.get(id)?.summary.model).toBe('default-model')
    } finally {
      await close()
    }
  })

  it('makes truncated history and older images available in a local archive before advancing the handoff position', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'aiveos-handoff-'))
    const store = new ConversationStore()
    const claude = new FakeProvider('claude')
    const codex = new FakeProvider('codex')
    const { service, close } = openService(store, claude, codex, directory)
    const { id } = service.register(claude, await claude.createSession({ cwd: '/worktree' }))
    const archive = handoffArchivePath(directory, id)
    try {
      const binding = service.get(id)?.activeBindingId ?? null
      for (let index = 1; index <= 42; index++) {
        store.upsertTurn(id, binding, {
          id: 'past-' + index,
          status: 'completed',
          items: [
            {
              kind: 'message',
              id: 'item-' + index,
              role: index === 1 ? 'user' : 'assistant',
              text: index === 2 ? 'IMPORTANT EARLY MESSAGE' : 'Earlier reply ' + index,
              ...(index === 2 ? { images: ['old.png'] } : {}),
            },
          ],
        })
      }
      await service.enqueue(send(id, 'long', 'codex', 'gpt-6', 'Read the early history'))
      await runQueue()
      expect(codex.starts[0].options?.handoffContext).toContain(JSON.stringify(archive))
      expect(codex.starts[0].options?.handoffContext).not.toContain('IMPORTANT EARLY MESSAGE')
      expect(readFileSync(archive, 'utf8')).toContain('IMPORTANT EARLY MESSAGE')
      expect(readFileSync(archive, 'utf8')).toContain('/test-images/old.png')
      expect(store.getBinding(service.get(id)!.activeBindingId!)?.coveredThrough).toBe(42)
    } finally {
      await close()
      unlinkSync(archive)
      rmdirSync(directory)
    }
  })

  it('adopts legacy history, queues a cross-agent send, and hands off only missing history when switching back', async () => {
    const claude = new FakeProvider('claude')
    const codex = new FakeProvider('codex')
    const store = new ConversationStore()
    const harness = openService(store, claude, codex)
    const { service, events } = harness
    try {
      const { id } = await claude.createSession({ cwd: '/worktree', model: 'claude1' })
      await claude.startTurn(id, [{ type: 'text', text: 'Original workspace requirements' }], { model: 'claude1' })
      claude.finish('Imported Claude answer')
      expect(service.get(id)).toBeUndefined()

      await service.enqueue(send(id, 'first', 'claude', 'claude1', 'Collect the source facts'))
      await runQueue()
      expect(store.getOperation(id, 'first')?.status).toBe('accepted')
      expect(claude.starts.at(-1)?.options?.handoffContext).toBeUndefined()
      expect((await store.transcript(id))?.turns[0]?.items).toMatchObject([
        { text: 'Original workspace requirements' },
        { text: 'Imported Claude answer' },
      ])

      const toCodex = send(id, 'second', 'codex', 'gpt-6', 'Evaluate the source facts')
      expect(await service.enqueue(toCodex)).toMatchObject({ status: 'queued' })
      await runQueue()
      expect(codex.starts).toHaveLength(0)
      expect(store.getOperation(id, 'second')?.status).toBe('queued')
      claude.finish('Claude reported four failing cases')
      await runQueue()
      expect(codex.starts).toHaveLength(1)
      expect(codex.starts[0].options?.handoffContext).toContain('Original workspace requirements')
      expect(codex.starts[0].options?.handoffContext).toContain('Claude reported four failing cases')
      expect(codex.starts[0].options?.handoffContext).not.toContain('Evaluate the source facts')
      expect(service.get(id)?.summary).toMatchObject({ provider: 'codex', model: 'gpt-6' })
      codex.finish('Codex found their common cause')

      await service.enqueue(send(id, 'third', 'claude', 'claude1', 'Check the diagnosis'))
      await runQueue()
      expect(claude.starts.at(-1)).toMatchObject({ sessionId: id, options: { dispatchId: 'third' } })
      expect(claude.starts.at(-1)?.options?.handoffContext).toContain('Codex found their common cause')
      expect(claude.starts.at(-1)?.options?.handoffContext).not.toContain('Claude reported four failing cases')
      claude.finish('Claude confirmed the diagnosis')

      const backToCodex = send(id, 'fourth', 'codex', 'gpt-6', 'Prepare the fix')
      await service.enqueue(backToCodex)
      await runQueue()
      expect(codex.starts).toHaveLength(2)
      expect(codex.starts[1].sessionId).toBe(codex.starts[0].sessionId)
      expect(codex.starts[1].options?.handoffContext).toContain('Claude confirmed the diagnosis')
      expect(codex.starts[1].options?.handoffContext).not.toContain('Codex found their common cause')
      expect(claude.sessions.size).toBe(1)
      expect(codex.sessions.size).toBe(1)
      codex.finish('Codex prepared the fix')

      expect(await service.enqueue(backToCodex)).toMatchObject({ status: 'completed' })
      await runQueue()
      expect(codex.starts).toHaveLength(2)
      const history = await store.transcript(id)
      expect(history?.turns.map(({ provider, model }) => [provider, model])).toEqual([
        ['claude', 'claude1'],
        ['claude', 'claude1'],
        ['codex', 'gpt-6'],
        ['claude', 'claude1'],
        ['codex', 'gpt-6'],
      ])
      expect(history?.turns.flatMap((turn) => turn.items.filter((item) => item.kind === 'agentSwitch'))).toHaveLength(3)
      expect(events.filter((event) => event.kind === 'turn.completed').map((event) => event.threadId)).toEqual([
        id,
        id,
        id,
        id,
      ])
      expect(harness.warnings).not.toHaveBeenCalled()
    } finally {
      await harness.close()
    }
  })

  it.each([false, true])('recovers a lost receipt once after reopening SQLite (downgraded=%s)', async (downgraded) => {
    const directory = mkdtempSync(join(tmpdir(), 'aiveos-conversation-service-'))
    const claude = new FakeProvider('claude')
    const codex = new FakeProvider('codex')
    let harness: ReturnType<typeof openService> | undefined
    try {
      let store = new ConversationStore(directory)
      harness = openService(store, claude, codex)
      const summary = await codex.createSession({ cwd: '/worktree', model: 'gpt-6' })
      const { id } = harness.service.register(codex, { ...summary, title: '' })
      const queued = {
        ...send(id, 'pending', 'claude', 'claude1', 'Execute at most once'),
        ...(downgraded ? ({ sandbox: 'danger-full-access', approvalPolicy: 'never' } as const) : {}),
      }
      const effective = { sandbox: 'workspace-write', approvalPolicy: 'on-request' } as const
      if (downgraded) claude.normalizeTurnPermissions = () => effective
      claude.loseResponse = true
      claude.receiptsAvailable = false
      await harness.service.enqueue(queued)
      await runQueue()
      expect(store.getOperation(id, 'pending')?.status).toBe('uncertain')
      expect(harness.service.get(id)?.summary.provider).toBe('codex')
      expect(claude.starts[0]?.options).toMatchObject(effective)
      await harness.close()
      harness = undefined

      claude.finish('Native work completed')
      claude.normalizeTurnPermissions = undefined
      store = new ConversationStore(directory)
      harness = openService(store, claude, codex)
      await runQueue()
      expect(await harness.service.enqueue(queued)).toMatchObject({ status: 'uncertain' })
      expect(claude.starts).toHaveLength(1)
      claude.receiptsAvailable = true
      await harness.service.resolve(id, 'pending', 'check')
      expect(store.getOperation(id, 'pending')?.status).toBe('completed')
      expect(harness.service.get(id)?.summary).toMatchObject({ provider: 'claude', ...effective })
      expect((await harness.service.transcript(id, {}))?.session.title).toBe('Execute at most once')
      expect(await harness.service.confirmSend(id, 'pending')).toMatchObject({ effectivePermissions: effective })
      expect((await store.transcript(id))?.turns[0]?.items).toMatchObject([
        { kind: 'agentSwitch' },
        { text: 'Execute at most once' },
        { text: 'Native work completed' },
      ])
      expect(claude.starts).toHaveLength(1)
      expect(harness.warnings).not.toHaveBeenCalled()
    } finally {
      await harness?.close()
      unlinkSync(join(directory, 'conversations.sqlite'))
      rmdirSync(directory)
    }
  })

  it('publishes submitted=true when a deferred-acceptance provider submits the prompt before first chunk', async () => {
    const store = new ConversationStore()
    const agy = new FakeProvider('antigravity')
    const codex = new FakeProvider('codex')
    let acceptDispatch: ((turnId: string) => void) | undefined
    agy.startTurn = async (sessionId, _input, options) => {
      agy.starts.push({ sessionId, turnId: 'agy-deferred-1', options })
      acceptDispatch = options?.onDispatchAccepted
      return { turnId: 'agy-deferred-1', nativeAccepted: false }
    }
    const { service, events, close } = openService(store, agy, codex)
    try {
      const { id } = service.register(agy, await agy.createSession({ cwd: '/worktree' }))
      await service.enqueue(send(id, 'op-deferred', 'antigravity', 'gemini-a', 'Long context prompt'))
      await runQueue()
      const ops = events
        .filter((event) => event.kind === 'conversation.operation')
        .map((event) => ({ status: event.operation.status, submitted: event.operation.submitted }))
      expect(ops).toContainEqual({ status: 'dispatching', submitted: undefined })
      expect(ops).toContainEqual({ status: 'dispatching', submitted: true })
      acceptDispatch?.('agy-deferred-1')
      expect(store.getOperation(id, 'op-deferred')?.status).toBe('accepted')
    } finally {
      await close()
    }
  })

  it('handles streaming delta events without re-reading conversation_items and defers reconciliation while live events arrive', async () => {
    const store = new ConversationStore()
    const claude = new FakeProvider('claude')
    const codex = new FakeProvider('codex')
    const { service, events, close } = openService(store, claude, codex)
    try {
      const { id } = service.register(codex, await codex.createSession({ cwd: '/worktree', model: 'gpt-6' }))
      await service.enqueue(send(id, 'stream-op', 'codex', 'gpt-6', 'Stream a long answer'))
      await runQueue()
      const started = codex.starts[0]
      if (!started) throw new Error('Expected started turn')

      const getTurnSpy = vi.spyOn(store, 'getTurn')
      const getTranscriptSpy = vi.spyOn(codex, 'getTranscript')
      const getSessionSpy = vi.spyOn(codex, 'getSession')

      for (let i = 0; i < 10; i++) {
        service.capture(codex, {
          kind: 'delta',
          threadId: started.sessionId,
          turnId: started.turnId,
          itemId: `${started.turnId}-assistant`,
          channel: 'text',
          text: `chunk-${i}`,
        })
      }

      expect(getTurnSpy).not.toHaveBeenCalled()
      expect(events.filter((e) => e.kind === 'delta')).toHaveLength(10)

      // Live events just arrived, so the 3s/3.5s timer should defer #reconcile() instead of polling transcript/session.
      await vi.advanceTimersByTimeAsync(10_000)
      expect(getTranscriptSpy).not.toHaveBeenCalled()
      expect(getSessionSpy).not.toHaveBeenCalled()

      // After the quiet window (>15s without events), reconciliation resumes normally.
      await vi.advanceTimersByTimeAsync(6_000)
      expect(getTranscriptSpy).toHaveBeenCalled()
    } finally {
      await close()
    }
  })
})
