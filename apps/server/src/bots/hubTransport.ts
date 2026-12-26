import type { AgentEvent } from '@aiveos/protocol'
import { RunnerOfflineError, type RunnerTunnel } from '../distributed/tunnel.js'
import type { BotPeerHttpResult, BotPeerSubscriptionCallbacks, BotPeerTransport } from './transport.js'

interface HubSubscription {
  targetRunnerId: string
  grantToken: string
  callbacks: BotPeerSubscriptionCallbacks
  stream?: { send: (data: string) => boolean; close: () => void }
  closed: boolean
}

export interface HubTunnelTransportOptions {
  getTunnel: (runnerId: string) => RunnerTunnel | undefined
  getRunnerName: (runnerId: string) => string | undefined
}

/**
 * Community Hub transport: routes Bot MCP calls and 0-Token `/ws/bot-peer`
 * subscriptions directly over each Runner's existing `RunnerTunnel` without
 * persisting business data on Hub.
 */
export class HubTunnelTransport implements BotPeerTransport {
  #subs = new Set<HubSubscription>()

  constructor(private readonly options: HubTunnelTransportOptions) {}

  runnerName(runnerId: string): string | undefined {
    return this.options.getRunnerName(runnerId)
  }

  isOnline(runnerId: string): boolean {
    const tunnel = this.options.getTunnel(runnerId)
    return Boolean(tunnel && tunnel.socket.readyState === 1)
  }

  onRunnerConnected(runnerId: string): void {
    for (const sub of this.#subs) {
      if (sub.closed || sub.targetRunnerId !== runnerId) continue
      this.#connectSub(sub)
    }
  }

  onRunnerDisconnected(runnerId: string): void {
    for (const sub of this.#subs) {
      if (sub.closed || sub.targetRunnerId !== runnerId) continue
      sub.stream?.close()
      sub.stream = undefined
      sub.callbacks.onState(false)
    }
  }

  async request<T = unknown>(
    targetRunnerId: string,
    path: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<BotPeerHttpResult<T>> {
    const tunnel = this.options.getTunnel(targetRunnerId)
    if (tunnel?.socket.readyState !== 1) {
      return { status: 503, body: { error: 'runner_offline' } as T }
    }
    try {
      const encoded = Buffer.from(JSON.stringify(body), 'utf8').toString('base64')
      const response = await tunnel.request('POST', path, encoded, undefined, signal)
      const parsed = JSON.parse(Buffer.from(response.body, 'base64').toString('utf8')) as T
      return { status: response.status, body: parsed }
    } catch (error) {
      if (error instanceof RunnerOfflineError) return { status: 503, body: { error: 'runner_offline' } as T }
      const status =
        typeof (error as { statusCode?: unknown }).statusCode === 'number'
          ? (error as { statusCode: number }).statusCode
          : 502
      return { status, body: { error: (error as Error).message || 'runner_request_failed' } as T }
    }
  }

  subscribe(targetRunnerId: string, grantToken: string, callbacks: BotPeerSubscriptionCallbacks): () => void {
    const sub: HubSubscription = {
      targetRunnerId,
      grantToken,
      callbacks,
      closed: false,
    }
    this.#subs.add(sub)
    this.#connectSub(sub)
    return () => {
      sub.closed = true
      sub.stream?.close()
      sub.stream = undefined
      this.#subs.delete(sub)
    }
  }

  #connectSub(sub: HubSubscription): void {
    if (sub.closed) return
    sub.stream?.close()
    sub.stream = undefined
    const tunnel = this.options.getTunnel(sub.targetRunnerId)
    if (tunnel?.socket.readyState !== 1) {
      sub.callbacks.onState(false)
      return
    }
    const stream = tunnel.openInternal('/ws/bot-peer', {
      onData: (raw) => {
        if (sub.closed) return
        try {
          const msg = JSON.parse(raw.toString('utf8')) as { type?: string; event?: AgentEvent }
          if (msg.type === 'ready') {
            sub.callbacks.onState(true)
            sub.callbacks.onReady?.()
          } else if (msg.type === 'event' && msg.event) {
            sub.callbacks.onEvent(msg.event)
          }
        } catch {
          /* ignore malformed frames */
        }
      },
      onClose: () => {
        if (sub.stream === stream) sub.stream = undefined
        if (!sub.closed) sub.callbacks.onState(false)
      },
    })
    if (!stream) {
      sub.callbacks.onState(false)
      return
    }
    sub.stream = stream
    stream.send(JSON.stringify({ type: 'auth', grantToken: sub.grantToken }))
  }
}
