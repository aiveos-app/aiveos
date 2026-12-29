import Fastify from 'fastify'
import { describe, expect, it, vi } from 'vitest'
import type { Config } from '../config.js'
import { CodexNativeLoginError, type CodexNativeLoginManager } from '../codex/nativeLogin.js'
import { allowedPath } from '../distributed/wire.js'
import { registerCodexLoginRoutes } from './codexLogin.js'

const config = { authDisabled: true } as unknown as Config

function build(overrides: Partial<CodexNativeLoginManager> = {}, auth = config) {
  const app = Fastify()
  const manager = {
    status: vi.fn(async () => ({
      available: true,
      authenticated: false,
      authMode: null,
      account: null,
      planType: null,
      pending: null,
    })),
    start: vi.fn(async () => ({
      loginId: 'codex-login-1',
      mode: 'chatgpt' as const,
      authUrl: 'https://auth.openai.com/oauth/authorize?state=1',
      expiresAt: 12345,
    })),
    submit: vi.fn(async () => ({
      available: true,
      authenticated: true,
      authMode: 'chatgpt' as const,
      account: 'dev@example.com',
      planType: 'plus',
      pending: null,
    })),
    cancel: vi.fn(async () => undefined),
    logout: vi.fn(async () => ({
      available: true,
      authenticated: false,
      authMode: null,
      account: null,
      planType: null,
      pending: null,
    })),
    close: vi.fn(),
    ...overrides,
  } as unknown as CodexNativeLoginManager
  registerCodexLoginRoutes(app, auth, manager)
  return { app, manager }
}

describe('Codex native login routes', () => {
  it('requires a signed-in AiveOS session to initiate Codex native login', async () => {
    const { app, manager } = build({}, { ...config, authDisabled: false })
    const response = await app.inject({ method: 'POST', url: '/api/agents/codex/native-login/start' })
    expect(response.statusCode).toBe(401)
    expect(response.headers['cache-control']).toBe('no-store')
    expect(manager.start).not.toHaveBeenCalled()
    await app.close()
  })

  it('supports status, start, submit, cancel, and logout with no-store headers', async () => {
    const { app, manager } = build()

    const status = await app.inject({ method: 'GET', url: '/api/agents/codex/native-login' })
    expect(status.statusCode).toBe(200)
    expect(status.headers['cache-control']).toBe('no-store')

    const start = await app.inject({
      method: 'POST',
      url: '/api/agents/codex/native-login/start',
      payload: { mode: 'chatgptDeviceCode' },
    })
    expect(start.statusCode).toBe(200)
    expect(start.headers['cache-control']).toBe('no-store')
    expect(manager.start).toHaveBeenCalledWith('chatgptDeviceCode')

    const submit = await app.inject({
      method: 'POST',
      url: '/api/agents/codex/native-login/submit',
      payload: { loginId: 'codex-login-1', callbackUrl: 'http://localhost:1455/auth/callback?code=c&state=1' },
    })
    expect(submit.statusCode).toBe(200)
    expect(manager.submit).toHaveBeenCalledWith('codex-login-1', 'http://localhost:1455/auth/callback?code=c&state=1')
    expect(submit.json()).toMatchObject({ authenticated: true, account: 'dev@example.com', planType: 'plus' })

    const cancel = await app.inject({
      method: 'POST',
      url: '/api/agents/codex/native-login/cancel',
      payload: { loginId: 'codex-login-1' },
    })
    expect(cancel.statusCode).toBe(204)
    expect(manager.cancel).toHaveBeenCalledWith('codex-login-1')

    const logout = await app.inject({ method: 'POST', url: '/api/agents/codex/native-login/logout' })
    expect(logout.statusCode).toBe(200)

    await app.close()
  })

  it('maps CodexNativeLoginError codes to stable HTTP errors', async () => {
    const { app } = build({
      submit: vi.fn(async () => {
        throw new CodexNativeLoginError('invalid_codex_callback_url', 400)
      }),
    })
    const res = await app.inject({
      method: 'POST',
      url: '/api/agents/codex/native-login/submit',
      payload: { loginId: 'codex-login-1', callbackUrl: 'https://evil.example' },
    })
    expect(res.statusCode).toBe(400)
    expect(res.json()).toEqual({ error: 'invalid_codex_callback_url' })
    await app.close()
  })

  it('exposes Codex native login routes through the distributed runner allowlist', () => {
    expect(allowedPath('/api/agents/codex/native-login')).toBe(true)
    expect(allowedPath('/api/agents/codex/native-login/start')).toBe(true)
    expect(allowedPath('/api/agents/codex/native-login/submit')).toBe(true)
    expect(allowedPath('/api/agents/codex/native-login/cancel')).toBe(true)
    expect(allowedPath('/api/agents/codex/native-login/logout')).toBe(true)
  })
})
