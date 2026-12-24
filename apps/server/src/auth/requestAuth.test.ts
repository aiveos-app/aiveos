import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import { afterEach, describe, expect, it } from 'vitest'
import type { Config } from '../config.js'
import { registerAuthRoutes } from '../routes/auth.js'
import { registerDeviceRoutes } from '../routes/devices.js'
import { requireAuth } from '../routes/guards.js'
import { signMediaTicket, signSession } from './jwt.js'
import { registerNativeCors, stripTicketQuery } from './requestAuth.js'

const tempDirs: string[] = []

function makeConfig(overrides: Partial<Config> = {}): Config {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-mobile-auth-'))
  tempDirs.push(dir)
  return {
    host: '127.0.0.1',
    port: 0,
    authDisabled: false,
    secret: 'test-secret-key-at-least-32-bytes-long',
    sessionVersion: 1,
    sessionTtlMs: 60_000,
    pinHash: undefined,
    trustProxy: false,
    logLevel: 'silent',
    stateDir: dir,
    agentsDir: dir,
    workspaceRoots: [dir],
    workspaceDefaultCwd: dir,
    workspaceMountedAccess: false,
    webDist: path.join(dir, 'nonexistent'),
    codex: { port: 0 },
    opencode: { port: 0 },
    terminal: { enabled: false, shell: '', idleTimeoutMs: 60_000 },
    ...overrides,
  } as Config
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  delete process.env.AIVEOS_ALLOW_NATIVE_ORIGINS
})

describe('mobile bearer auth, media tickets, CORS, and push tokens', () => {
  it('accepts Bearer JWT on protected routes and rejects invalid tokens', async () => {
    const config = makeConfig()
    const app = Fastify()
    await app.register(cookie)
    registerAuthRoutes(app, config)
    const { token } = signSession(config)

    const ok = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${token}` },
    })
    expect(ok.statusCode).toBe(200)

    const bad = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: 'Bearer invalid-token' },
    })
    expect(bad.statusCode).toBe(401)
    await app.close()
  })

  it('scopes media tickets strictly to media/download GET routes and revokes on sessionVersion bump', async () => {
    const config = makeConfig()
    const app = Fastify()
    await app.register(cookie)
    const auth = { preHandler: requireAuth(config) }
    app.get('/api/images/:id', auth, async () => ({ ok: true }))
    app.get('/api/sessions', auth, async () => ({ ok: true }))

    const { ticket } = signMediaTicket(config)

    const allowed = await app.inject({ method: 'GET', url: `/api/images/abc.png?ticket=${encodeURIComponent(ticket)}` })
    expect(allowed.statusCode).toBe(200)

    const deniedRoute = await app.inject({
      method: 'GET',
      url: `/api/sessions?ticket=${encodeURIComponent(ticket)}`,
    })
    expect(deniedRoute.statusCode).toBe(401)

    config.sessionVersion += 1
    const revoked = await app.inject({ method: 'GET', url: `/api/images/abc.png?ticket=${encodeURIComponent(ticket)}` })
    expect(revoked.statusCode).toBe(401)
    await app.close()
  })

  it('allows native origins with CORS headers and never enables Allow-Credentials', async () => {
    const config = makeConfig({ authDisabled: true })
    const app = Fastify()
    await app.register(cookie)
    registerNativeCors(app)
    registerAuthRoutes(app, config)

    const preflight = await app.inject({
      method: 'OPTIONS',
      url: '/api/auth/mode',
      headers: { origin: 'capacitor://localhost' },
    })
    expect(preflight.statusCode).toBe(204)
    expect(preflight.headers['access-control-allow-origin']).toBe('capacitor://localhost')
    expect(preflight.headers['access-control-allow-credentials']).toBeUndefined()

    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { origin: 'capacitor://localhost', 'x-aiveos-auth': 'bearer' },
      payload: {},
    })
    expect(login.statusCode).toBe(200)
    expect(typeof login.json().token).toBe('string')

    const browserLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: {},
    })
    expect(browserLogin.json().token).toBeUndefined()
    await app.close()
  })

  it('registers and deletes mobile push tokens and strips ticket query cleanly', async () => {
    const config = makeConfig()
    const app = Fastify()
    await app.register(cookie)
    registerDeviceRoutes(app, config)
    const { token } = signSession(config)

    const save = await app.inject({
      method: 'POST',
      url: '/api/devices/push-token',
      headers: { authorization: `Bearer ${token}` },
      payload: { platform: 'android', token: 'fcm-token-123', deviceId: 'dev-1' },
    })
    expect(save.statusCode).toBe(200)

    const del = await app.inject({
      method: 'DELETE',
      url: '/api/devices/push-token',
      headers: { authorization: `Bearer ${token}` },
      payload: { token: 'fcm-token-123' },
    })
    expect(del.statusCode).toBe(200)

    expect(stripTicketQuery('/api/images/a.png?ticket=xyz')).toBe('/api/images/a.png')
    expect(stripTicketQuery('/api/files/image?path=a.png&ticket=xyz')).toBe('/api/files/image?path=a.png')
    await app.close()
  })

  it('issues 60s single-use pairing codes that exchange once for a valid JWT and reject replay', async () => {
    const config = makeConfig()
    const app = Fastify()
    await app.register(cookie)
    registerAuthRoutes(app, config)
    const { token } = signSession(config)

    const unauth = await app.inject({ method: 'POST', url: '/api/auth/pairing-code' })
    expect(unauth.statusCode).toBe(401)

    const issued = await app.inject({
      method: 'POST',
      url: '/api/auth/pairing-code',
      headers: { authorization: `Bearer ${token}` },
    })
    expect(issued.statusCode).toBe(200)
    const { code, expiresAt } = issued.json() as { code: string; expiresAt: number }
    expect(code.length).toBeGreaterThanOrEqual(24)
    expect(expiresAt).toBeGreaterThan(Date.now() + 50_000)

    const exchanged = await app.inject({
      method: 'POST',
      url: '/api/auth/pairing-exchange',
      payload: { code },
    })
    expect(exchanged.statusCode).toBe(200)
    const mobileToken = exchanged.json().token as string
    expect(typeof mobileToken).toBe('string')

    const me = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${mobileToken}` },
    })
    expect(me.statusCode).toBe(200)

    // Replaying the same code must fail.
    const replay = await app.inject({
      method: 'POST',
      url: '/api/auth/pairing-exchange',
      payload: { code },
    })
    expect(replay.statusCode).toBe(401)
    await app.close()
  })

  it('completes reverse QR login (TV/car browser polls, authenticated phone approves, browser claims cookie once)', async () => {
    const config = makeConfig()
    const app = Fastify()
    await app.register(cookie)
    registerAuthRoutes(app, config)
    const { token } = signSession(config)

    const start = await app.inject({ method: 'POST', url: '/api/auth/qr-login' })
    expect(start.statusCode).toBe(200)
    const { id, secret } = start.json() as { id: string; secret: string }

    const poll1 = await app.inject({ method: 'POST', url: '/api/auth/qr-login/poll', payload: { id, secret } })
    expect(poll1.json().status).toBe('pending')

    const badSecret = await app.inject({
      method: 'POST',
      url: '/api/auth/qr-login/poll',
      payload: { id, secret: 'wrong' },
    })
    expect(badSecret.statusCode).toBe(401)

    const unauthApprove = await app.inject({ method: 'POST', url: '/api/auth/qr-login/approve', payload: { id } })
    expect(unauthApprove.statusCode).toBe(401)

    const approved = await app.inject({
      method: 'POST',
      url: '/api/auth/qr-login/approve',
      headers: { authorization: `Bearer ${token}` },
      payload: { id },
    })
    expect(approved.statusCode).toBe(200)

    const poll2 = await app.inject({ method: 'POST', url: '/api/auth/qr-login/poll', payload: { id, secret } })
    expect(poll2.statusCode).toBe(200)
    expect(poll2.json().status).toBe('approved')
    expect(poll2.cookies.some((c) => c.name === 'aiveos_session')).toBe(true)

    // Second poll after claim must expire.
    const poll3 = await app.inject({ method: 'POST', url: '/api/auth/qr-login/poll', payload: { id, secret } })
    expect(poll3.json().status).toBe('expired')
    await app.close()
  })
})
