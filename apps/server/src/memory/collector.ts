import type { AgentEvent, MemoryImportResult, MemorySignal, TranscriptTurn } from '@aiveos/protocol'
import type { AgentProvider } from '../providers/types.js'
import type { DirectoryDiscovery } from './lessons.js'
import { failureSummary, itemSignal, type ItemSignal } from './signal.js'
import { sourceId, workspacePath } from './scope.js'

type Active = { seenAt: number; signals: Map<string, ItemSignal> }
type DirectoryPolicy = {
  discover: DirectoryDiscovery
  allowsCapture: (provider: string, cwd: string) => Promise<boolean>
}
const activeLimit = 128
const signalLimit = 20
const pendingLimit = 16
const discoveryInterval = 60_000

function turnSignals(turn: TranscriptTurn): ItemSignal[] {
  if (turn.status === 'inProgress') return []
  const signals = turn.items.flatMap((item) => itemSignal(item) ?? []).slice(0, signalLimit)
  if (turn.status === 'failed') signals.push({ item: 'turn-failed', kind: 'failure', summary: failureSummary })
  return signals
}

export class MemoryCollector {
  private unsubscribe: (() => void)[]
  private active = new Map<string, Active>()
  private pending = new Set<Promise<void>>()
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
    this.stopped = true
    for (const unsubscribe of this.unsubscribe) unsubscribe()
    this.active.clear()
    this.recentDiscovery.clear()
    // Provider lookups can be stuck. Their late responses observe stopped
    // before writing, so closing the optional subsystem cannot wait on them.
  }

  private observe(provider: AgentProvider, event: AgentEvent) {
    if (this.stopped || !('turnId' in event) || !('threadId' in event)) return
    if (event.kind === 'turn.started' && sourceId.test(event.threadId)) this.discover(provider, event.threadId)
    if (!this.enabled()) {
      this.active.clear()
      return
    }
    if (
      !(event.kind === 'turn.started' || event.kind === 'item.completed' || event.kind === 'turn.completed') ||
      !sourceId.test(event.threadId) ||
      !sourceId.test(event.turnId)
    )
      return
    const key = JSON.stringify([provider.id, event.threadId, event.turnId])
    let prior = this.active.get(key)
    if (prior && Date.now() - prior.seenAt > 6 * 60 * 60 * 1000) {
      this.active.delete(key)
      prior = undefined
    }
    if (event.kind === 'turn.started') {
      if (!prior) this.begin(key)
      return
    }
    if (event.kind === 'item.completed') {
      const signal = itemSignal(event.item)
      if (!signal) return
      // Claude may publish the finalized user message before turn.started.
      const state = prior ?? this.begin(key)
      if (state.signals.has(signal.item) || state.signals.size < signalLimit) state.signals.set(signal.item, signal)
      return
    }
    this.active.delete(key)
    const signals = [...(prior?.signals.values() ?? [])]
    if (event.status === 'failed') signals.push({ item: 'turn-failed', kind: 'failure', summary: failureSummary })
    if (!signals.length || event.status === 'inProgress') return
    if (this.pending.size >= pendingLimit) {
      this.report('memory_collector_busy')
      return
    }
    const capture = this.capture(provider, event.threadId, event.turnId, signals)
    this.pending.add(capture)
    void capture.finally(() => this.pending.delete(capture))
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
    if (this.active.size >= activeLimit && oldest !== undefined) this.active.delete(oldest)
    const state = { seenAt: Date.now(), signals: new Map<string, ItemSignal>() }
    this.active.set(key, state)
    return state
  }

  private async capture(provider: AgentProvider, session: string, turn: string, signals: ItemSignal[]) {
    try {
      const cwd = workspacePath((await provider.getSession(session))?.cwd)
      if (!cwd || this.stopped || !this.enabled()) return
      if (this.directory && !(await this.directory.allowsCapture(provider.id, cwd))) return
      if (!this.stopped && this.enabled())
        await this.queue(signals.map((signal) => ({ ...signal, provider: provider.id, session, turn, cwd })))
    } catch {
      this.report('memory_capture_failed')
    }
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
    let queued = 0
    let pages = 0
    let cursor: string | undefined
    let truncated = false
    do {
      if (this.stopped || !this.enabled()) return
      const transcript = await provider.getTranscript(session, { targetItems: 50, cursor })
      if (!transcript || workspacePath(transcript.session.cwd) !== cwd) return
      if (this.directory && !(await this.directory.allowsCapture(provider.id, cwd))) return
      if (this.stopped || !this.enabled()) return
      pages++
      const signals = transcript.turns
        .filter((turn) => sourceId.test(turn.id))
        .flatMap((turn) =>
          turnSignals(turn).map((signal) => ({ ...signal, provider: provider.id, session, turn: turn.id, cwd })),
        )
      queued += await this.queue(signals)
      truncated = transcript.hasMore === true
      if (!transcript.nextCursor || transcript.nextCursor === cursor) break
      cursor = transcript.nextCursor
    } while (truncated && pages < maxPages)
    return { queued, pages, truncated }
  }
}
