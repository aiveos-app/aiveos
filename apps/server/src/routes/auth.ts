import crypto from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type {
  LoginResponse,
  MediaTicketResponse,
  MeResponse,
  PairingCodeResponse,
  QrLoginChallengeResponse,
  QrLoginPollResponse,
} from '@aiveos/protocol'
import type { Config } from '../config.js'
import { bumpSessionVersion, verifyPin } from '../config.js'
import { cookieOptions, COOKIE_NAME, signMediaTicket, signSession, verifySession } from '../auth/jwt.js'
import { extractSessionToken } from '../auth/requestAuth.js'
import { RateLimiter } from '../auth/rateLimit.js'
import { requireAuth } from './guards.js'

const PAIRING_CODE_TTL_MS = 60_000
const MAX_PAIRING_CODES = 20
const QR_LOGIN_TTL_MS = 120_000
const MAX_QR_LOGINS = 50

interface QrLoginEntry {
  secretHash: Buffer
  expiresAt: number
  status: 'pending' | 'approved'
  version?: number
}

function sha256(value: string): Buffer {
  return crypto.createHash('sha256').update(value).digest()
}

export function registerAuthRoutes(
  app: FastifyInstance,
  config: Config,
  onLogout?: (session: string | undefined, all: boolean) => void,
): void {
  // A PIN chosen via AIVEOS_PIN can be short, so it is only safe behind a throttle.
  const limiter = new RateLimiter({ max: 5, windowMs: 60_000, blockMs: 5 * 60_000 })
  const pairingLimiter = new RateLimiter({ max: 10, windowMs: 60_000, blockMs: 5 * 60_000 })
  const qrCreateLimiter = new RateLimiter({ max: 12, windowMs: 60_000, blockMs: 5 * 60_000 })
  const qrPollLimiter = new RateLimiter({ max: 90, windowMs: 60_000, blockMs: 60_000 })
  const pairingCodes = new Map<string, { expiresAt: number; version: number }>()
  const qrLogins = new Map<string, QrLoginEntry>()

  const sweepPairingCodes = () => {
    const now = Date.now()
    for (const [code, entry] of pairingCodes) {
      if (entry.expiresAt <= now || entry.version !== config.sessionVersion) pairingCodes.delete(code)
    }
    for (const [id, entry] of qrLogins) {
      if (entry.expiresAt <= now || (entry.version !== undefined && entry.version !== config.sessionVersion)) {
        qrLogins.delete(id)
      }
    }
  }

  const sweep = setInterval(() => {
    limiter.sweep()
    pairingLimiter.sweep()
    qrCreateLimiter.sweep()
    qrPollLimiter.sweep()
    sweepPairingCodes()
  }, 60_000)
  sweep.unref?.()
  app.addHook('onClose', async () => {
    clearInterval(sweep)
    pairingCodes.clear()
    qrLogins.clear()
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
    qrLogins.clear()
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

  // Starts a reverse QR login challenge for TV / car / desktop browsers.
  app.post('/api/auth/qr-login', async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    const verdict = qrCreateLimiter.check(req.ip)
    if (!verdict.allowed) {
      reply.header('Retry-After', Math.ceil(verdict.retryAfterMs / 1000))
      return reply.code(429).send({ error: 'too many attempts, try again later' })
    }
    sweepPairingCodes()
    while (qrLogins.size >= MAX_QR_LOGINS) {
      const oldest = qrLogins.keys().next().value
      if (!oldest) break
      qrLogins.delete(oldest)
    }
    const id = crypto.randomBytes(16).toString('base64url')
    const secret = crypto.randomBytes(24).toString('base64url')
    const expiresAt = Date.now() + QR_LOGIN_TTL_MS
    qrLogins.set(id, { secretHash: sha256(secret), expiresAt, status: 'pending' })
    return { id, secret, expiresAt } satisfies QrLoginChallengeResponse
  })

  // Called by an already-authenticated mobile app after scanning the QR login code.
  app.post<{ Body: { id?: string } }>(
    '/api/auth/qr-login/approve',
    { preHandler: requireAuth(config) },
    async (req, reply) => {
      reply.header('Cache-Control', 'no-store')
      const id = typeof req.body?.id === 'string' ? req.body.id.trim() : ''
      if (!id) return reply.code(400).send({ error: 'id is required' })
      const entry = qrLogins.get(id)
      if (!entry || entry.expiresAt <= Date.now() || entry.status !== 'pending') {
        qrLogins.delete(id)
        return reply.code(404).send({ error: 'qr_login_expired' })
      }
      entry.status = 'approved'
      entry.version = config.sessionVersion
      return { ok: true as const }
    },
  )

  // Polled by the waiting browser with its private secret to claim the httpOnly session cookie.
  app.post<{ Body: { id?: string; secret?: string } }>('/api/auth/qr-login/poll', async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    const verdict = qrPollLimiter.check(req.ip)
    if (!verdict.allowed) {
      reply.header('Retry-After', Math.ceil(verdict.retryAfterMs / 1000))
      return reply.code(429).send({ error: 'too many attempts, try again later' })
    }
    const id = typeof req.body?.id === 'string' ? req.body.id.trim() : ''
    const secret = typeof req.body?.secret === 'string' ? req.body.secret : ''
    if (!id || !secret) return reply.code(400).send({ error: 'id and secret are required' })

    const entry = qrLogins.get(id)
    if (!entry || entry.expiresAt <= Date.now()) {
      qrLogins.delete(id)
      return { status: 'expired' } satisfies QrLoginPollResponse
    }

    const candidateHash = sha256(secret)
    if (candidateHash.length !== entry.secretHash.length || !crypto.timingSafeEqual(candidateHash, entry.secretHash)) {
      return reply.code(401).send({ error: 'invalid_qr_secret' })
    }

    if (entry.status === 'pending') {
      return { status: 'pending' } satisfies QrLoginPollResponse
    }

    qrLogins.delete(id)
    if (entry.version !== config.sessionVersion) {
      return { status: 'expired' } satisfies QrLoginPollResponse
    }
    const { token, expiresAt } = signSession(config)
    reply.setCookie(COOKIE_NAME, token, cookieOptions(config, config.sessionTtlMs))
    return { status: 'approved', expiresAt } satisfies QrLoginPollResponse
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
