import { describe, expect, it, vi } from 'vitest'
import {
  buildLoopbackCallbackUrl,
  CodexNativeLoginError,
  CodexNativeLoginManager,
  validateCodexAuthUrl,
} from './nativeLogin.js'
import type { CodexRpcNotification, CodexStdioRpcSession } from './nativeLoginRpc.js'

function createFakeRpc(handlers: {
  accountRead?: () => unknown
  loginStart?: (params: unknown) => unknown
  loginCancel?: (params: unknown) => unknown
  logout?: () => unknown
}) {
  const listeners = new Set<(notification: CodexRpcNotification) => void>()
  let resolveExit!: (value: { code: number | null; signal: NodeJS.Signals | null }) => void
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    resolveExit = resolve
  })
  const calls: { method: string; params: unknown }[] = []
  const close = vi.fn(async () => {
    resolveExit({ code: 0, signal: null })
  })

  const session: CodexStdioRpcSession = {
    async request<T>(method: string, params: unknown): Promise<T> {
      calls.push({ method, params })
      if (method === 'account/read') return (handlers.accountRead?.() ?? { account: null }) as T
      if (method === 'account/login/start') return handlers.loginStart?.(params) as T
      if (method === 'account/login/cancel') return (handlers.loginCancel?.(params) ?? { status: 'canceled' }) as T
      if (method === 'account/logout') return (handlers.logout?.() ?? {}) as T
      throw new Error(`Unexpected RPC method: ${method}`)
    },
    onNotification(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    exited,
    close,
  }

  return {
    session,
    calls,
    close,
    emit(notification: CodexRpcNotification) {
      for (const listener of [...listeners]) listener(notification)
    },
  }
}

describe('codex native login URL validation', () => {
  it('extracts redirect_uri and state from valid HTTPS auth URLs', () => {
    const parsed = validateCodexAuthUrl(
      'https://auth.openai.com/oauth/authorize?client_id=app_1&redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback&state=xyz123',
    )
    expect(parsed.expectedState).toBe('xyz123')
    expect(parsed.redirectUri?.toString()).toBe('http://127.0.0.1:1455/auth/callback')
  })

  it('validates remote callback URLs strictly against loopback listener and state', () => {
    const redirectUri = new URL('http://127.0.0.1:1455/auth/callback')
    expect(buildLoopbackCallbackUrl('http://localhost:1455/auth/callback?code=abc&state=s1', redirectUri, 's1')).toBe(
      'http://127.0.0.1:1455/auth/callback?code=abc&state=s1',
    )

    expect(() =>
      buildLoopbackCallbackUrl('http://evil.example:1455/auth/callback?code=abc&state=s1', redirectUri, 's1'),
    ).toThrow(CodexNativeLoginError)
    expect(() =>
      buildLoopbackCallbackUrl('http://localhost:9999/auth/callback?code=abc&state=s1', redirectUri, 's1'),
    ).toThrow(CodexNativeLoginError)
    expect(() =>
      buildLoopbackCallbackUrl('http://localhost:1455/auth/callback?code=abc&state=wrong', redirectUri, 's1'),
    ).toThrow(CodexNativeLoginError)
    expect(() => buildLoopbackCallbackUrl('http://localhost:1455/auth/callback?state=s1', redirectUri, 's1')).toThrow(
      CodexNativeLoginError,
    )
  })
})

describe('CodexNativeLoginManager', () => {
  it('reads ChatGPT and API key accounts and handles missing CLI', async () => {
    const missing = new CodexNativeLoginManager({ resolveCommand: () => undefined })
    await expect(missing.status()).resolves.toEqual({
      available: false,
      authenticated: false,
      authMode: null,
      account: null,
      planType: null,
      pending: null,
    })

    const rpc = createFakeRpc({
      accountRead: () => ({
        account: { type: 'chatgpt', email: 'dev@example.com', planType: 'plus', workspaceName: 'Team A' },
      }),
    })
    const manager = new CodexNativeLoginManager({
      resolveCommand: () => ({ cmd: 'codex', args: [] }),
      openRpc: async () => rpc.session,
    })
    await expect(manager.status()).resolves.toEqual({
      available: true,
      authenticated: true,
      authMode: 'chatgpt',
      account: 'dev@example.com · Team A',
      planType: 'plus',
      pending: null,
    })
    expect(rpc.close).toHaveBeenCalledTimes(1)
  })

  it('completes browser OAuth via remote callback forwarding and fires onAuthChanged once', async () => {
    let signedIn = false
    let activeRpc: ReturnType<typeof createFakeRpc> | undefined
    const onAuthChanged = vi.fn(async () => undefined)
    const forwarded: string[] = []

    const manager = new CodexNativeLoginManager({
      resolveCommand: () => ({ cmd: 'codex', args: [] }),
      onAuthChanged,
      openRpc: async () => {
        const rpc = createFakeRpc({
          accountRead: () => ({
            account: signedIn ? { type: 'chatgpt', email: 'oauth@example.com', planType: 'pro' } : null,
          }),
          loginStart: (params) => {
            expect(params).toEqual({ type: 'chatgpt' })
            return {
              type: 'chatgpt',
              loginId: 'login-browser',
              authUrl:
                'https://auth.openai.com/oauth/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback&state=st-1',
            }
          },
        })
        activeRpc = rpc
        return rpc.session
      },
      forwardCallback: async (url) => {
        forwarded.push(url)
        signedIn = true
        activeRpc?.emit({
          method: 'account/login/completed',
          params: { loginId: 'login-browser', success: true, error: null },
        })
      },
    })

    const pending = await manager.start('chatgpt')
    expect(pending).toMatchObject({ loginId: 'login-browser', mode: 'chatgpt' })

    const status = await manager.submit('login-browser', 'http://localhost:1455/auth/callback?code=ok&state=st-1')
    expect(forwarded).toEqual(['http://127.0.0.1:1455/auth/callback?code=ok&state=st-1'])
    expect(status).toMatchObject({
      available: true,
      authenticated: true,
      authMode: 'chatgpt',
      account: 'oauth@example.com',
      planType: 'pro',
      pending: null,
    })
    expect(onAuthChanged).toHaveBeenCalledTimes(1)
  })

  it('supports device-code login completion, cancellation, logout, and turn-running guard', async () => {
    let signedIn = false
    let allowChange = true
    let currentRpc: ReturnType<typeof createFakeRpc> | undefined
    const onAuthChanged = vi.fn(async () => undefined)

    const manager = new CodexNativeLoginManager({
      resolveCommand: () => ({ cmd: 'codex', args: [] }),
      canChangeAuth: () => allowChange,
      onAuthChanged,
      openRpc: async () => {
        const rpc = createFakeRpc({
          accountRead: () => ({
            account: signedIn ? { type: 'chatgpt', email: 'device@example.com', planType: 'team' } : null,
          }),
          loginStart: () => ({
            type: 'chatgptDeviceCode',
            loginId: 'login-device',
            verificationUrl: 'https://auth.openai.com/codex/device',
            userCode: 'ABCD-1234',
          }),
          logout: () => {
            signedIn = false
            return {}
          },
        })
        currentRpc = rpc
        return rpc.session
      },
    })

    allowChange = false
    await expect(manager.start('chatgptDeviceCode')).rejects.toMatchObject({
      code: 'codex_turn_running',
      statusCode: 409,
    })
    allowChange = true

    const devicePending = await manager.start('chatgptDeviceCode')
    expect(devicePending).toMatchObject({
      loginId: 'login-device',
      mode: 'chatgptDeviceCode',
      authUrl: 'https://auth.openai.com/codex/device',
      userCode: 'ABCD-1234',
    })

    // Asynchronous completion arrives via notification.
    signedIn = true
    currentRpc?.emit({
      method: 'account/login/completed',
      params: { loginId: 'login-device', success: true, error: null },
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(onAuthChanged).toHaveBeenCalledTimes(1)

    const afterDevice = await manager.status()
    expect(afterDevice).toMatchObject({ authenticated: true, account: 'device@example.com', pending: null })

    // Cancel flow sends account/login/cancel.
    await manager.start('chatgptDeviceCode')
    const cancelRpc = currentRpc
    await manager.cancel('login-device')
    expect(cancelRpc?.calls.some((c) => c.method === 'account/login/cancel')).toBe(true)

    // Logout clears credentials and invokes onAuthChanged.
    const loggedOut = await manager.logout()
    expect(loggedOut).toMatchObject({ available: true, authenticated: false, account: null, pending: null })
    expect(onAuthChanged).toHaveBeenCalledTimes(2)
  })
})
