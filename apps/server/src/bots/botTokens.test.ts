import Fastify from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'
import type { Config } from '../config.js'
import { BotStore } from './botStore.js'
import { configureBotMcpUplink, registerBotMcpRelayRoutes } from './hubMcpRelay.js'
import { BotLiveMirror } from './mirror.js'
import { registerBotRoutes } from './routes.js'
import type { BotPeerTransport } from './transport.js'

const dummyTransport: BotPeerTransport = {
  async request<T = unknown>() {
    return { status: 404, body: { error: 'unused' } as T }
  },
  subscribe: () => () => {},
}

const dummyConfig = {
  port: 0,
  host: '127.0.0.1',
  pin: '',
  authDisabled: true,
  trustProxy: false,
  logLevel: 'silent',
  stateDir: '',
  webDist: '',
  workspaceRoots: [process.cwd()],
  workspaceDefaultCwd: process.cwd(),
  workspaceMountedAccess: true,
  sessionTtlMs: 3600_000,
} as unknown as Config

function makeApp(opts?: { hostRunnerId?: string; verifyRunnerRelay?: (id: string, tok: string) => boolean }) {
  const hostRunnerId = opts?.hostRunnerId ?? 'hub-main'
  const botStore = new BotStore('hub', hostRunnerId)
  const mirror = new BotLiveMirror(botStore, dummyTransport)
  const app = Fastify({ logger: false })
  registerBotRoutes(app, dummyConfig, {
    hostMode: 'hub',
    hostRunnerId,
    botStore,
    mirror,
    transport: dummyTransport,
    verifyRunnerRelay: opts?.verifyRunnerRelay,
  })
  return { app, botStore, mirror }
}

const INIT_BODY = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }

describe('Bot MCP token TTL, rotation, revocation, and strict loopback isolation', () => {
  afterEach(() => {
    configureBotMcpUplink(undefined)
  })

  it('disables external MCP tokens by default and enforces strict loopback + proxy header rejection for session tokens', async () => {
    const { app, botStore, mirror } = makeApp({
      hostRunnerId: 'hub-main',
      verifyRunnerRelay: (id, tok) => id === 'runner-remote' && tok === 'secret-runner-token-1234567890abcdef',
    })
    await app.ready()
    try {
      const { bot, mcpToken } = botStore.createBot({ name: '内置助理' })
      expect(bot.externalMcpEnabled).toBe(false)
      expect(bot.mcpTokenExpiresAt).toBeUndefined()

      // External token is rejected by default
      const extBlocked = await app.inject({
        method: 'POST',
        url: '/api/bot-mcp',
        headers: { authorization: `Bearer ${mcpToken}` },
        payload: INIT_BODY,
      })
      expect(extBlocked.statusCode).toBe(403)
      expect(extBlocked.json().error).toBe('external_mcp_disabled')

      // Local built-in session token bound to hub-main
      const localSessionTok = botStore.issueSessionToken(bot.id, 'hub-main')

      // Strict native loopback succeeds
      const okLocal = await app.inject({
        method: 'POST',
        url: '/api/bot-mcp',
        remoteAddress: '127.0.0.1',
        headers: { authorization: `Bearer ${localSessionTok}` },
        payload: INIT_BODY,
      })
      expect(okLocal.statusCode).toBe(200)

      // Public remote IP is rejected with 403 loopback_only
      const publicBlocked = await app.inject({
        method: 'POST',
        url: '/api/bot-mcp',
        remoteAddress: '203.0.113.42',
        headers: { authorization: `Bearer ${localSessionTok}` },
        payload: INIT_BODY,
      })
      expect(publicBlocked.statusCode).toBe(403)
      expect(publicBlocked.json().error).toBe('loopback_only')

      // Reverse proxy headers on 127.0.0.1 are also rejected (prevents Nginx/Caddy loopback bypass)
      for (const proxyHeader of [
        { 'x-forwarded-for': '203.0.113.42' },
        { forwarded: 'for=203.0.113.42' },
        { 'x-real-ip': '203.0.113.42' },
      ]) {
        const proxyBlocked = await app.inject({
          method: 'POST',
          url: '/api/bot-mcp',
          remoteAddress: '127.0.0.1',
          headers: { authorization: `Bearer ${localSessionTok}`, ...proxyHeader },
          payload: INIT_BODY,
        })
        expect(proxyBlocked.statusCode).toBe(403)
        expect(proxyBlocked.json().error).toBe('loopback_only')
      }

      // Remote runner session token requires matching authenticated Runner relay
      const remoteSessionTok = botStore.issueSessionToken(bot.id, 'runner-remote')
      const forgedRunner = await app.inject({
        method: 'POST',
        url: '/api/bot-mcp',
        remoteAddress: '198.51.100.7',
        headers: {
          authorization: `Bearer ${remoteSessionTok}`,
          'x-aiveos-runner-id': 'runner-remote',
          'x-aiveos-runner-token': 'wrong-token',
        },
        payload: INIT_BODY,
      })
      expect(forgedRunner.statusCode).toBe(403)
      expect(forgedRunner.json().error).toBe('loopback_only')

      const validRelay = await app.inject({
        method: 'POST',
        url: '/api/bot-mcp',
        remoteAddress: '198.51.100.7',
        headers: {
          authorization: `Bearer ${remoteSessionTok}`,
          'x-aiveos-runner-id': 'runner-remote',
          'x-aiveos-runner-token': 'secret-runner-token-1234567890abcdef',
        },
        payload: INIT_BODY,
      })
      expect(validRelay.statusCode).toBe(200)

      // Mismatched runner trying to use hub-main's token via runner-remote relay is rejected
      const mismatched = await app.inject({
        method: 'POST',
        url: '/api/bot-mcp',
        remoteAddress: '198.51.100.7',
        headers: {
          authorization: `Bearer ${localSessionTok}`,
          'x-aiveos-runner-id': 'runner-remote',
          'x-aiveos-runner-token': 'secret-runner-token-1234567890abcdef',
        },
        payload: INIT_BODY,
      })
      expect(mismatched.statusCode).toBe(403)
      expect(mismatched.json().error).toBe('runner_mismatch')
    } finally {
      mirror.close()
      botStore.close()
      await app.close()
    }
  })

  it('supports external TTL, smooth rotation grace window, self-refresh reuse detection, and full revocation', async () => {
    const { app, botStore, mirror } = makeApp()
    await app.ready()
    try {
      const { bot } = botStore.createBot({ name: '外部集成助理' })

      // Reject out-of-range TTLs
      const badTtl = await app.inject({
        method: 'POST',
        url: `/api/bots/${bot.id}/rotate-token`,
        payload: { ttlMs: 1000 },
      })
      expect(badTtl.statusCode).toBe(400)

      // Generate first timed external token (10 minutes)
      const gen1 = await app.inject({
        method: 'POST',
        url: `/api/bots/${bot.id}/rotate-token`,
        payload: { ttlMs: 10 * 60_000, graceMs: 5 * 60_000 },
      })
      expect(gen1.statusCode).toBe(200)
      const first = gen1.json<{ mcpToken: string; expiresAt: number; bot: { externalMcpEnabled: boolean } }>()
      expect(first.bot.externalMcpEnabled).toBe(true)
      expect(first.expiresAt).toBeGreaterThan(Date.now())

      // Smooth rotate -> old token remains usable during grace window
      const gen2 = await app.inject({
        method: 'POST',
        url: `/api/bots/${bot.id}/rotate-token`,
        payload: { ttlMs: 15 * 60_000, graceMs: 5 * 60_000 },
      })
      expect(gen2.statusCode).toBe(200)
      const second = gen2.json<{ mcpToken: string; graceUntil?: number }>()
      expect(second.graceUntil).toBeGreaterThan(Date.now())

      // Previous token works during grace window
      const graceUse = await app.inject({
        method: 'POST',
        url: '/api/bot-mcp',
        remoteAddress: '203.0.113.55',
        headers: { authorization: `Bearer ${first.mcpToken}` },
        payload: INIT_BODY,
      })
      expect(graceUse.statusCode).toBe(200)

      // Calling /api/bot-mcp/refresh with the superseded grace token triggers reuse detection and clears grace
      const reuseAttempt = await app.inject({
        method: 'POST',
        url: '/api/bot-mcp/refresh',
        headers: { authorization: `Bearer ${first.mcpToken}` },
      })
      expect(reuseAttempt.statusCode).toBe(401)
      expect(reuseAttempt.json().error).toBe('bot_mcp_token_reuse_detected')

      // After reuse detection, the old grace token no longer works at all
      const afterReuse = await app.inject({
        method: 'POST',
        url: '/api/bot-mcp',
        headers: { authorization: `Bearer ${first.mcpToken}` },
        payload: INIT_BODY,
      })
      expect(afterReuse.statusCode).toBe(401)

      // Self-refresh using the active current token succeeds and issues a third token + grace window
      const selfRefreshed = await app.inject({
        method: 'POST',
        url: '/api/bot-mcp/refresh',
        remoteAddress: '198.51.100.99',
        headers: { authorization: `Bearer ${second.mcpToken}` },
      })
      expect(selfRefreshed.statusCode).toBe(200)
      const third = selfRefreshed.json<{ mcpToken: string; expiresAt: number; graceUntil?: number }>()
      expect(third.mcpToken.startsWith('abm_')).toBe(true)
      expect(third.graceUntil).toBeGreaterThan(Date.now())

      // Using the new third token immediately retires the second grace token
      const useThird = await app.inject({
        method: 'POST',
        url: '/api/bot-mcp',
        remoteAddress: '198.51.100.99',
        headers: { authorization: `Bearer ${third.mcpToken}` },
        payload: INIT_BODY,
      })
      expect(useThird.statusCode).toBe(200)
      const retiredSecond = await app.inject({
        method: 'POST',
        url: '/api/bot-mcp',
        headers: { authorization: `Bearer ${second.mcpToken}` },
        payload: INIT_BODY,
      })
      expect(retiredSecond.statusCode).toBe(401)

      // Audit metadata records recent usage & IP
      const refreshedBot = botStore.getBot(bot.id)
      expect(refreshedBot?.mcpLastUsedAt).toBeTypeOf('number')
      expect(refreshedBot?.mcpLastIp).toBe('198.51.100.99')

      // Emergency full revoke disables external access and revokes all session tokens
      const sessionTok = botStore.issueSessionToken(bot.id, 'hub-main')
      const revoked = await app.inject({
        method: 'POST',
        url: `/api/bots/${bot.id}/revoke-token`,
        payload: { revokeSessionTokens: true },
      })
      expect(revoked.statusCode).toBe(200)
      expect(revoked.json<{ revokedSessions: number; bot: { externalMcpEnabled: boolean } }>()).toMatchObject({
        revokedSessions: 1,
        bot: { externalMcpEnabled: false },
      })
      const afterRevokeExt = await app.inject({
        method: 'POST',
        url: '/api/bot-mcp',
        headers: { authorization: `Bearer ${third.mcpToken}` },
        payload: INIT_BODY,
      })
      expect(afterRevokeExt.statusCode).toBe(401)
      const afterRevokeSess = await app.inject({
        method: 'POST',
        url: '/api/bot-mcp',
        remoteAddress: '127.0.0.1',
        headers: { authorization: `Bearer ${sessionTok}` },
        payload: INIT_BODY,
      })
      expect(afterRevokeSess.statusCode).toBe(401)
    } finally {
      mirror.close()
      botStore.close()
      await app.close()
    }
  })

  it('silently refreshes expired session tokens through Runner loopback relay', async () => {
    const runnerId = 'runner-auto-refresh'
    const runnerToken = 'runner-secret-token-abcdef1234567890'
    const {
      app: hub,
      botStore,
      mirror,
    } = makeApp({
      hostRunnerId: 'hub-main',
      verifyRunnerRelay: (id, tok) => id === runnerId && tok === runnerToken,
    })
    const runnerApp = Fastify({ logger: false })
    registerBotMcpRelayRoutes(runnerApp)

    const hubAddr = await hub.listen({ host: '127.0.0.1', port: 0 })
    const runnerAddr = await runnerApp.listen({ host: '127.0.0.1', port: 0 })
    configureBotMcpUplink({ hubUrl: hubAddr.replace(/^http/, 'ws'), runnerId, token: runnerToken })

    try {
      const { bot } = botStore.createBot({ name: '自动续签助理' })
      // Issue an already-expired session token (-1000 ms)
      const expiredSessionTok = botStore.issueSessionToken(bot.id, runnerId, -1000)

      // Direct call to Hub with Runner credentials fails with bot_mcp_token_expired
      const directExpired = await fetch(`${hubAddr}/api/bot-mcp`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${expiredSessionTok}`,
          'content-type': 'application/json',
          'x-aiveos-runner-id': runnerId,
          'x-aiveos-runner-token': runnerToken,
        },
        body: JSON.stringify(INIT_BODY),
      })
      expect(directExpired.status).toBe(401)
      expect((await directExpired.json()) as { error: string }).toMatchObject({ error: 'bot_mcp_token_expired' })

      // Proxy header on Runner loopback relay is rejected
      const proxyBlocked = await fetch(`${runnerAddr}/api/bot-mcp-relay`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${expiredSessionTok}`,
          'content-type': 'application/json',
          'x-forwarded-for': '203.0.113.10',
        },
        body: JSON.stringify(INIT_BODY),
      })
      expect(proxyBlocked.status).toBe(403)

      // Calling Runner loopback relay silently refreshes the expired token and succeeds transparently!
      const relayed1 = await fetch(`${runnerAddr}/api/bot-mcp-relay`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${expiredSessionTok}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(INIT_BODY),
      })
      expect(relayed1.status).toBe(200)
      expect(((await relayed1.json()) as { result: { serverInfo: { name: string } } }).result.serverInfo.name).toBe(
        'aiveos-bot-mcp',
      )

      // Subsequent calls with the original local token keep working using the cached refreshed token
      const relayed2 = await fetch(`${runnerAddr}/api/bot-mcp-relay`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${expiredSessionTok}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
      })
      expect(relayed2.status).toBe(200)
    } finally {
      configureBotMcpUplink(undefined)
      await runnerApp.close()
      mirror.close()
      botStore.close()
      await hub.close()
    }
  })
})
