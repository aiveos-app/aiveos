import type {
  AgentEvent,
  AgentInput,
  ApprovalDecision,
  ApprovalPolicy,
  ClientMessage,
  ConversationOperationSummary,
  ConversationOperationStatus,
  ConversationTarget,
  SandboxMode,
  ServerMessage,
} from '@aiveos/protocol'
import { runnerId } from './runner'
import { runnerReady } from './runnerReads'
import { receiveColors, receiveColor, useColors } from './sessionColors'
import { receiveFavorite, receiveFavorites, useSessionFavorites } from './sessionFavorites'
import { applyLocalClearAllUnread, receiveSessionUnread, receiveSessionUnreadSnapshot } from './sessionUnread'
import type { SessionColor, SessionFavorite, SessionFavoriteInput } from '@aiveos/protocol'
import { openRunnerSocket, runnerWorkbenchSignal, workbenchRuntime, type RunnerSocket } from './runtime'
import { useRunnerId } from './runnerScope'
import { receiveApprovals } from './approvals'
import { notifySessionRenamed } from './sessionLists'
import { receiveSessionStatusEvent } from './sessionStatus'

export type ConnectionState = 'connecting' | 'open' | 'closed'

export class CommandOutcomeUnknownError extends Error {}

type EventListener = (event: AgentEvent) => void
type StateListener = (state: ConnectionState) => void
type LatencyListener = (latency: number | undefined) => void

const MAX_BACKOFF = 15_000

/**
 * WebSocket client for the agent hub.
 *
 * Reconnects on its own and replays subscriptions, because a phone loses the
 * socket constantly: screen lock, app switch, WiFi handoff. On reconnect the
 * server re-resumes each thread, which is what re-establishes streaming after
 * an app-server restart.
 */
class AgentSocket {
  #socket?: RunnerSocket
  #state: ConnectionState = 'closed'
  #attempt = 0
  #timer?: number
  #subscribed = new Map<string, number>()
  #eventListeners = new Set<EventListener>()
  #stateListeners = new Set<StateListener>()
  #latencyListeners = new Set<LatencyListener>()
  #latency?: number
  #heartbeat?: number
  #handshake?: number
  #missed = 0
  #pingAt?: number
  #pingTimeout?: number
  /** Resolvers for in-flight commands, keyed by our own correlation id. */
  #pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: number }>()
  #seq = 0
  #started = false
  #owners = 0

  constructor(private readonly scope: string) {}

  get state(): ConnectionState {
    return this.#state
  }

  /**
   * Separates an inactive client from an active client that has lost its connection.
   */
  get started(): boolean {
    return this.#started
  }

  onEvent(listener: EventListener): () => void {
    this.#eventListeners.add(listener)
    return () => this.#eventListeners.delete(listener)
  }

  onState(listener: StateListener): () => void {
    this.#stateListeners.add(listener)
    listener(this.#state)
    return () => this.#stateListeners.delete(listener)
  }

  onLatency(listener: LatencyListener): () => void {
    this.#latencyListeners.add(listener)
    listener(this.#latency)
    if (this.#latencyListeners.size === 1) {
      this.#ping()
    }
    return () => {
      this.#latencyListeners.delete(listener)
    }
  }

  acquire(): () => void {
    this.#owners++
    if (!this.#started) this.connect()
    let released = false
    return () => {
      if (released) return
      released = true
      this.#owners--
      // React may reattach the same owner during this turn, including in Strict Mode.
      queueMicrotask(() => {
        if (this.#owners === 0) this.#disconnect()
      })
    }
  }

  connect(): void {
    if (runnerWorkbenchSignal(this.scope)?.aborted) return
    if (
      this.#socket &&
      (this.#socket.readyState === WebSocket.OPEN || this.#socket.readyState === WebSocket.CONNECTING)
    ) {
      return
    }
    this.#clearRetryTimer()
    if (this.#socket) this.#failPending('connection closed')

    this.#started = true
    this.#setState('connecting')
    const socket = openRunnerSocket(this.scope, '/ws')
    if (!socket) return
    this.#socket = socket
    this.#handshake = window.setTimeout(() => {
      if (this.#socket === socket && this.#state === 'connecting') this.#recover(socket)
    }, 8_000)

    socket.onmessage = (ev) => {
      if (this.#socket !== socket) return
      let msg: ServerMessage
      try {
        msg = JSON.parse(ev.data)
      } catch {
        return
      }

      receiveApprovals(msg, this.scope)
      switch (msg.type) {
        case 'hello':
          if (this.#state === 'open') break
          receiveColors(this.scope, msg.sessionColors ?? {})
          if (Array.isArray(msg.sessionFavorites)) receiveFavorites(this.scope, msg.sessionFavorites)
          if (Array.isArray(msg.sessionUnread)) receiveSessionUnreadSnapshot(this.scope, msg.sessionUnread)
          // The Hub can upgrade the browser socket before an offline runner is rejected.
          // Only the runner's handshake confirms readiness and resets the backoff.
          this.#attempt = 0
          runnerReady(this.scope)
          clearTimeout(this.#handshake)
          this.#heartbeat = window.setInterval(() => this.#ping(), 20_000)
          this.#setState('open')
          for (const threadId of this.#subscribed.keys()) {
            this.#raw({ type: 'subscribe', threadId })
          }
          break
        case 'session.color':
          receiveColor(this.scope, msg.threadId, msg.color)
          break
        case 'session.favorite':
          receiveFavorite(this.scope, msg.threadId, msg.favorite)
          break
        case 'session.unread':
          receiveSessionUnread(this.scope, msg.threadId, msg.unread, { fromServer: true })
          break
        case 'session.unread.snapshot':
          receiveSessionUnreadSnapshot(this.scope, msg.threadIds)
          break
        case 'event':
          receiveSessionStatusEvent(this.scope, msg.event)
          if (msg.event.kind === 'thread.title' && msg.event.title !== null)
            notifySessionRenamed(this.scope, msg.event.threadId, msg.event.title)
          workbenchRuntime().onGlobalEvent?.(this.scope, msg.event)
          for (const listener of this.#eventListeners) listener(msg.event)
          break
        case 'pong':
          if (this.#pingAt !== undefined) this.#finishPing(Math.round(performance.now() - this.#pingAt))
          break
        case 'ack':
        case 'nack': {
          const waiter = this.#pending.get(msg.requestId)
          if (!waiter) break
          clearTimeout(waiter.timer)
          this.#pending.delete(msg.requestId)
          if (msg.type === 'ack') waiter.resolve(msg.data)
          else waiter.reject(new Error(msg.error))
          break
        }
        default:
          break
      }
    }

    socket.onclose = () => {
      if (this.#socket !== socket) return
      this.#socket = undefined
      this.#setState('closed')
      this.#failPending('connection closed')
      this.#scheduleReconnect()
    }

    socket.onerror = () => {
      // onclose always follows; nothing to do but let it handle reconnection.
    }
  }

  #setState(state: ConnectionState) {
    if (this.#state === state) return
    this.#state = state
    this.#missed = 0
    if (state === 'open') {
      if (this.#latencyListeners.size) this.#ping()
    } else {
      clearTimeout(this.#handshake)
      clearInterval(this.#heartbeat)
      this.#finishPing()
    }
    for (const listener of this.#stateListeners) listener(state)
  }

  #recover(socket: RunnerSocket) {
    if (this.#socket !== socket) return
    this.#socket = undefined
    this.#setState('closed')
    this.#failPending('connection closed')
    socket.onStall?.()
    socket.close()
    this.#scheduleReconnect()
  }

  #ping() {
    if (
      document.hidden ||
      this.#pingAt !== undefined ||
      this.#state !== 'open' ||
      this.#socket?.readyState !== WebSocket.OPEN
    )
      return
    this.#pingAt = performance.now()
    const socket = this.#socket
    this.#pingTimeout = window.setTimeout(() => {
      this.#finishPing()
      if (document.hidden || this.#socket !== socket) return
      if (++this.#missed >= 2) this.#recover(socket)
      else this.#ping()
    }, 6_000)
    this.#raw({ type: 'ping' })
  }

  #finishPing(latency?: number) {
    if (latency !== undefined) this.#missed = 0
    clearTimeout(this.#pingTimeout)
    this.#pingAt = undefined
    if (latency === this.#latency) return
    this.#latency = latency
    for (const listener of this.#latencyListeners) listener(latency)
  }

  #scheduleReconnect() {
    if (!this.#started || this.#timer !== undefined || runnerWorkbenchSignal(this.scope)?.aborted) return
    const delay = Math.min(500 * 2 ** this.#attempt, MAX_BACKOFF)
    this.#attempt++
    this.#timer = window.setTimeout(() => {
      this.#timer = undefined
      this.connect()
    }, delay)
  }

  #clearRetryTimer() {
    if (this.#timer === undefined) return
    clearTimeout(this.#timer)
    this.#timer = undefined
  }

  #disconnect() {
    this.#started = false
    this.#attempt = 0
    this.#clearRetryTimer()
    const socket = this.#socket
    this.#socket = undefined
    socket?.close()
    this.#failPending('connection closed')
    this.#setState('closed')
  }

  #failPending(reason: string) {
    for (const waiter of this.#pending.values()) {
      clearTimeout(waiter.timer)
      waiter.reject(new CommandOutcomeUnknownError(reason))
    }
    this.#pending.clear()
  }

  /** Reconnect immediately — used when the page becomes visible again. */
  wake(): void {
    if (!this.#started) return
    if (this.#state === 'open') {
      this.#ping()
      return
    }
    this.#attempt = 0
    this.connect()
  }

  #raw(message: ClientMessage) {
    if (this.#state === 'open' && this.#socket?.readyState === WebSocket.OPEN) {
      this.#socket.send(JSON.stringify(message))
    }
  }

  /** Fire-and-forget, but awaits the server's ack so callers see errors. */
  async setSessionColor(threadId: string, color: SessionColor | null) {
    const key = JSON.stringify([this.scope, threadId])
    if (useColors.getState().pending.has(key)) return
    useColors.setState(({ pending }) => ({ pending: new Map(pending).set(key, color), error: undefined }))
    try {
      await this.#command({ type: 'session.color', threadId, color })
    } catch {
      useColors.setState({ error: '会话颜色保存失败，请检查 Runner 连接和版本后重试。' })
    } finally {
      useColors.setState(({ pending }) => {
        const next = new Map(pending)
        next.delete(key)
        return { pending: next }
      })
    }
  }

  async setSessionFavorite(threadId: string, favorite: SessionFavoriteInput | null): Promise<boolean> {
    const key = JSON.stringify([this.scope, threadId])
    if (useSessionFavorites.getState().pending.has(key)) return false
    const optimistic: SessionFavorite | null = favorite ? { ...favorite, id: threadId, favoritedAt: Date.now() } : null
    useSessionFavorites.setState(({ pending }) => ({
      pending: new Map(pending).set(key, optimistic),
      error: undefined,
    }))
    try {
      const saved = (await this.#command({ type: 'session.favorite', threadId, favorite })) as
        | SessionFavorite
        | null
        | undefined
      receiveFavorite(this.scope, threadId, favorite ? (saved ?? optimistic) : null)
      return true
    } catch {
      useSessionFavorites.setState({ error: '收藏保存失败，请检查执行机连接和版本后重试。' })
      return false
    } finally {
      useSessionFavorites.setState(({ pending }) => {
        const next = new Map(pending)
        next.delete(key)
        return { pending: next }
      })
    }
  }

  async setSessionUnread(threadId: string, unread: boolean, opts?: { manual?: boolean }): Promise<void> {
    if (!threadId) return
    receiveSessionUnread(this.scope, threadId, unread, { manual: opts?.manual })
    if (this.#state !== 'open' || this.#socket?.readyState !== WebSocket.OPEN) return
    try {
      await this.#command({ type: 'session.unread', threadId, unread })
    } catch {
      /* ignore older runners or transient disconnects; next hello resyncs */
    }
  }

  async clearAllSessionUnread(threadIds?: string[]): Promise<void> {
    applyLocalClearAllUnread(this.scope, threadIds)
    if (this.#state !== 'open' || this.#socket?.readyState !== WebSocket.OPEN) return
    try {
      await this.#command({
        type: 'session.unread.clearAll',
        ...(Array.isArray(threadIds) ? { threadIds } : {}),
      })
    } catch {
      /* ignore older runners or transient disconnects; next hello resyncs */
    }
  }

  #command(message: ClientMessage): Promise<unknown> {
    const clientRequestId = String(++this.#seq)
    return new Promise((resolve, reject) => {
      if (this.#state !== 'open' || this.#socket?.readyState !== WebSocket.OPEN) {
        reject(new Error('not connected'))
        return
      }
      const timer = window.setTimeout(() => {
        if (this.#pending.delete(clientRequestId)) {
          reject(new CommandOutcomeUnknownError('request timed out — the server did not respond'))
        }
      }, 120_000)
      this.#pending.set(clientRequestId, { resolve, reject, timer })
      // `clientRequestId`, not `requestId` — spreading a message that already
      // has a `requestId` of its own would overwrite it. See ClientRequest.
      this.#socket.send(JSON.stringify({ ...message, clientRequestId }))
    })
  }

  subscribe(threadId: string): void {
    const count = this.#subscribed.get(threadId) ?? 0
    this.#subscribed.set(threadId, count + 1)
    if (count === 0) this.#raw({ type: 'subscribe', threadId })
  }

  unsubscribe(threadId: string): void {
    const count = this.#subscribed.get(threadId) ?? 0
    if (count === 1) {
      this.#subscribed.delete(threadId)
      this.#raw({ type: 'unsubscribe', threadId })
    } else if (count > 1) {
      this.#subscribed.set(threadId, count - 1)
    }
  }

  startTurn(
    threadId: string,
    input: AgentInput[],
    opts?: { model?: string; effort?: string; approvalPolicy?: ApprovalPolicy; sandbox?: SandboxMode },
  ) {
    return this.#command({ type: 'startTurn', threadId, input, ...opts })
  }

  sendConversationTurn(command: Omit<Extract<ClientMessage, { type: 'conversation.send' }>, 'type'>) {
    return this.#command({ type: 'conversation.send', ...command }) as Promise<{
      operationId: string
      status: ConversationOperationStatus
    }>
  }

  cancelConversationTurn(threadId: string, operationId: string) {
    return this.#command({ type: 'conversation.cancel', threadId, operationId })
  }

  confirmConversationSend(threadId: string, clientMessageId: string) {
    return this.#command({
      type: 'conversation.confirm',
      threadId,
      clientMessageId,
    }) as Promise<ConversationOperationSummary | null>
  }

  retryConversationTurn(threadId: string, operationId: string, clientMessageId: string) {
    return this.#command({ type: 'conversation.retry', threadId, operationId, clientMessageId })
  }

  resolveConversationTurn(threadId: string, operationId: string, action: 'check' | 'discard') {
    return this.#command({ type: 'conversation.resolve', threadId, operationId, action })
  }

  steer(threadId: string, turnId: string, input: AgentInput[], target?: ConversationTarget) {
    return this.#command({ type: 'steer', threadId, turnId, input, ...(target ? { target } : {}) })
  }

  interrupt(threadId: string, turnId: string) {
    return this.#command({ type: 'interrupt', threadId, turnId })
  }

  /** `answers` is the user's choices, one entry per question, only for a sheet that asked any. */
  answerApproval(requestId: string, decision: ApprovalDecision, answers?: string[][]) {
    return this.#command({ type: 'answerApproval', requestId, decision, ...(answers ? { answers } : {}) })
  }
}

const sockets = new Map<string, AgentSocket>()

export function getRunnerSocket(scope: string) {
  let socket = sockets.get(scope)
  if (!socket) {
    socket = new AgentSocket(scope)
    sockets.set(scope, socket)
  }
  return socket
}

export function useRunnerSocket() {
  return getRunnerSocket(useRunnerId())
}

export function acquireRunnerSocket(scope: string) {
  return getRunnerSocket(scope).acquire()
}

export function measureRunnerLatency(scope: string, onSample: (latency: number) => void) {
  const socket = openRunnerSocket(scope, '/ws')
  if (!socket) return () => {}
  let sentAt: number | undefined
  const close = () => {
    clearTimeout(timer)
    socket.onmessage = null
    socket.close()
  }
  const timer = window.setTimeout(close, 5_000)

  socket.onclose = () => clearTimeout(timer)
  socket.onmessage = (event) => {
    let message: ServerMessage
    try {
      message = JSON.parse(event.data)
    } catch {
      return
    }
    // The runner's hello arrives after the Hub has established the tunnel.
    if (message?.type === 'hello' && sentAt === undefined) {
      sentAt = performance.now()
      socket.send(JSON.stringify({ type: 'ping' } satisfies ClientMessage))
    } else if (message?.type === 'pong' && sentAt !== undefined) {
      const latency = Math.round(performance.now() - sentAt)
      close()
      onSample(latency)
    }
  }
  return close
}

export const socket = getRunnerSocket(runnerId)

export function wakeRunnerSockets() {
  for (const socket of sockets.values()) socket.wake()
}

// A phone that was backgrounded comes back with a dead socket. Reconnect as
// soon as the page is visible again rather than waiting out the backoff.
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') wakeRunnerSockets()
  })
  window.addEventListener('online', wakeRunnerSockets)
}
