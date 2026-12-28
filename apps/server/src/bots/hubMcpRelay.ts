/**
 * Loopback MCP relay on Runner processes.
 *
 * Why this exists:
 * On a distributed Hub (both local Runner under self-signed Hub TLS and remote
 * Runners across LAN/WAN without an explicit `AIVEOS_PUBLIC_ORIGIN`), local
 * Agent CLIs (Codex/Claude/OpenCode/Antigravity) cannot reliably reach Hub's
 * `/api/bot-mcp` directly due to private CA certificates or unreachable hosts.
 *
 * Mounting a loopback-only HTTP relay on the Runner lets every local Agent
 * speak plain HTTP to `127.0.0.1:<runnerPort>/api/bot-mcp-relay`, while this
 * relay forwards the authenticated request to the Hub using the Runner's
 * already-verified `hubUrl` and private CA bundle.
 */
import type { FastifyInstance } from 'fastify'
import { Agent, fetch as undiciFetch } from 'undici'

export interface BotMcpUplinkConfig {
  hubUrl: string
  ca?: Buffer
}

const RELAY_TIMEOUT_MS = 30_000
const RELAY_BODY_LIMIT = 256 * 1024

let uplink: BotMcpUplinkConfig | undefined
let dispatcher: Agent | undefined

function toHttpHubOrigin(hubUrl: string): string {
  const parsed = new URL(hubUrl)
  parsed.protocol = parsed.protocol === 'wss:' ? 'https:' : 'http:'
  parsed.pathname = ''
  parsed.search = ''
  parsed.hash = ''
  return parsed.origin
}

export function configureBotMcpUplink(config: BotMcpUplinkConfig | undefined): void {
  void dispatcher?.close().catch(() => {})
  dispatcher = undefined
  uplink = config
  if (config?.ca) {
    dispatcher = new Agent({ connect: { ca: config.ca } })
  }
}

export function hasBotMcpUplink(): boolean {
  return Boolean(uplink)
}

export function registerBotMcpRelayRoutes(app: FastifyInstance, path = '/api/bot-mcp-relay'): void {
  const isLoopback = (addr: string | undefined) => addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1'

  app.all(path, { bodyLimit: RELAY_BODY_LIMIT }, async (req, reply) => {
    if (!isLoopback(req.raw.socket.remoteAddress)) {
      return reply.header('cache-control', 'no-store').code(403).send({ error: 'loopback_only' })
    }
    if (!uplink) {
      return reply.header('cache-control', 'no-store').code(503).send({ error: 'hub_mcp_uplink_unavailable' })
    }
    const auth = req.headers.authorization
    if (!auth?.startsWith('Bearer ')) {
      return reply.header('cache-control', 'no-store').code(401).send({ error: 'invalid_bot_mcp_token' })
    }
    const targetUrl = `${toHttpHubOrigin(uplink.hubUrl)}/api/bot-mcp`
    const hasBody = req.method === 'POST' && req.body !== undefined
    try {
      const upstream = await undiciFetch(targetUrl, {
        method: req.method,
        headers: {
          authorization: auth,
          ...(hasBody ? { 'content-type': 'application/json' } : {}),
          ...(typeof req.headers.accept === 'string' ? { accept: req.headers.accept } : {}),
        },
        ...(hasBody ? { body: typeof req.body === 'string' ? req.body : JSON.stringify(req.body) } : {}),
        signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
        ...(dispatcher ? { dispatcher } : {}),
      })
      reply.header('cache-control', 'no-store')
      const protocolVersion = upstream.headers.get('mcp-protocol-version')
      if (protocolVersion) reply.header('mcp-protocol-version', protocolVersion)
      const contentType = upstream.headers.get('content-type')
      if (contentType) reply.header('content-type', contentType)
      const text = await upstream.text()
      return text ? reply.code(upstream.status).send(text) : reply.code(upstream.status).send()
    } catch (error) {
      return reply
        .header('cache-control', 'no-store')
        .code(502)
        .send({ error: 'hub_mcp_relay_failed', detail: (error as Error).message })
    }
  })
}
