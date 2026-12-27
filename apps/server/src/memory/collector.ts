import type {
  AgentEvent,
  AgentItem,
  MemoryImportResult,
  MemorySignal,
  TranscriptTurn,
  TurnStatus,
} from '@aiveos/protocol'
import type { AgentProvider } from '../providers/types.js'
import type { DirectoryDiscovery } from './lessons.js'
import { failureSummary, itemSignals, type ItemSignal } from './signal.js'
import { sourceId, workspacePath } from './scope.js'
import { workspaceMemoryEnvironment } from './environment.js'

type CapturedSignal = ItemSignal & Pick<MemorySignal, 'occurredAt'>
type TurnCapture = { items: Map<string, CapturedSignal[]>; reply?: CapturedSignal; explicitReply?: boolean }
type Active = TurnCapture & { seenAt: number; flushing: boolean; finished?: true }
type PendingCapture = { provider: AgentProvider; session: string; turn: string }
type DirectoryPolicy = {
  discover: DirectoryDiscovery
  allowsCapture: (provider: string, cwd: string) => Promise<boolean>
}
const activeLimit = 128
const pendingLimit = 16
const pendingItemLimit = 512
const discoveryInterval = 60_000
const captureLifetime = 6 * 60 * 60 * 1000
const flushDebounceMs = 150

function recordItem(capture: TurnCapture, item: AgentItem, observedAt?: number) {
  if (!sourceId.test(item.id)) return
  const occurredAt = (item.kind === 'message' ? item.at : undefined) ?? observedAt
  const signals = itemSignals(item).map((signal) => ({ ...signal, ...(occurredAt ? { occurredAt } : {}) }))
  if (item.kind === 'message' && item.role === 'assistant') {
    if (item.phase === 'commentary' || item.phase === 'partial_answer') return
    if (item.phase === 'final_answer') capture.explicitReply = true
    else if (capture.explicitReply) return
    capture.reply = signals[0]
    return
  }
  if (!signals.length) {
    if (item.kind === 'message') capture.items.delete(item.id)
    return
  }
  // A later tool indicates the preceding unmarked prose was an update.
  if (!capture.explicitReply && signals.some((signal) => signal.kind === 'tool_activity')) capture.reply = undefined
  capture.items.set(item.id, signals)
}

function finishCapture(status: Exclude<TurnStatus, 'inProgress'>, capture: TurnCapture, occurredAt?: number) {
  const reply = status === 'completed' ? capture.reply : undefined
  if (reply) capture.items.set(reply.item, [reply])
  const terminal: ItemSignal =
    status === 'failed'
      ? { item: 'turn-failed', kind: 'failure', summary: failureSummary }
      : {
          item: 'turn-status',
          kind: 'turn_status',
          summary: status === 'completed' ? 'Turn completed.' : 'Turn interrupted.',
        }
  capture.items.set(terminal.item, [{ ...terminal, ...(occurredAt ? { occurredAt } : {}) }])
}

export class MemoryCollector {
  private unsubscribe: (() => void)[]
  private active = new Map<string, Active>()
  private retrying = new Map<Active, PendingCapture>()
  private pendingFlushes = new Map<Active, PendingCapture & { timer: NodeJS.Timeout }>()
  private retryTimer?: NodeJS.Timeout
  private pendingDiscovery = new Set<string>()
  private recentDiscovery = new Map<string, number>()
  private stopped = false

  constructor(
    providers: AgentProvider[],
    private queue: (signals: MemorySignal[]) => Promise<number>,
    private report: (code: string) => void,
    private enabled: () => boolean = () => true,
    private directory?: DirectoryPolicy,
  ) {
    this.unsubscribe = providers.map((provider) => provider.subscribe((event) => this.observe(provider, event)))
  }

  async close() {
    for (const unsubscribe of this.unsubscribe) unsubscribe()
    clearTimeout(this.retryTimer)
    const flushing: Promise<void>[] = []
    for (const [state, pending] of this.pendingFlushes) {
      clearTimeout(pending.timer)
      if (this.enabled() && state.items.size) {
        flushing.push(this.flush(pending.provider, pending.session, pending.turn, state))
      }
    }
    this.pendingFlushes.clear()
    if (flushing.length) {
      await Promise.race([
        Promise.allSettled(flushing),
        new Promise<void>((resolve) => setTimeout(resolve, 250).unref()),
      ])
    }
    this.stopped = true
    this.active.clear()
    this.retrying.clear()
    this.recentDiscovery.clear()
    // Provider lookups can be stuck. Their late responses observe stopped
    // before writing, so closing the optional subsystem cannot wait on them.
  }

  private clearPendingFlush(state: Active) {
    const pending = this.pendingFlushes.get(state)
    if (!pending) return
    clearTimeout(pending.timer)
    this.pendingFlushes.delete(state)
  }

  private scheduleFlush(provider: AgentProvider, session: string, turn: string, state: Active) {
    if (!state.items.size || state.flushing || this.retrying.has(state) || this.pendingFlushes.has(state)) return
    const timer = setTimeout(() => {
      this.pendingFlushes.delete(state)
      if (!this.stopped && this.enabled()) void this.flush(provider, session, turn, state)
    }, flushDebounceMs)
    timer.unref()
    this.pendingFlushes.set(state, { provider, session, turn, timer })
  }

  private observe(provider: AgentProvider, event: AgentEvent) {
    if (this.stopped || !('turnId' in event) || !('threadId' in event)) return
    if (event.kind === 'turn.started' && sourceId.test(event.threadId)) this.discover(provider, event.threadId)
    if (!this.enabled()) {
      for (const pending of this.pendingFlushes.values()) clearTimeout(pending.timer)
      this.pendingFlushes.clear()
      this.active.clear()
      this.retrying.clear()
      return
    }
    if (!event.threadId || !event.turnId || !sourceId.test(event.threadId) || !sourceId.test(event.turnId)) return
    // OpenCode publishes inbox input as an upsert and without item.completed.
    const userMessage =
      (event.kind === 'item.started' || event.kind === 'item.updated') &&
      event.item.kind === 'message' &&
      event.item.role === 'user'
    if (
      !(
        event.kind === 'turn.started' ||
        event.kind === 'item.completed' ||
        event.kind === 'turn.completed' ||
        userMessage
      )
    )
      return
    const key = JSON.stringify([provider.id, event.threadId, event.turnId])
    let prior = this.active.get(key)
    if (prior && Date.now() - prior.seenAt > captureLifetime) {
      this.clearPendingFlush(prior)
      this.active.delete(key)
      prior = undefined
    }
    if (event.kind === 'turn.started') {
      if (!prior) this.begin(key)
      return
    }
    if (event.kind === 'item.completed' || userMessage) {
      const state = prior ?? this.begin(key)
      if (state.items.size >= pendingItemLimit && !state.items.has(event.item.id)) {
        this.report('memory_collector_busy')
        return
      }
      recordItem(state, event.item, Date.now())
      this.scheduleFlush(provider, event.threadId, event.turnId, state)
      return
    }
    if (event.kind !== 'turn.completed' || event.status === 'inProgress') return
    const state = prior ?? this.begin(key)
    state.finished = true
    finishCapture(event.status, state, event.at ?? Date.now())
    this.clearPendingFlush(state)
    void this.flush(provider, event.threadId, event.turnId, state)
  }

  private discover(provider: AgentProvider, session: string) {
    if (!this.directory || !this.enabled() || this.pendingDiscovery.size >= pendingLimit) return
    const key = JSON.stringify([provider.id, session])
    const now = Date.now()
    if (this.pendingDiscovery.has(key) || now - (this.recentDiscovery.get(key) ?? 0) < discoveryInterval) return
    this.pendingDiscovery.add(key)
    void this.discoverSession(provider, session).finally(() => this.pendingDiscovery.delete(key))
  }

  private async discoverSession(provider: AgentProvider, session: string) {
    try {
      const cwd = workspacePath((await provider.getSession(session))?.cwd)
      if (!cwd || this.stopped || !this.enabled()) return
      if (!(await this.directory?.discover(provider.id, cwd))) return
      const key = JSON.stringify([provider.id, session])
      this.recentDiscovery.delete(key)
      const oldest = this.recentDiscovery.keys().next().value
      if (this.recentDiscovery.size >= activeLimit && oldest !== undefined) this.recentDiscovery.delete(oldest)
      this.recentDiscovery.set(key, Date.now())
    } catch {
      this.report('memory_directory_discovery_failed')
    }
  }

  private begin(key: string) {
    const oldest = this.active.keys().next().value
    if (this.active.size >= activeLimit && oldest !== undefined) {
      const evicted = this.active.get(oldest)
      if (evicted) this.clearPendingFlush(evicted)
      this.active.delete(oldest)
    }
    const state: Active = { seenAt: Date.now(), items: new Map(), flushing: false }
    this.active.set(key, state)
    return state
  }

  private async flush(provider: AgentProvider, session: string, turn: string, state: Active) {
    if (state.flushing || this.retrying.has(state) || !state.items.size) return
    state.flushing = true
    try {
      const cwd = workspacePath((await provider.getSession(session))?.cwd)
      if (
        !cwd ||
        this.stopped ||
        !this.enabled() ||
        (this.directory && !(await this.directory.allowsCapture(provider.id, cwd)))
      ) {
        state.items.clear()
        return
      }
      const environment = await workspaceMemoryEnvironment(cwd)
      while (state.items.size && !this.stopped && this.enabled()) {
        const batch = new Map(state.items)
        await this.queue(
          [...batch.values()]
            .flat()
            .map((signal) => ({ ...signal, provider: provider.id, session, turn, cwd, environment })),
        )
        for (const [id, signals] of batch) {
          if (state.items.get(id) === signals) state.items.delete(id)
        }
      }
    } catch {
      this.report('memory_capture_failed')
      if (!this.stopped && this.enabled()) this.retry(state, { provider, session, turn })
    } finally {
      state.flushing = false
      if (state.finished && !state.items.size) {
        const key = JSON.stringify([provider.id, session, turn])
        if (this.active.get(key) === state) this.active.delete(key)
      }
    }
  }

  private retry(state: Active, pending: PendingCapture) {
    if (this.retrying.size >= activeLimit || Date.now() - state.seenAt >= captureLifetime) {
      this.report('memory_collector_busy')
      return
    }
    this.retrying.set(state, pending)
    this.retryTimer ??= setTimeout(() => {
      this.retryTimer = undefined
      const retries = this.retrying
      this.retrying = new Map()
      if (!this.enabled()) return
      for (const [capture, { provider, session, turn }] of retries) void this.flush(provider, session, turn, capture)
    }, 1_000).unref()
  }

  async import(
    provider: AgentProvider,
    session: string,
    cwd: string,
    maxPages: number,
  ): Promise<MemoryImportResult | undefined> {
    if (!this.enabled()) return
    const found = await provider.getSession(session)
    if (workspacePath(found?.cwd) !== cwd) return
    let pages = 0
    let cursor: string | undefined
    let truncated = false
    const turns = new Map<string, TranscriptTurn>()
    do {
      if (this.stopped || !this.enabled()) return
      const transcript = await provider.getTranscript(session, { targetItems: 50, cursor })
      if (!transcript || workspacePath(transcript.session.cwd) !== cwd) return
      if (this.directory && !(await this.directory.allowsCapture(provider.id, cwd))) return
      if (this.stopped || !this.enabled()) return
      pages++
      for (const turn of transcript.turns) {
        if (turn.status === 'inProgress' || !sourceId.test(turn.id)) continue
        const later = turns.get(turn.id)
        turns.set(turn.id, later ? { ...later, items: [...turn.items, ...later.items] } : turn)
      }
      truncated = transcript.hasMore === true
      if (!transcript.nextCursor || transcript.nextCursor === cursor) break
      cursor = transcript.nextCursor
    } while (truncated && pages < maxPages)
    // Adjacent history pages can contain different parts of the same turn.
    if (this.stopped || !this.enabled()) return
    const signals = [...turns.values()].flatMap((turn) => {
      const capture: TurnCapture = { items: new Map() }
      for (const item of turn.items) {
        // A historical message may be a later interjection in the same turn.
        recordItem(capture, item, item.kind === 'message' ? undefined : (turn.completedAt ?? undefined))
      }
      if (turn.status === 'inProgress') return []
      finishCapture(turn.status, capture, turn.completedAt ?? undefined)
      return [...capture.items.values()].flat().map((signal) => ({
        ...signal,
        provider: provider.id,
        session,
        turn: turn.id,
        cwd,
        historical: true,
      }))
    })
    const queued = signals.length ? await this.queue(signals) : 0
    return { queued, pages, truncated }
  }
}
