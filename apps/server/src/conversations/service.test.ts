import { mkdtempSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentEvent, AgentInput, AgentItem, ClientMessage, SessionSummary, TranscriptTurn } from '@aiveos/protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ProviderDispatchRejectedError,
  type AgentProvider,
  type CreateSessionOptions,
  type TurnOptions,
} from '../providers/types.js'
import { ConversationService } from './service.js'
import { ConversationStore } from './store.js'
import { handoffArchivePath } from './context.js'

type Send = Extract<ClientMessage, { type: 'conversation.send' }>

interface TestSession {
  summary: SessionSummary
  turns: TranscriptTurn[]
  receipts: Map<string, string>
}

class FakeProvider implements AgentProvider {
  readonly displayName: string
  readonly sessions = new Map<string, TestSession>()
  readonly starts: { sessionId: string; turnId: string; options?: TurnOptions }[] = []
  readonly listeners = new Set<(event: AgentEvent) => void>()
  readonly pendingWork = new Set<string>()
  loseResponse = false
  receiptsAvailable = true
  rejectNext = false
  scope = 'original'
  normalizeTurnPermissions?: AgentProvider['normalizeTurnPermissions']

  constructor(readonly id: string) {
    this.displayName = id
  }

  async probe() {
    return { id: this.id, displayName: this.displayName, available: true }
  }

  async start() {}
  async stop() {}
  async listProjects() {
    return []
  }
  async listModels() {
    return []
  }
  async renameSession() {}
  async deleteSession() {}
  async steer() {}
  async interrupt() {}
  async answerApproval() {}
  historyScope() {
    return this.scope
  }
  async resolveDefaultModel(): ReturnType<NonNullable<AgentProvider['resolveDefaultModel']>> {
    return 'default-model'
  }

  hasPendingTurnWork(sessionId: string) {
    return this.pendingWork.has(sessionId)
  }

  subscribe(listener: (event: AgentEvent) => void) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  #emit(event: AgentEvent) {
    for (const listener of this.listeners) listener(event)
  }

  async listSessions() {
    return [...this.sessions.values()].map(({ summary }) => summary)
  }

  async getSession(sessionId: string) {
    return this.sessions.get(sessionId)?.summary ?? null
  }

  async resumeSession(sessionId: string) {
    return this.getSession(sessionId)
  }

  async getTranscript(sessionId: string, opts?: { limit?: number }) {
    const session = this.sessions.get(sessionId)
    if (!session) return null
    const { summary, turns } = session
    return { session: summary, turns: structuredClone(opts?.limit ? turns.slice(-opts.limit) : turns) }
  }

  async createSession(opts: CreateSessionOptions) {
    const id = `${this.id}-${this.sessions.size + 1}`
    const summary: SessionSummary = {
      ...opts,
      id,
      provider: this.id,
      title: 'Shared conversation',
      preview: '',
      status: 'idle',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      needsAttention: false,
    }
    this.sessions.set(id, { summary, turns: [], receipts: new Map() })
    return summary
  }

  async findDispatchedTurn(sessionId: string, dispatchId: string) {
    const turnId = this.sessions.get(sessionId)?.receipts.get(dispatchId)
    return this.receiptsAvailable && turnId ? { turnId } : null
  }

  async startTurn(sessionId: string, input: AgentInput[], options?: TurnOptions) {
    if (this.rejectNext) {
      this.rejectNext = false
      throw new ProviderDispatchRejectedError('Selected model is unavailable')
    }
    const session = this.sessions.get(sessionId)
    if (!session) throw new Error('Unknown fake session')
    const turnId = `turn-${session.turns.length + 1}`
    const userItem: AgentItem = {
      kind: 'message',
      id: `${turnId}-user`,
      role: 'user',
      text: input.map((item) => (item.type === 'text' ? item.text : '')).join('\n'),
    }
    session.summary.status = 'working'
    session.turns.push({ id: turnId, status: 'inProgress', items: [userItem], model: options?.model })
    this.starts.push({ sessionId, turnId, options })
    if (options?.dispatchId) session.receipts.set(options.dispatchId, turnId)
    this.#emit({ kind: 'turn.started', threadId: sessionId, turnId })
    this.#emit({ kind: 'item.completed', threadId: sessionId, turnId, item: userItem })
    if (this.loseResponse) throw new Error('Connection lost after sending the native turn')
    return { turnId }
  }

  finish(text: string, status: 'completed' | 'failed' = 'completed') {
    const last = this.starts.at(-1)
    const session = last && this.sessions.get(last.sessionId)
    const turn = session?.turns.at(-1)
    if (!session || !turn || turn.status !== 'inProgress') throw new Error('No fake turn to complete')
    const { id: sessionId } = session.summary
    const { id: turnId } = turn
    const item: AgentItem = { kind: 'message', id: `${turnId}-assistant`, role: 'assistant', text }
    turn.items.push(item)
    turn.status = status
    turn.completedAt = Date.now()
    session.summary.status = 'idle'
    this.#emit({ kind: 'item.completed', threadId: sessionId, turnId, item })
    this.#emit({ kind: 'turn.completed', threadId: sessionId, turnId, status, at: turn.completedAt })
    this.#emit({ kind: 'session.status', threadId: sessionId, status: 'idle' })
  }
}

function openService(store: ConversationStore, claude: FakeProvider, codex: FakeProvider, handoffDirectory?: string) {
  const providers = [claude, codex]
  const events: AgentEvent[] = []
  const warnings = vi.fn()
  const service = new ConversationService(store, {
    provider: (id) => providers.find((provider) => provider.id === id),
    locate: async (id) => providers.find((provider) => provider.sessions.has(id)),
    checkDirectory: async (cwd) => cwd,
    handoffDirectory,
    imagePath: (token) => '/test-images/' + token,
    startTurn: (provider, id, input, options) => provider.startTurn(id, input, options),
    warn: warnings,
  })
  const unsubscribe = providers.map((provider) => provider.subscribe((event) => service.capture(provider, event)))
  service.start((event) => events.push(event))
  return {
    service,
    events,
    warnings,
    close: async () => {
      for (const stop of unsubscribe) stop()
      await service.close()
    },
  }
}

function send(threadId: string, clientMessageId: string, provider: string, model: string, text: string): Send {
  return {
    type: 'conversation.send',
    threadId,
    clientMessageId,
    target: { provider, model },
    input: [{ type: 'text', text }],
  }
}

async function runQueue() {
  await vi.advanceTimersByTimeAsync(1500)
}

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
