/**
 * Loopback MCP relay on Runner processes.
 *
 * Local Agent CLIs speak plain HTTP to `127.0.0.1:<runnerPort>/api/bot-mcp-relay`.
 * This relay verifies strict loopback (no proxy headers), attaches the Runner's
 * authenticated uplink credentials so Hub enforces runner-bound `abs_...` tokens,
 * and silently rotates expired session tokens via `/api/bot-mcp/session-refresh`.
 */
import type { FastifyInstance } from 'fastify'
import { Agent, fetch as undiciFetch } from 'undici'
import { isStrictLoopbackRequest } from './mcpHttpRoutes.js'

export interface BotMcpUplinkConfig {
  hubUrl: string
  runnerId?: string
  token?: string
  ca?: Buffer
}

const RELAY_TIMEOUT_MS = 30_000
const RELAY_BODY_LIMIT = 256 * 1024
const MAX_REFRESHED_TOKENS = 128

let uplink: BotMcpUplinkConfig | undefined
let dispatcher: Agent | undefined
const refreshedTokens = new Map<string, string>()
const refreshInFlight = new Map<string, Promise<string | undefined>>()

function toHttpHubOrigin(hubUrl: string): string {
  const parsed = new URL(hubUrl)
  parsed.protocol = parsed.protocol === 'wss:' ? 'https:' : 'http:'
  parsed.pathname = ''
  parsed.search = ''
  parsed.hash = ''
  return parsed.origin
}

function rememberRefreshedToken(original: string, next: string): void {
  if (refreshedTokens.size >= MAX_REFRESHED_TOKENS && !refreshedTokens.has(original)) {
    const oldest = refreshedTokens.keys().next().value
    if (oldest) refreshedTokens.delete(oldest)
  }
  refreshedTokens.set(original, next)
}

function runnerHeaders(cfg: BotMcpUplinkConfig): Record<string, string> {
  return cfg.runnerId && cfg.token ? { 'x-aiveos-runner-id': cfg.runnerId, 'x-aiveos-runner-token': cfg.token } : {}
}

async function refreshExpiredSessionToken(
  cfg: BotMcpUplinkConfig,
  originalToken: string,
  currentToken: string,
): Promise<string | undefined> {
  const existing = refreshInFlight.get(originalToken)
  if (existing) return existing
  const promise = (async () => {
    try {
      const res = await undiciFetch(`${toHttpHubOrigin(cfg.hubUrl)}/api/bot-mcp/session-refresh`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...runnerHeaders(cfg),
        },
        body: JSON.stringify({ token: currentToken }),
        signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
        ...(dispatcher ? { dispatcher } : {}),
      })
      if (!res.ok) return undefined
      const payload = (await res.json()) as { token?: unknown }
      if (typeof payload?.token !== 'string' || !payload.token.startsWith('abs_')) return undefined
      rememberRefreshedToken(originalToken, payload.token)
      return payload.token
    } catch {
      return undefined
    } finally {
      refreshInFlight.delete(originalToken)
    }
  })()
  refreshInFlight.set(originalToken, promise)
  return promise
}

export function configureBotMcpUplink(config: BotMcpUplinkConfig | undefined): void {
  void dispatcher?.close().catch(() => {})
  dispatcher = undefined
  uplink = config
  refreshedTokens.clear()
  refreshInFlight.clear()
  if (config?.ca) {
    dispatcher = new Agent({ connect: { ca: config.ca } })
  }
}

export function hasBotMcpUplink(): boolean {
  return Boolean(uplink)
}

export function registerBotMcpRelayRoutes(app: FastifyInstance, path = '/api/bot-mcp-relay'): void {
  app.all(path, { bodyLimit: RELAY_BODY_LIMIT }, async (req, reply) => {
    if (!isStrictLoopbackRequest(req)) {
      return reply.header('cache-control', 'no-store').code(403).send({ error: 'loopback_only' })
    }
    if (!uplink) {
      return reply.header('cache-control', 'no-store').code(503).send({ error: 'hub_mcp_uplink_unavailable' })
    }
    const auth = req.headers.authorization
    if (!auth?.startsWith('Bearer ')) {
      return reply.header('cache-control', 'no-store').code(401).send({ error: 'invalid_bot_mcp_token' })
    }
    const originalToken = auth.slice(7).trim()
    const currentToken = refreshedTokens.get(originalToken) ?? originalToken
    const targetUrl = `${toHttpHubOrigin(uplink.hubUrl)}/api/bot-mcp`
    const hasBody = req.method === 'POST' && req.body !== undefined
    const bodyString = hasBody ? (typeof req.body === 'string' ? req.body : JSON.stringify(req.body)) : undefined
    const cfg = uplink

    const forward = (bearerToken: string) =>
      undiciFetch(targetUrl, {
        method: req.method,
        headers: {
          authorization: `Bearer ${bearerToken}`,
          ...runnerHeaders(cfg),
          ...(hasBody ? { 'content-type': 'application/json' } : {}),
          ...(typeof req.headers.accept === 'string' ? { accept: req.headers.accept } : {}),
        },
        ...(bodyString !== undefined ? { body: bodyString } : {}),
        signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
        ...(dispatcher ? { dispatcher } : {}),
      })

    try {
      let upstream = await forward(currentToken)
      let text = await upstream.text()
      if (upstream.status === 401 && currentToken.startsWith('abs_') && text.includes('bot_mcp_token_expired')) {
        const nextToken = await refreshExpiredSessionToken(cfg, originalToken, currentToken)
        if (nextToken) {
          upstream = await forward(nextToken)
          text = await upstream.text()
        }
      }
      reply.header('cache-control', 'no-store')
      const protocolVersion = upstream.headers.get('mcp-protocol-version')
      if (protocolVersion) reply.header('mcp-protocol-version', protocolVersion)
      const contentType = upstream.headers.get('content-type')
      if (contentType) reply.header('content-type', contentType)
      return text ? reply.code(upstream.status).send(text) : reply.code(upstream.status).send()
    } catch (error) {
      return reply
        .header('cache-control', 'no-store')
        .code(502)
        .send({ error: 'hub_mcp_relay_failed', detail: (error as Error).message })
    }
  })
}
