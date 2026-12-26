import Fastify from 'fastify'
import { describe, expect, it, vi } from 'vitest'
import type { Config } from '../config.js'
import { AntigravityNativeLoginError, type AntigravityNativeLoginManager } from '../antigravity/nativeLogin.js'
import { allowedPath } from '../distributed/wire.js'
import { registerAntigravityLoginRoutes } from './antigravityLogin.js'

const config = { authDisabled: true } as unknown as Config

function build(overrides: Partial<AntigravityNativeLoginManager> = {}, auth = config) {
  const app = Fastify()
  const manager = {
    status: vi.fn(async () => ({ available: true, authenticated: false, account: null, pending: null })),
    start: vi.fn(async () => ({
      loginId: 'login-1',
      authUrl: 'https://accounts.google.com/o/oauth2/auth?state=1',
      expiresAt: 12345,
    })),
    submit: vi.fn(async () => ({
      available: true,
      authenticated: true,
      account: 'dev@example.com',
      pending: null,
    })),
    cancel: vi.fn(),
    logout: vi.fn(async () => ({ available: true, authenticated: false, account: null, pending: null })),
    close: vi.fn(),
    ...overrides,
  } as unknown as AntigravityNativeLoginManager
  registerAntigravityLoginRoutes(app, auth, manager)
  return { app, manager }
}

describe('Antigravity native login routes', () => {
  it('requires a signed-in AiveOS session to generate an authorization link', async () => {
    const { app, manager } = build({}, { ...config, authDisabled: false })
    const response = await app.inject({ method: 'POST', url: '/api/agents/antigravity/native-login/start' })
    expect(response.statusCode).toBe(401)
    expect(response.headers['cache-control']).toBe('no-store')
    expect(manager.start).not.toHaveBeenCalled()
    await app.close()
  })

  it('supports status, start, submit, cancel, and logout with no-store headers', async () => {
    const { app, manager } = build()

    const status = await app.inject({ method: 'GET', url: '/api/agents/antigravity/native-login' })
    expect(status.statusCode).toBe(200)
    expect(status.headers['cache-control']).toBe('no-store')

    const start = await app.inject({ method: 'POST', url: '/api/agents/antigravity/native-login/start' })
    expect(start.statusCode).toBe(200)
    expect(start.headers['cache-control']).toBe('no-store')
    expect(start.json()).toMatchObject({ loginId: 'login-1' })

    const submit = await app.inject({
      method: 'POST',
      url: '/api/agents/antigravity/native-login/submit',
      payload: { loginId: 'login-1', code: '4/0A-code' },
    })
    expect(submit.statusCode).toBe(200)
    expect(submit.headers['cache-control']).toBe('no-store')
    expect(manager.submit).toHaveBeenCalledWith('login-1', '4/0A-code')
    expect(submit.json()).toMatchObject({ authenticated: true, account: 'dev@example.com' })

    const cancel = await app.inject({
      method: 'POST',
      url: '/api/agents/antigravity/native-login/cancel',
      payload: { loginId: 'login-1' },
    })
    expect(cancel.statusCode).toBe(204)
    expect(manager.cancel).toHaveBeenCalledWith('login-1')

    const logout = await app.inject({ method: 'POST', url: '/api/agents/antigravity/native-login/logout' })
    expect(logout.statusCode).toBe(200)

    await app.close()
  })

  it('maps AntigravityNativeLoginError codes to stable HTTP errors', async () => {
    const { app } = build({
      submit: vi.fn(async () => {
        throw new AntigravityNativeLoginError('invalid_antigravity_login_code', 400)
      }),
    })
    const res = await app.inject({
      method: 'POST',
      url: '/api/agents/antigravity/native-login/submit',
      payload: { loginId: 'login-1', code: '' },
    })
    expect(res.statusCode).toBe(400)
    expect(res.json()).toEqual({ error: 'invalid_antigravity_login_code' })
    await app.close()
  })

  it('exposes native login routes through the distributed runner allowlist', () => {
    expect(allowedPath('/api/agents/antigravity/native-login')).toBe(true)
    expect(allowedPath('/api/agents/antigravity/native-login/start')).toBe(true)
    expect(allowedPath('/api/agents/antigravity/native-login/submit')).toBe(true)
    expect(allowedPath('/api/agents/antigravity/native-login/cancel')).toBe(true)
    expect(allowedPath('/api/agents/antigravity/native-login/logout')).toBe(true)
    expect(allowedPath('/api/agents/antigravity/native-login/other')).toBe(false)
  })
})
