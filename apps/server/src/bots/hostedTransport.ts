import crypto from 'node:crypto'
import type { AgentEvent } from '@aiveos/protocol'
import type { Frame } from '../distributed/wire.js'
import { getHostedPeerOpener, type HostedPeerChannel, type HostedPeerOpener } from './hostedPeerBridge.js'
import type {
  BotPeerHttpResult,
  BotPeerSubscriptionCallbacks,
  BotPeerTransport,
  LocalBotTransport,
} from './transport.js'

const BASE_RECONNECT_MS = 5_000
const MAX_RECONNECT_MS = 60_000

interface PeerConnectionState {
  targetRunnerId: string
  channel?: HostedPeerChannel
  openWaiters: { resolve: (channel: HostedPeerChannel) => void; reject: (error: Error) => void }[]
  pending: Map<
    string,
    { resolve: (res: BotPeerHttpResult) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
  >
  streams: Map<string, { onData: (data: Buffer) => void; onClose: () => void }>
  dispose: () => void
  closed: boolean
}

/**
 * Hosted Runner transport: delegates self-runner calls to `LocalBotTransport`
 * and opens authorized end-to-end encrypted WebRTC DataChannels (P2P preferred,
 * TURN fallback) via Hosted signaling for remote target Runners.
 */
export class HostedWebRtcBotTransport implements BotPeerTransport {
  #peers = new Map<string, PeerConnectionState>()

  constructor(
    private readonly selfRunnerId: string,
    private readonly local: LocalBotTransport,
    private readonly opener: () => HostedPeerOpener | undefined = getHostedPeerOpener,
  ) {}

  runnerName(runnerId: string): string | undefined {
    return this.local.runnerName(runnerId)
  }

  isOnline(runnerId: string): boolean {
    if (runnerId === this.selfRunnerId) return true
    return Boolean(this.#peers.get(runnerId)?.channel)
  }

  close(): void {
    for (const peer of this.#peers.values()) this.#teardown(peer, 'transport_closed')
    this.#peers.clear()
  }

  async request<T = unknown>(
    targetRunnerId: string,
    path: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<BotPeerHttpResult<T>> {
    if (targetRunnerId === this.selfRunnerId) {
      return this.local.request<T>(targetRunnerId, path, body, signal)
    }
    let state: PeerConnectionState
    try {
      state = await this.#ensurePeer(targetRunnerId)
    } catch (error) {
      return { status: 503, body: { error: (error as Error).message || 'runner_offline' } as T }
    }
    const channel = state.channel
    if (!channel) return { status: 503, body: { error: 'runner_offline' } as T }
    const id = crypto.randomUUID()
    const encoded = Buffer.from(JSON.stringify(body), 'utf8').toString('base64')
    return new Promise<BotPeerHttpResult<T>>((resolve, reject) => {
      const timer = setTimeout(() => {
        state.pending.delete(id)
        channel.send({ type: 'close', id })
        resolve({ status: 504, body: { error: 'runner_timeout' } as T })
      }, 30_000)
      timer.unref?.()
      const onAbort = () => {
        clearTimeout(timer)
        state.pending.delete(id)
        channel.send({ type: 'close', id })
        reject(signal?.reason ?? new Error('aborted'))
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      state.pending.set(id, {
        resolve: (res) => {
          signal?.removeEventListener('abort', onAbort)
          resolve(res as BotPeerHttpResult<T>)
        },
        reject: (err) => {
          signal?.removeEventListener('abort', onAbort)
          reject(err)
        },
        timer,
      })
      if (!channel.send({ type: 'http', id, method: 'POST', path, body: encoded })) {
        clearTimeout(timer)
        state.pending.delete(id)
        signal?.removeEventListener('abort', onAbort)
        resolve({ status: 503, body: { error: 'runner_offline' } as T })
      }
    })
  }

  subscribe(targetRunnerId: string, grantToken: string, callbacks: BotPeerSubscriptionCallbacks): () => void {
    if (targetRunnerId === this.selfRunnerId) {
      return this.local.subscribe(targetRunnerId, grantToken, callbacks)
    }
    let stopped = false
    let retryTimer: NodeJS.Timeout | undefined
    let activeStreamId: string | undefined
    let activeState: PeerConnectionState | undefined
    let reconnectAttempt = 0

    const scheduleReconnect = () => {
      if (stopped) return
      clearTimeout(retryTimer)
      const baseDelay = Math.min(MAX_RECONNECT_MS, BASE_RECONNECT_MS * 2 ** Math.min(reconnectAttempt, 4))
      reconnectAttempt++
      const jitteredDelay = Math.round(baseDelay * (0.8 + Math.random() * 0.4))
      retryTimer = setTimeout(connect, jitteredDelay)
      retryTimer.unref?.()
    }

    const connect = () => {
      if (stopped) return
      void this.#ensurePeer(targetRunnerId)
        .then((state) => {
          if (stopped || !state.channel) return
          activeState = state
          const streamId = crypto.randomUUID()
          activeStreamId = streamId
          state.streams.set(streamId, {
            onData: (raw) => {
              if (stopped) return
              try {
                const msg = JSON.parse(raw.toString('utf8')) as { type?: string; event?: AgentEvent }
                if (msg.type === 'ready') {
                  reconnectAttempt = 0
                  callbacks.onState(true)
                  callbacks.onReady?.()
                } else if (msg.type === 'event' && msg.event) {
                  callbacks.onEvent(msg.event)
                }
              } catch {
                /* ignore malformed frame */
              }
            },
            onClose: () => {
              if (activeStreamId === streamId) activeStreamId = undefined
              if (!stopped) {
                callbacks.onState(false)
                scheduleReconnect()
              }
            },
          })
          if (!state.channel.send({ type: 'open', id: streamId, path: '/ws/bot-peer' })) {
            state.streams.delete(streamId)
            callbacks.onState(false)
            scheduleReconnect()
            return
          }
          state.channel.send({
            type: 'data',
            id: streamId,
            body: Buffer.from(JSON.stringify({ type: 'auth', grantToken }), 'utf8').toString('base64'),
            binary: false,
          })
        })
        .catch(() => {
          if (stopped) return
          callbacks.onState(false)
          scheduleReconnect()
        })
    }

    connect()
    return () => {
      stopped = true
      clearTimeout(retryTimer)
      if (activeState && activeStreamId) {
        activeState.streams.delete(activeStreamId)
        activeState.channel?.send({ type: 'close', id: activeStreamId })
      }
    }
  }

  #ensurePeer(targetRunnerId: string): Promise<PeerConnectionState> {
    const existing = this.#peers.get(targetRunnerId)
    if (existing && !existing.closed) {
      if (existing.channel) return Promise.resolve(existing)
      return new Promise((resolve, reject) => {
        existing.openWaiters.push({ resolve: () => resolve(existing), reject })
      })
    }
    const opener = this.opener()
    if (!opener) return Promise.reject(new Error('hosted_peer_signaling_unavailable'))

    const state: PeerConnectionState = {
      targetRunnerId,
      openWaiters: [],
      pending: new Map(),
      streams: new Map(),
      dispose: () => {},
      closed: false,
    }
    this.#peers.set(targetRunnerId, state)

    const readyPromise = new Promise<PeerConnectionState>((resolve, reject) => {
      state.openWaiters.push({ resolve: () => resolve(state), reject })
    })

    state.dispose = opener(targetRunnerId, {
      onOpen: (channel) => {
        if (state.closed) {
          channel.close()
          return
        }
        state.channel = channel
        for (const waiter of state.openWaiters.splice(0)) waiter.resolve(channel)
      },
      onFrame: (frame) => this.#handleFrame(state, frame),
      onClose: (reason) => this.#teardown(state, reason || 'peer_closed'),
    })
    return readyPromise
  }

  #handleFrame(state: PeerConnectionState, frame: Frame): void {
    if (frame.type === 'response' || frame.type === 'failure') {
      const pending = state.pending.get(frame.id)
      if (!pending) return
      state.pending.delete(frame.id)
      clearTimeout(pending.timer)
      if (frame.type === 'response') {
        try {
          const parsed = JSON.parse(Buffer.from(frame.body, 'base64').toString('utf8'))
          pending.resolve({ status: frame.status, body: parsed })
        } catch {
          pending.resolve({ status: 502, body: { error: 'invalid_json' } })
        }
      } else {
        pending.resolve({ status: 502, body: { error: frame.error } })
      }
    } else if (frame.type === 'data') {
      const stream = state.streams.get(frame.id)
      stream?.onData(Buffer.from(frame.body, 'base64'))
    } else if (frame.type === 'close') {
      const stream = state.streams.get(frame.id)
      if (stream) {
        state.streams.delete(frame.id)
        stream.onClose()
      }
    }
  }

  #teardown(state: PeerConnectionState, reason: string): void {
    if (state.closed) return
    state.closed = true
    if (this.#peers.get(state.targetRunnerId) === state) this.#peers.delete(state.targetRunnerId)
    state.channel = undefined
    state.dispose()
    const error = new Error(reason)
    for (const waiter of state.openWaiters.splice(0)) waiter.reject(error)
    for (const pending of state.pending.values()) {
      clearTimeout(pending.timer)
      pending.resolve({ status: 503, body: { error: reason } })
    }
    state.pending.clear()
    for (const stream of state.streams.values()) stream.onClose()
    state.streams.clear()
  }
}
