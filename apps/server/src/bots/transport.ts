import type { AgentEvent } from '@aiveos/protocol'

export interface BotPeerHttpResult<T = unknown> {
  status: number
  body: T
}

export interface BotPeerSubscriptionCallbacks {
  onReady?: () => void
  onEvent: (event: AgentEvent) => void
  onState: (online: boolean) => void
}

/**
 * Pluggable transport layer shared by Community Hub (`HubTunnelTransport`),
 * standalone / same-runner (`LocalBotTransport`), and Hosted Runner (`HostedWebRtcBotTransport`).
 */
export interface BotPeerTransport {
  request<T = unknown>(
    targetRunnerId: string,
    path: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<BotPeerHttpResult<T>>
  subscribe(targetRunnerId: string, grantToken: string, callbacks: BotPeerSubscriptionCallbacks): () => void
  runnerName?(runnerId: string): string | undefined
  isOnline?(runnerId: string): boolean
}

export interface LocalTransportOptions {
  selfRunnerId: string
  selfRunnerName?: string
  localUrl: () => string
  serviceToken?: string
  subscribeLocal: (grantToken: string, callbacks: BotPeerSubscriptionCallbacks) => () => void
}

/**
 * Direct loopback transport for standalone deployments or when a Runner-hosted
 * Bot targets sessions on its own machine.
 */
export class LocalBotTransport implements BotPeerTransport {
  constructor(private readonly options: LocalTransportOptions) {}

  runnerName(runnerId: string): string | undefined {
    return runnerId === this.options.selfRunnerId ? (this.options.selfRunnerName ?? runnerId) : undefined
  }

  isOnline(runnerId: string): boolean {
    return runnerId === this.options.selfRunnerId
  }

  async request<T = unknown>(
    targetRunnerId: string,
    path: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<BotPeerHttpResult<T>> {
    if (targetRunnerId !== this.options.selfRunnerId) {
      return { status: 404, body: { error: 'unknown_runner' } as T }
    }
    const response = await fetch(new URL(path, this.options.localUrl()), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(this.options.serviceToken ? { authorization: `Bearer ${this.options.serviceToken}` } : {}),
      },
      body: JSON.stringify(body),
      signal: signal ?? AbortSignal.timeout(30_000),
    })
    const parsed = (await response.json().catch(() => ({ error: 'invalid_json' }))) as T
    return { status: response.status, body: parsed }
  }

  subscribe(targetRunnerId: string, grantToken: string, callbacks: BotPeerSubscriptionCallbacks): () => void {
    if (targetRunnerId !== this.options.selfRunnerId) {
      callbacks.onState(false)
      return () => {}
    }
    return this.options.subscribeLocal(grantToken, callbacks)
  }
}
