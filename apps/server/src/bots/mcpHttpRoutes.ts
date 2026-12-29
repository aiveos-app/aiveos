import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { RefreshBotMcpTokenResponse } from '@aiveos/protocol'
import type { VerifyMcpTokenFailureReason } from './botTokens.js'
import { type BotMcpContext, handleBotMcpRpc, type JsonRpcRequest, MCP_PROTOCOL_VERSION } from './mcpServer.js'

export interface BotMcpHttpOptions extends BotMcpContext {
  hostRunnerId?: string
  verifyRunnerRelay?: (runnerId: string, runnerToken: string) => boolean
}

export function isStrictLoopbackRequest(req: FastifyRequest): boolean {
  const addr = req.raw.socket.remoteAddress
  const loopback = addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1'
  if (!loopback) return false
  if (req.headers['x-forwarded-for'] || req.headers.forwarded || req.headers['x-real-ip']) return false
  return true
}

function readAuthenticatedRunnerId(
  req: FastifyRequest,
  verifyRunnerRelay?: (runnerId: string, runnerToken: string) => boolean,
): string | undefined {
  if (!verifyRunnerRelay) return undefined
  const runnerId = typeof req.headers['x-aiveos-runner-id'] === 'string' ? req.headers['x-aiveos-runner-id'].trim() : ''
  const runnerToken =
    typeof req.headers['x-aiveos-runner-token'] === 'string' ? req.headers['x-aiveos-runner-token'].trim() : ''
  if (!runnerId || !runnerToken) return undefined
  return verifyRunnerRelay(runnerId, runnerToken) ? runnerId : undefined
}

function sendAuthFailure(reply: FastifyReply, reason: VerifyMcpTokenFailureReason | 'reuse_detected') {
  reply.header('cache-control', 'no-store')
  if (reason === 'loopback_required') return reply.code(403).send({ error: 'loopback_only' })
  if (reason === 'runner_mismatch') return reply.code(403).send({ error: 'runner_mismatch' })
  if (reason === 'external_disabled') return reply.code(403).send({ error: 'external_mcp_disabled' })
  if (reason === 'expired') return reply.code(401).send({ error: 'bot_mcp_token_expired' })
  if (reason === 'reuse_detected') return reply.code(401).send({ error: 'bot_mcp_token_reuse_detected' })
  return reply.code(401).send({ error: 'invalid_bot_mcp_token' })
}

function extractBearer(req: FastifyRequest): string | undefined {
  const auth = req.headers.authorization
  if (!auth?.startsWith('Bearer ')) return undefined
  return auth.slice(7).trim()
}

export function registerBotMcpRoutes(app: FastifyInstance, ctx: BotMcpHttpOptions, path = '/api/bot-mcp'): void {
  const verifyRequest = (req: FastifyRequest) => {
    const token = extractBearer(req)
    if (!token) return { ok: false as const, reason: 'invalid' as const }
    const authenticatedRunnerId = readAuthenticatedRunnerId(req, ctx.verifyRunnerRelay)
    const isStrictLoopback = isStrictLoopbackRequest(req)
    const clientIp = authenticatedRunnerId
      ? `runner:${authenticatedRunnerId}`
      : req.ip || req.raw.socket.remoteAddress || undefined
    return ctx.botStore.verifyMcpTokenDetailed(token, {
      isStrictLoopback,
      authenticatedRunnerId,
      hostRunnerId: ctx.hostRunnerId,
      clientIp,
    })
  }

  app.post(path, { bodyLimit: 256 * 1024 }, async (req, reply) => {
    const auth = verifyRequest(req)
    if (!auth.ok) return sendAuthFailure(reply, auth.reason)
    const body = req.body
    reply.header('cache-control', 'no-store').header('mcp-protocol-version', MCP_PROTOCOL_VERSION)
    if (Array.isArray(body)) {
      const responses: unknown[] = []
      for (const item of body) {
        const res = await handleBotMcpRpc(ctx, auth.bot, item as JsonRpcRequest)
        if (res.body !== undefined) responses.push(res.body)
      }
      return responses.length ? reply.code(200).send(responses) : reply.code(202).send()
    }
    const res = await handleBotMcpRpc(ctx, auth.bot, body as JsonRpcRequest)
    return res.body === undefined ? reply.code(res.status).send() : reply.code(res.status).send(res.body)
  })

  app.get(path, (req, reply) => {
    const auth = verifyRequest(req)
    if (!auth.ok) return sendAuthFailure(reply, auth.reason)
    return reply.header('cache-control', 'no-store').code(405).send({ error: 'use_post_streamable_http' })
  })

  app.delete(path, (req, reply) => {
    const auth = verifyRequest(req)
    if (!auth.ok) return sendAuthFailure(reply, auth.reason)
    return reply.header('cache-control', 'no-store').code(204).send()
  })

  // Self-refresh endpoint for external MCP clients (`abm_...`) before expiry (no browser OAuth needed).
  app.post<{ Body?: { ttlMs?: number; graceMs?: number } }>(
    `${path}/refresh`,
    { bodyLimit: 16 * 1024 },
    (req, reply) => {
      const token = extractBearer(req)
      if (!token) return sendAuthFailure(reply, 'invalid')
      try {
        const refreshed = ctx.botStore.refreshExternalToken(token, {
          ttlMs: req.body?.ttlMs,
          graceMs: req.body?.graceMs,
          clientIp: req.ip || req.raw.socket.remoteAddress || undefined,
        })
        if (!refreshed.ok) return sendAuthFailure(reply, refreshed.reason)
        const res: RefreshBotMcpTokenResponse = {
          mcpToken: refreshed.mcpToken,
          mcpTokenPrefix: refreshed.bot.mcpTokenPrefix,
          expiresAt: refreshed.expiresAt,
          ...(refreshed.graceUntil ? { graceUntil: refreshed.graceUntil } : {}),
        }
        return reply.header('cache-control', 'no-store').code(200).send(res)
      } catch (error) {
        const err = error as Error & { statusCode?: number }
        return reply
          .header('cache-control', 'no-store')
          .code(typeof err.statusCode === 'number' ? err.statusCode : 400)
          .send({ error: err.message })
      }
    },
  )

  // Silent session-token rotation for authenticated Runner relays or strict local loopback (`abs_...`).
  app.post<{ Body?: { token?: string } }>(`${path}/session-refresh`, { bodyLimit: 16 * 1024 }, (req, reply) => {
    const rawToken =
      typeof req.body?.token === 'string' && req.body.token.trim() ? req.body.token.trim() : extractBearer(req)
    if (!rawToken) return sendAuthFailure(reply, 'invalid')
    const authenticatedRunnerId = readAuthenticatedRunnerId(req, ctx.verifyRunnerRelay)
    const isStrictLoopback = isStrictLoopbackRequest(req)
    const refreshed = ctx.botStore.refreshSessionToken(rawToken, {
      isStrictLoopback,
      authenticatedRunnerId,
    })
    if (!refreshed.ok) return sendAuthFailure(reply, refreshed.reason)
    return reply.header('cache-control', 'no-store').code(200).send({
      token: refreshed.token,
      expiresAt: refreshed.expiresAt,
    })
  })
}
