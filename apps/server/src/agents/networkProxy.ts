import fs from 'node:fs'
import path from 'node:path'
import type { AgentNetworkProxyId, AgentNetworkProxyStatus } from '@aiveos/protocol'
import { Server } from 'proxy-chain'

const agents = ['codex', 'antigravity'] as const
const loopback = ['localhost', '127.0.0.1', '127.0.0.0/8', '::1', '[::1]']
const protocols = new Set(['http:', 'https:', 'socks:', 'socks5:', 'socks5h:'])
type ProxyConfig = { url: string; noProxy: string }
type ProxyLaunch = { config: ProxyConfig; bridge?: Server }
type AgentAvailability = Pick<AgentNetworkProxyStatus, 'managed' | 'available'>

export interface AgentNetworkProxyConnection {
  env: NodeJS.ProcessEnv
  close(): Promise<void>
}

export class AgentNetworkProxyError extends Error {
  constructor(
    code: string,
    readonly statusCode: number,
  ) {
    super(code)
  }
}

export function isNetworkProxyAgent(id: string): id is AgentNetworkProxyId {
  return id === 'codex' || id === 'antigravity'
}

function readConfig(body: unknown, previousUrl = ''): ProxyConfig {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AgentNetworkProxyError('invalid_network_proxy', 400)
  }
  const { url = previousUrl, noProxy } = body as { url?: unknown; noProxy?: unknown }
  if (typeof url !== 'string' || typeof noProxy !== 'string' || url.length > 2048 || noProxy.length > 2048) {
    throw new AgentNetworkProxyError('invalid_network_proxy', 400)
  }
  const address = url.trim()
  if (address) {
    try {
      const parsed = new URL(address)
      if (
        !protocols.has(parsed.protocol) ||
        !parsed.hostname ||
        parsed.port === '0' ||
        !/^[a-z0-9]+:\/\//i.test(address) ||
        (parsed.pathname && parsed.pathname !== '/') ||
        parsed.search ||
        parsed.hash
      )
        throw new Error()
      decodeURIComponent(parsed.username)
      decodeURIComponent(parsed.password)
    } catch {
      throw new AgentNetworkProxyError('invalid_network_proxy_url', 400)
    }
  }
  const hosts = noProxy
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
  if (hosts.some((host) => !/^[a-z0-9.*_:[\]/-]+$/i.test(host) || host.includes('://'))) {
    throw new AgentNetworkProxyError('invalid_network_proxy_bypass', 400)
  }
  return { url: address, noProxy: [...new Set(hosts)].join(',') }
}

function proxyEnvironment(config: ProxyConfig, url?: string): NodeJS.ProcessEnv {
  const noProxy = [
    ...new Set([
      ...loopback,
      ...[process.env.NO_PROXY, process.env.no_proxy, config.noProxy].flatMap((value) =>
        (value ?? '')
          .split(',')
          .map((host) => host.trim())
          .filter(Boolean),
      ),
    ]),
  ].join(',')
  return {
    ...(url && {
      HTTP_PROXY: url,
      http_proxy: url,
      HTTPS_PROXY: url,
      https_proxy: url,
      ALL_PROXY: url,
      all_proxy: url,
    }),
    NO_PROXY: noProxy,
    no_proxy: noProxy,
  }
}

export class AgentNetworkProxyStore {
  readonly #file: string
  #saved: Record<AgentNetworkProxyId, ProxyConfig> = {
    codex: { url: '', noProxy: '' },
    antigravity: { url: '', noProxy: '' },
  }
  #active = new Map<AgentNetworkProxyId, ProxyLaunch>()
  #restarting = new Set<AgentNetworkProxyId>()

  constructor(stateDir: string) {
    this.#file = path.join(stateDir, 'agent-network-proxies.json')
    if (!fs.existsSync(this.#file)) return
    const stored = JSON.parse(fs.readFileSync(this.#file, 'utf8'))
    for (const agent of agents) {
      if (stored[agent]) this.#saved[agent] = readConfig(stored[agent])
    }
  }

  async start(isManaged: (agent: AgentNetworkProxyId) => boolean) {
    for (const agent of agents) {
      if (isManaged(agent)) {
        this.#active.set(agent, await this.#launch(this.#saved[agent]))
      }
    }
  }

  status(agent: AgentNetworkProxyId, availability: AgentAvailability): AgentNetworkProxyStatus {
    const { url, noProxy } = this.#saved[agent]
    const active = this.#active.get(agent)?.config
    const parsed = url ? new URL(url) : undefined
    return {
      url: parsed ? `${parsed.protocol}//${parsed.host}` : '',
      hasCredentials: Boolean(parsed?.username || parsed?.password),
      noProxy,
      restartRequired: url !== (active?.url ?? '') || noProxy !== (active?.noProxy ?? ''),
      ...availability,
    }
  }

  save(agent: AgentNetworkProxyId, body: unknown) {
    const config = readConfig(body, this.#saved[agent].url)
    const next = { ...this.#saved, [agent]: config }
    const temp = `${this.#file}.${process.pid}.tmp`
    try {
      fs.mkdirSync(path.dirname(this.#file), { recursive: true })
      fs.writeFileSync(temp, JSON.stringify(next, null, 2), { mode: 0o600 })
      fs.renameSync(temp, this.#file)
    } catch {
      fs.rmSync(temp, { force: true })
      throw new AgentNetworkProxyError('network_proxy_save_failed', 500)
    }
    this.#saved = next
  }

  env(agent: AgentNetworkProxyId) {
    const active = this.#active.get(agent)
    if (!active?.bridge && !active?.config.noProxy) return undefined
    return proxyEnvironment(active.config, active.bridge && `http://127.0.0.1:${active.bridge.port}`)
  }

  /** CLI login uses the saved settings and keeps its own bridge until the command ends. */
  async openSavedProxy(agent: AgentNetworkProxyId): Promise<AgentNetworkProxyConnection | undefined> {
    const config = this.#saved[agent]
    if (!config.url && !config.noProxy) return undefined
    const { bridge } = await this.#launch(config)
    return {
      env: proxyEnvironment(config, bridge && `http://127.0.0.1:${bridge.port}`),
      close: async () => {
        await bridge?.close(true)
      },
    }
  }

  async restart(agent: AgentNetworkProxyId, restart: () => Promise<void>) {
    if (this.#restarting.has(agent)) throw new AgentNetworkProxyError('agent_restart_running', 409)
    this.#restarting.add(agent)
    const previous = this.#active.get(agent)
    const config = this.#saved[agent]
    let next: ProxyLaunch | undefined
    try {
      next = await this.#launch(config)
      this.#active.set(agent, next)
      await restart()
    } catch {
      if (next) {
        if (previous) this.#active.set(agent, previous)
        else this.#active.delete(agent)
        // A failed start can leave a child configured for the new listener.
        await restart().catch(() => undefined)
        await next.bridge?.close(true).catch(() => undefined)
      }
      throw new AgentNetworkProxyError('agent_restart_failed', 502)
    } finally {
      this.#restarting.delete(agent)
    }
    await previous?.bridge?.close(true).catch(() => undefined)
  }

  async close() {
    await Promise.allSettled([...this.#active.values()].map(({ bridge }) => bridge?.close(true)))
  }

  async #launch(config: ProxyConfig): Promise<ProxyLaunch> {
    if (!config.url) return { config }
    // Codex's HTTP and WebSocket clients both accept an HTTP CONNECT proxy.
    // Keep upstream credentials and SOCKS handling in the Runner.
    const bridge = new Server({
      host: '127.0.0.1',
      port: 0,
      prepareRequestFunction: () => ({ upstreamProxyUrl: config.url }),
    })
    await bridge.listen()
    return { config, bridge }
  }
}
