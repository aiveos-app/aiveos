import type { AgentItem, SessionSummary } from '@aiveos/protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConversationStore } from './store.js'
import { FakeProvider, openService, runQueue, send } from './serviceTestHarness.js'

describe('ConversationService', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('titles a new conversation from the first accepted message and keeps the title when switching agents', async () => {
    const store = new ConversationStore()
    const claude = new FakeProvider('claude')
    const codex = new FakeProvider('codex')
    const { service, events, close } = openService(store, claude, codex)
    try {
      const { id } = service.register(codex, { ...(await codex.createSession({ cwd: '/worktree' })), title: '' })
      const titleEvents = () => events.filter((event) => event.kind === 'thread.title')
      codex.rejectNext = true
      await service.enqueue(send(id, 'rejected', 'codex', 'gpt-6', 'This message was rejected'))
      await runQueue()
      expect((await service.transcript(id, {}))?.session.title).toBe('')
      expect(titleEvents()).toEqual([])
      service.cancel(id, 'rejected')

      await service.enqueue(send(id, 'first', 'codex', 'gpt-6', '  整理\n交付物  '))
      await runQueue()
      expect((await service.attach(id))?.title).toBe('整理 交付物')
      expect(service.mergeList([], { search: '整理 交付物' })).toMatchObject([{ id, title: '整理 交付物' }])
      expect(titleEvents()).toEqual([{ kind: 'thread.title', threadId: id, title: '整理 交付物' }])
      codex.finish('Done')

      await service.enqueue(send(id, 'switch', 'claude', 'sonnet', 'Continue with Claude'))
      await runQueue()
      const child = claude.starts[0]!.sessionId
      service.capture(claude, { kind: 'thread.title', threadId: child, title: 'Title from the later agent' })
      expect((await service.transcript(id, {}))?.session.title).toBe('整理 交付物')
      expect(titleEvents()).toHaveLength(1)
    } finally {
      await close()
    }
  })

  it('recovers titles for old unnamed conversations and honors a manual rename', async () => {
    const store = new ConversationStore()
    const claude = new FakeProvider('claude')
    const codex = new FakeProvider('codex')
    const old = { ...(await codex.createSession({ cwd: '/worktree' })), title: 'Untitled' }
    const record = store.create(old, { provider: codex.id, nativeSessionId: old.id, scope: codex.scope })
    const user: AgentItem = { kind: 'message', id: 'old-user', role: 'user', text: '', images: ['old-image'] }
    store.upsertTurn(old.id, record.activeBindingId, { id: 'old-turn', status: 'completed', items: [user] }, 'old-turn')
    const { service, close } = openService(store, claude, codex)
    try {
      expect(service.mergeList([], {})).toMatchObject([{ id: old.id, title: '图片会话' }])
      service.capture(codex, { kind: 'thread.title', threadId: old.id, title: '图片内容确认' })
      expect((await service.transcript(old.id, {}))?.session.title).toBe('图片内容确认')

      service.updateMetadata(old.id, { title: 'Untitled' })
      service.capture(codex, { kind: 'thread.title', threadId: old.id, title: 'Delayed native title' })
      const session = (await service.transcript(old.id, {}))?.session
      expect(session?.title).toBe('Untitled')
      expect(session).not.toHaveProperty('manuallyNamed')
    } finally {
      await close()
    }
  })

  it('starts a fresh provider binding for a native default that cannot reset an overridden model', async () => {
    const store = new ConversationStore()
    const opencode = new FakeProvider('opencode')
    const codex = new FakeProvider('codex')
    const { service, close } = openService(store, opencode, codex)
    try {
      vi.spyOn(opencode, 'resolveDefaultModel').mockResolvedValue(null)
      const { id } = service.register(opencode, await opencode.createSession({ cwd: '/worktree', model: 'explicit' }))
      await service.enqueue(send(id, 'first', 'opencode', 'explicit', 'Original input'))
      await runQueue()
      opencode.finish('Original reply')
      await runQueue()

      const request = send(id, 'reset', 'opencode', '', 'Use the default')
      request.target = { provider: 'opencode', useDefaultModel: true }
      await service.enqueue(request)
      await runQueue()
      const next = opencode.starts[1]
      expect(next.sessionId).not.toBe(id)
      expect(next.options?.model).toBeUndefined()
      expect(next.options?.handoffContext).toContain('Original input')
      expect(service.get(id)?.summary.model).toBeNull()

      opencode.finish('Default reply')
      await runQueue()
      await service.enqueue({ ...request, clientMessageId: 'use-default-again' })
      await runQueue()
      expect(opencode.starts[2]?.sessionId).toBe(next.sessionId)
    } finally {
      await close()
    }
  })

  it('records the resolved native default effort without changing the queued selection', async () => {
    const store = new ConversationStore()
    const opencode = new FakeProvider('opencode')
    const claude = new FakeProvider('claude')
    const { service, close } = openService(store, claude, opencode)
    try {
      const { id } = service.register(claude, await claude.createSession({ cwd: '/worktree', model: 'claude1' }))
      vi.spyOn(opencode, 'resolveDefaultModel').mockResolvedValue({ model: 'fixture/default', effort: 'high' })
      const request = send(id, 'default-choice', 'opencode', '', 'Use the default')
      request.target = { provider: 'opencode', useDefaultModel: true }
      await service.enqueue(request)
      await runQueue()
      expect(opencode.starts[0]?.options).toMatchObject({ model: 'fixture/default', effort: 'high' })
      expect(service.get(id)?.summary).toMatchObject({ model: 'fixture/default', reasoningEffort: 'high' })
      const transcript = await service.transcript(id, {})
      expect(transcript?.operations[0]?.target).toEqual(request.target)
    } finally {
      await close()
    }
  })

  it('waits for work from another client before resuming a previous native binding', async () => {
    const store = new ConversationStore()
    const opencode = new FakeProvider('opencode')
    const codex = new FakeProvider('codex')
    const { service, close } = openService(store, opencode, codex)
    try {
      const { id } = service.register(opencode, await opencode.createSession({ cwd: '/worktree', model: 'first' }))
      await service.enqueue(send(id, 'switch', 'codex', 'gpt-6', 'Switch to Codex'))
      await runQueue()
      codex.finish('Codex reply')
      await runQueue()

      opencode.pendingWork.add(id)
      await service.enqueue(send(id, 'return', 'opencode', 'first', 'Switch back'))
      await runQueue()
      expect(store.getOperation(id, 'return')?.status).toBe('queued')
      expect(service.get(id)?.summary.provider).toBe('codex')
      expect(opencode.starts).toHaveLength(0)

      opencode.pendingWork.delete(id)
      await vi.advanceTimersByTimeAsync(2000)
      expect(opencode.starts[0]?.sessionId).toBe(id)
    } finally {
      await close()
    }
  })

  it('pauses at a failed send and gives concurrent retries one native execution at the original queue position', async () => {
    const store = new ConversationStore()
    const claude = new FakeProvider('claude')
    const codex = new FakeProvider('codex')
    const { service, close } = openService(store, claude, codex)
    try {
      const { id } = service.register(claude, await claude.createSession({ cwd: '/worktree' }))
      codex.rejectNext = true
      await service.enqueue(send(id, 'head', 'codex', 'gpt-6', 'Set up the task'))
      await service.enqueue(send(id, 'follow', 'codex', 'gpt-6', 'Continue the task'))
      await runQueue()
      expect(store.getOperation(id, 'head')?.status).toBe('failed')
      expect(store.getOperation(id, 'follow')?.status).toBe('queued')
      expect(codex.starts).toHaveLength(0)
      const retried = await Promise.all([service.retry(id, 'head', 'retry-a'), service.retry(id, 'head', 'retry-b')])
      expect(retried.map(({ id }) => id)).toEqual(['retry-a', 'retry-a'])
      await runQueue()
      expect(store.getOperation(id, 'retry-a')?.status).toBe('accepted')
      expect(store.getOperation(id, 'follow')?.status).toBe('queued')
      expect(codex.starts).toHaveLength(1)
      codex.finish('Backend accepted but the turn failed', 'failed')
      await runQueue()
      expect(store.getOperation(id, 'retry-a')?.status).toBe('failed')
      expect(store.getOperation(id, 'follow')?.status).toBe('queued')
      await expect(service.retry(id, 'retry-a', 'unsafe-retry')).rejects.toThrow('cannot be retried')
      service.cancel(id, 'retry-a')
      await runQueue()
      expect(store.getOperation(id, 'follow')?.status).toBe('accepted')
      expect(codex.starts).toHaveLength(2)
    } finally {
      await close()
    }
  })

  it('journals a legacy turn completed during import before dispatching the queued switch', async () => {
    const store = new ConversationStore()
    const claude = new FakeProvider('claude')
    const codex = new FakeProvider('codex')
    const { service, close } = openService(store, claude, codex)
    try {
      const { id } = await claude.createSession({ cwd: '/worktree' })
      await claude.startTurn(id, [{ type: 'text', text: 'Start an existing native turn' }])
      const read = claude.getTranscript.bind(claude)
      vi.spyOn(claude, 'getTranscript').mockImplementationOnce(async (id, opts) => {
        const snapshot = await read(id, opts)
        claude.finish('LAST FINISHED RESULT')
        return snapshot
      })
      await service.enqueue(send(id, 'switch', 'codex', 'gpt-6', 'Continue the previous result'))
      await runQueue()
      expect((await store.transcript(id))?.turns[0]?.status).toBe('completed')
      expect(codex.starts[0].options?.handoffContext).toContain('LAST FINISHED RESULT')
    } finally {
      await close()
    }
  })

  it('settles known old runtime events after a profile change and drops stale live plans once the next agent starts', async () => {
    const store = new ConversationStore()
    const claude = new FakeProvider('claude')
    const codex = new FakeProvider('codex')
    const { service, close, events } = openService(store, claude, codex)
    try {
      const { id } = service.register(claude, await claude.createSession({ cwd: '/worktree' }))
      await service.enqueue(send(id, 'old', 'claude', 'claude1', 'Run old profile'))
      await runQueue()
      await service.enqueue(send(id, 'next', 'codex', 'gpt-6', 'Run following agent'))
      expect(service.hasActiveProvider('claude')).toBe(true)
      claude.scope = 'replacement'
      claude.finish('Completion from original runtime')
      expect(events.slice(-2)).toMatchObject([
        { kind: 'turn.completed', threadId: id, status: 'completed' },
        { kind: 'session.status', threadId: id, status: 'idle' },
      ])
      await runQueue()
      expect(store.getOperation(id, 'old')?.status).toBe('completed')
      const next = store.getOperation(id, 'next')
      expect(next?.status).toBe('accepted')
      expect(() => service.nativeRoute(id, next!.turnId!, { provider: 'claude' })).toThrow('intended target')
      claude.scope = 'original'
      const old = claude.starts[0]
      const before = events.length
      service.capture(claude, {
        kind: 'plan.updated',
        threadId: old.sessionId,
        turnId: old.turnId,
        plan: [{ step: 'Old plan', status: 'pending' }],
      })
      service.capture(claude, { kind: 'diff.updated', threadId: old.sessionId, turnId: old.turnId, diff: 'old diff' })
      expect(events.slice(before)).toEqual([])
    } finally {
      await close()
    }
  })

  it('keeps a completion that arrives while discard is waiting for a native status read', async () => {
    const store = new ConversationStore()
    const claude = new FakeProvider('claude')
    const codex = new FakeProvider('codex')
    const { service, close } = openService(store, claude, codex)
    try {
      const { id } = service.register(claude, await claude.createSession({ cwd: '/worktree' }))
      await service.enqueue(send(id, 'original', 'claude', 'claude1', 'Recover the existing turn'))
      await runQueue()
      claude.scope = 'replacement'
      await vi.advanceTimersByTimeAsync(3800)
      expect(store.getOperation(id, 'original')?.status).toBe('uncertain')
      claude.scope = 'original'
      let startRead!: () => void
      let finishRead!: (summary: SessionSummary | null) => void
      const reading = new Promise<void>((resolve) => {
        startRead = resolve
      })
      const response = new Promise<SessionSummary | null>((resolve) => {
        finishRead = resolve
      })
      vi.spyOn(claude, 'getTranscript').mockResolvedValueOnce(null)
      vi.spyOn(claude, 'getSession').mockImplementationOnce(() => {
        startRead()
        return response
      })
      const discard = service.resolve(id, 'original', 'discard')
      await reading
      claude.finish('The real turn completed')
      finishRead({ ...claude.sessions.get(id)!.summary, status: 'working' })
      await discard
      expect(store.getOperation(id, 'original')?.status).toBe('completed')
      expect((await store.transcript(id))?.turns[0]?.status).toBe('completed')
    } finally {
      await close()
    }
  })

  it('waits for pending source work and keeps implicit full access out of the target provider', async () => {
    const store = new ConversationStore()
    const claude = new FakeProvider('claude')
    const codex = new FakeProvider('codex')
    const { service, close } = openService(store, claude, codex)
    try {
      const { id } = service.register(
        claude,
        await claude.createSession({
          cwd: '/worktree',
          approvalPolicy: 'never',
          sandbox: 'danger-full-access',
        }),
      )
      claude.pendingWork.add(id)
      await service.enqueue(send(id, 'next', 'codex', 'gpt-6', 'Switch only when the source is finished'))
      await runQueue()
      expect(service.hasActiveProvider('claude')).toBe(true)
      expect(store.getOperation(id, 'next')?.status).toBe('queued')
      expect(codex.starts).toHaveLength(0)
      claude.pendingWork.delete(id)
      await runQueue()
      expect(codex.starts[0]?.options).toMatchObject({ approvalPolicy: 'on-request', sandbox: 'workspace-write' })
      codex.finish('OK')
      await service.enqueue({
        ...send(id, 'grant', 'claude', 'claude1', 'Use the explicitly selected permissions'),
        approvalPolicy: 'never',
        sandbox: 'danger-full-access',
      })
      await runQueue()
      expect(claude.starts[0]?.options).toMatchObject({ approvalPolicy: 'never', sandbox: 'danger-full-access' })
      claude.finish('OK')
      await service.enqueue({
        ...send(id, 'read-only', 'codex', 'gpt-6', 'Apply the target read-only permissions'),
        sandbox: 'read-only',
      })
      await runQueue()
      expect(codex.starts[1]?.options).toMatchObject({ approvalPolicy: 'untrusted', sandbox: 'read-only' })
    } finally {
      await close()
    }
  })

  it('steers a compatible queued message immediately while keeping other queued messages for idle dispatch', async () => {
    const store = new ConversationStore()
    const claude = new FakeProvider('claude')
    const codex = new FakeProvider('codex')
    const { service, close } = openService(store, claude, codex)
    try {
      const { id } = service.register(claude, await claude.createSession({ cwd: '/worktree' }))
      await service.enqueue(send(id, 'op-1', 'claude', 'claude1', 'Initial running turn'))
      await runQueue()
      expect(store.getOperation(id, 'op-1')?.status).toBe('accepted')

      await service.enqueue(send(id, 'op-steer', 'claude', 'claude1', 'Adjust direction now'))
      await service.enqueue(send(id, 'op-switch', 'codex', 'gpt-6', 'Switch agent after idle'))
      await service.enqueue(send(id, 'op-later', 'claude', 'claude1', 'Run after idle'))
      await runQueue()

      expect(store.getOperation(id, 'op-steer')?.status).toBe('queued')
      expect(store.getOperation(id, 'op-switch')?.status).toBe('queued')
      expect(store.getOperation(id, 'op-later')?.status).toBe('queued')

      await expect(service.steerQueued(id, 'op-switch')).rejects.toThrow('intended target')
      expect(store.getOperation(id, 'op-switch')?.status).toBe('queued')

      await service.steerQueued(id, 'op-steer')
      expect(claude.steers).toHaveLength(1)
      expect(claude.steers[0]?.input).toEqual([{ type: 'text', text: 'Adjust direction now' }])
      expect(store.getOperation(id, 'op-steer')?.status).toBe('completed')

      // Finishing the active turn dispatches only the remaining queued messages, not the steered one.
      claude.finish('Steered turn done')
      await runQueue()
      expect(codex.starts).toHaveLength(1)
      expect(claude.starts).toHaveLength(1)
    } finally {
      await close()
    }
  })
})
