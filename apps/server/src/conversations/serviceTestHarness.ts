import type { AgentEvent, AgentInput, AgentItem, ClientMessage, SessionSummary, TranscriptTurn } from '@aiveos/protocol'
import { vi } from 'vitest'
import {
  ProviderDispatchRejectedError,
  type AgentProvider,
  type CreateSessionOptions,
  type TurnOptions,
} from '../providers/types.js'
import { ConversationService } from './service.js'
import type { ConversationStore } from './store.js'

export type Send = Extract<ClientMessage, { type: 'conversation.send' }>

interface TestSession {
  summary: SessionSummary
  turns: TranscriptTurn[]
  receipts: Map<string, string>
}

export class FakeProvider implements AgentProvider {
  readonly displayName: string
  readonly sessions = new Map<string, TestSession>()
  readonly starts: { sessionId: string; turnId: string; options?: TurnOptions }[] = []
  readonly steers: { sessionId: string; turnId: string; input: AgentInput[] }[] = []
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
  async steer(sessionId: string, turnId: string, input: AgentInput[]) {
    this.steers.push({ sessionId, turnId, input })
  }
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

export function openService(
  store: ConversationStore,
  claude: FakeProvider,
  codex: FakeProvider,
  handoffDirectory?: string,
) {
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

export function send(threadId: string, clientMessageId: string, provider: string, model: string, text: string): Send {
  return {
    type: 'conversation.send',
    threadId,
    clientMessageId,
    target: { provider, model },
    input: [{ type: 'text', text }],
  }
}

export async function runQueue() {
  await vi.advanceTimersByTimeAsync(1500)
}
