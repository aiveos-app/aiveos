import crypto from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { LoginResponse, MediaTicketResponse, MeResponse, PairingCodeResponse } from '@aiveos/protocol'
import type { Config } from '../config.js'
import { bumpSessionVersion, verifyPin } from '../config.js'
import { cookieOptions, COOKIE_NAME, signMediaTicket, signSession, verifySession } from '../auth/jwt.js'
import { extractSessionToken } from '../auth/requestAuth.js'
import { RateLimiter } from '../auth/rateLimit.js'
import { requireAuth } from './guards.js'

const PAIRING_CODE_TTL_MS = 60_000
const MAX_PAIRING_CODES = 20

export function registerAuthRoutes(
  app: FastifyInstance,
  config: Config,
  onLogout?: (session: string | undefined, all: boolean) => void,
): void {
  // A PIN chosen via AIVEOS_PIN can be short, so it is only safe behind a throttle.
  const limiter = new RateLimiter({ max: 5, windowMs: 60_000, blockMs: 5 * 60_000 })
  const pairingLimiter = new RateLimiter({ max: 10, windowMs: 60_000, blockMs: 5 * 60_000 })
  const pairingCodes = new Map<string, { expiresAt: number; version: number }>()

  const sweepPairingCodes = () => {
    const now = Date.now()
    for (const [code, entry] of pairingCodes) {
      if (entry.expiresAt <= now || entry.version !== config.sessionVersion) pairingCodes.delete(code)
    }
  }

  const sweep = setInterval(() => {
    limiter.sweep()
    pairingLimiter.sweep()
    sweepPairingCodes()
  }, 60_000)
  sweep.unref?.()
  app.addHook('onClose', async () => {
    clearInterval(sweep)
    pairingCodes.clear()
  })

  app.post<{ Body: { pin?: string; tokenMode?: boolean } }>('/api/auth/login', async (req, reply) => {
    const wantsToken = req.headers['x-aiveos-auth'] === 'bearer' || req.body?.tokenMode === true
    if (config.authDisabled) {
      const { token, expiresAt } = signSession(config)
      reply.setCookie(COOKIE_NAME, token, cookieOptions(config, config.sessionTtlMs))
      return (wantsToken ? { ok: true, expiresAt, token } : { ok: true, expiresAt }) satisfies LoginResponse
    }

    const key = req.ip
    const verdict = limiter.check(key)
    if (!verdict.allowed) {
      reply.header('Retry-After', Math.ceil(verdict.retryAfterMs / 1000))
      return reply.code(429).send({ error: 'too many attempts, try again later' })
    }

    const pin = req.body?.pin
    if (typeof pin !== 'string' || !config.pinHash) {
      return reply.code(400).send({ error: 'pin is required' })
    }

    if (!verifyPin(pin, config.pinHash)) {
      req.log.warn({ ip: key }, 'failed login attempt')
      return reply.code(401).send({ error: 'incorrect PIN' })
    }

    limiter.reset(key)
    // Deliberately does NOT bump the session generation: several devices may
    // stay signed in at once. Only a PIN change or "log out all devices"
    // revokes existing tokens.
    const { token, expiresAt } = signSession(config)
    reply.setCookie(COOKIE_NAME, token, cookieOptions(config, config.sessionTtlMs))
    return (wantsToken ? { ok: true, expiresAt, token } : { ok: true, expiresAt }) satisfies LoginResponse
  })

  app.post('/api/auth/logout', async (req, reply) => {
    onLogout?.(extractSessionToken(req), false)
    reply.clearCookie(COOKIE_NAME, { path: '/' })
    return { ok: true }
  })

  // Revokes every token, including the caller's own. Requires a session so an
  // unauthenticated request cannot log the owner out at will.
  app.post('/api/auth/logout-all', { preHandler: requireAuth(config) }, async (_req, reply) => {
    bumpSessionVersion(config)
    pairingCodes.clear()
    onLogout?.(undefined, true)
    reply.clearCookie(COOKIE_NAME, { path: '/' })
    return { ok: true }
  })

  app.post('/api/auth/media-ticket', { preHandler: requireAuth(config) }, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store')
    return signMediaTicket(config) satisfies MediaTicketResponse
  })

  // Issues a single-use, 60-second pairing code for QR code mobile sign-in.
  app.post('/api/auth/pairing-code', { preHandler: requireAuth(config) }, async (_req, reply) => {
    sweepPairingCodes()
    while (pairingCodes.size >= MAX_PAIRING_CODES) {
      const oldest = pairingCodes.keys().next().value
      if (!oldest) break
      pairingCodes.delete(oldest)
    }
    const code = crypto.randomBytes(24).toString('base64url')
    const expiresAt = Date.now() + PAIRING_CODE_TTL_MS
    pairingCodes.set(code, { expiresAt, version: config.sessionVersion })
    reply.header('Cache-Control', 'no-store')
    return { code, expiresAt } satisfies PairingCodeResponse
  })

  // Exchanges a single-use pairing code for a normal session JWT (Bearer + cookie).
  app.post<{ Body: { code?: string } }>('/api/auth/pairing-exchange', async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    const key = req.ip
    const verdict = pairingLimiter.check(key)
    if (!verdict.allowed) {
      reply.header('Retry-After', Math.ceil(verdict.retryAfterMs / 1000))
      return reply.code(429).send({ error: 'too many attempts, try again later' })
    }

    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : ''
    if (!code) return reply.code(400).send({ error: 'code is required' })

    const entry = pairingCodes.get(code)
    // Consume unconditionally so a code can never be replayed.
    pairingCodes.delete(code)
    if (!entry || entry.expiresAt <= Date.now() || entry.version !== config.sessionVersion) {
      return reply.code(401).send({ error: 'pairing_code_invalid' })
    }

    pairingLimiter.reset(key)
    const { token, expiresAt } = signSession(config)
    reply.setCookie(COOKIE_NAME, token, cookieOptions(config, config.sessionTtlMs))
    return { ok: true, expiresAt, token } satisfies LoginResponse
  })

  app.get('/api/auth/me', { preHandler: requireAuth(config) }, async () => {
    return { authenticated: true } satisfies MeResponse
  })

  // Unauthenticated: lets the login screen know whether a PIN is even needed.
  app.get('/api/auth/mode', async () => ({ authDisabled: config.authDisabled }))
}

export function currentSession(config: Config, cookie: string | undefined) {
  return verifySession(config, cookie)
}
