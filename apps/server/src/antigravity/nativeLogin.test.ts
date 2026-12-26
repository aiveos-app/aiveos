import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import {
  AntigravityNativeLoginError,
  AntigravityNativeLoginManager,
  extractAuthUrl,
  parseAgyLoginStatus,
  validateLoginCode,
} from './nativeLogin.js'

class FakeChild extends EventEmitter {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  pid = undefined
  written = ''

  constructor() {
    super()
    this.stdin.on('data', (chunk) => {
      this.written += chunk.toString()
    })
  }

  kill(signal: NodeJS.Signals = 'SIGTERM') {
    if (this.exitCode !== null || this.signalCode !== null) return true
    this.signalCode = signal
    this.emit('close', null, signal)
    return true
  }

  finish(code: number) {
    if (this.exitCode !== null || this.signalCode !== null) return
    this.exitCode = code
    this.emit('close', code, null)
  }
}

describe('Antigravity native login helpers', () => {
  it('extracts Google OAuth URLs from CLI output', () => {
    const url =
      'https://accounts.google.com/o/oauth2/auth?client_id=123&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=abc'
    const output = `Open this URL in a browser to sign in with Google:\n\n  \u001b[36m${url}\u001b[0m\n\nPaste the authorization code:`
    expect(extractAuthUrl(output)).toBe(url)
    expect(extractAuthUrl(`  ${url}`)).toBeUndefined()
    expect(extractAuthUrl('See https://antigravity.google/docs/cli\n')).toBeUndefined()
  })

  it('parses agy login --status output', () => {
    expect(parseAgyLoginStatus('Signed in as dev@example.com (Google OAuth).\n')).toBe('dev@example.com')
    expect(parseAgyLoginStatus('')).toBeNull()
  })

  it('rejects empty or multi-line authorization codes', () => {
    expect(validateLoginCode('  4/0A-code  ')).toBe('4/0A-code')
    expect(() => validateLoginCode('   ')).toThrow(AntigravityNativeLoginError)
    expect(() => validateLoginCode('abc\ndef')).toThrow(AntigravityNativeLoginError)
  })
})

describe('AntigravityNativeLoginManager', () => {
  it('starts agy login --no-browser, passes proxy env, and completes when code is submitted', async () => {
    let signedIn = false
    let canChangeAuth = false
    let spawnedEnv: NodeJS.ProcessEnv | undefined
    const child = new FakeChild()
    const proxyEnv = { HTTPS_PROXY: 'http://127.0.0.1:7890' }
    const closeLoginProxy = vi.fn(async () => {})
    const openProxy = vi.fn(async () => ({ env: proxyEnv, close: async () => {} }))
    openProxy.mockResolvedValueOnce({ env: proxyEnv, close: closeLoginProxy })
    const clearStaleAuth = vi.fn()
    const onAuthChanged = vi.fn(async () => {})
    const manager = new AntigravityNativeLoginManager({
      bin: '/usr/local/bin/agy',
      openProxy,
      canChangeAuth: () => canChangeAuth,
      clearStaleAuth,
      onAuthChanged,
      spawn: ((_cmd: string, args: string[], opts: { env?: NodeJS.ProcessEnv }) => {
        expect(args).toEqual(['login', '--no-browser'])
        spawnedEnv = opts.env
        queueMicrotask(() => {
          child.stdout.write('Open this URL:\n  https://accounts.google.com/o/oauth2/auth?client_id=test&state=x')
          child.stderr.write('Waiting for authorization\n')
          child.stdout.write('yz\nPaste code:\n')
        })
        return child as unknown as ChildProcess
      }) as never,
      exec: async (_file, args, opts) => {
        expect(args).toEqual(['login', '--status'])
        expect(opts.env.HTTPS_PROXY).toBe(proxyEnv.HTTPS_PROXY)
        if (!signedIn) throw Object.assign(new Error(), { code: 1, stderr: 'Not signed in.\n' })
        return { stdout: 'Signed in as alice@example.com (Google OAuth).\n', stderr: '' }
      },
    })

    const started = await manager.start()
    expect(spawnedEnv?.HTTPS_PROXY).toBe('http://127.0.0.1:7890')
    expect(started.authUrl).toBe('https://accounts.google.com/o/oauth2/auth?client_id=test&state=xyz')
    expect(await manager.status()).toEqual({ available: true, authenticated: false, account: null, pending: started })
    expect(closeLoginProxy).not.toHaveBeenCalled()

    await expect(manager.submit(started.loginId, 'code')).rejects.toMatchObject({ code: 'antigravity_turn_running' })
    expect(child.written).toBe('')
    canChangeAuth = true

    child.stdin.once('end', () => {
      signedIn = true
      child.finish(0)
    })

    const completed = await manager.submit(started.loginId, ' 4/0A-test-code ')
    expect(child.written).toBe('4/0A-test-code\n')
    expect(closeLoginProxy).toHaveBeenCalledOnce()
    expect(clearStaleAuth).toHaveBeenCalledOnce()
    expect(onAuthChanged).toHaveBeenCalledOnce()
    expect(completed).toEqual({
      available: true,
      authenticated: true,
      account: 'alice@example.com',
      pending: null,
    })
  })

  it('rejects mismatched loginId and clears failed code exchanges', async () => {
    const child = new FakeChild()
    const manager = new AntigravityNativeLoginManager({
      bin: '/usr/local/bin/agy',
      clearStaleAuth: vi.fn(),
      spawn: (() => {
        queueMicrotask(() => {
          child.stdout.write('https://accounts.google.com/o/oauth2/auth?state=1\n')
        })
        return child as unknown as ChildProcess
      }) as never,
      exec: async () => {
        throw Object.assign(new Error('not signed in'), { code: 1 })
      },
    })

    const started = await manager.start()
    await expect(manager.submit('wrong-id', 'code')).rejects.toMatchObject({
      code: 'antigravity_login_not_found',
      statusCode: 409,
    })

    child.stdin.once('end', () => child.finish(1))
    await expect(manager.submit(started.loginId, 'bad-code')).rejects.toMatchObject({
      code: 'antigravity_login_exchange_failed',
      statusCode: 400,
    })
    expect((await manager.status()).pending).toBeNull()
  })

  it('cancels a pending session and supports logout', async () => {
    let signedIn = true
    const child = new FakeChild()
    const onAuthChanged = vi.fn(async () => {})
    const manager = new AntigravityNativeLoginManager({
      bin: '/usr/local/bin/agy',
      clearStaleAuth: vi.fn(),
      onAuthChanged,
      spawn: (() => {
        queueMicrotask(() => {
          child.stdout.write('https://accounts.google.com/o/oauth2/auth?state=cancel\n')
        })
        return child as unknown as ChildProcess
      }) as never,
      exec: async (_file, args) => {
        if (args[0] === 'logout') {
          signedIn = false
          return { stdout: 'Signed out.\n', stderr: '' }
        }
        if (!signedIn) throw Object.assign(new Error('not signed in'), { code: 1 })
        return { stdout: 'Signed in as bob@example.com (Google OAuth).\n', stderr: '' }
      },
    })

    const started = await manager.start()
    manager.cancel('another-login')
    expect((await manager.status()).pending).toEqual(started)
    manager.cancel(started.loginId)
    expect((await manager.status()).pending).toBeNull()
    expect(child.signalCode).toBe('SIGTERM')

    const loggedOut = await manager.logout()
    expect(onAuthChanged).toHaveBeenCalledOnce()
    expect(loggedOut).toEqual({
      available: true,
      authenticated: false,
      account: null,
      pending: null,
    })
  })

  it('reports unknown status when agy cannot verify saved credentials', async () => {
    const manager = new AntigravityNativeLoginManager({
      bin: '/usr/local/bin/agy',
      exec: async () => {
        throw Object.assign(new Error(), { code: 1, stderr: 'Error: could not verify saved credentials: timeout\n' })
      },
    })
    expect(await manager.status()).toEqual({ available: true, authenticated: null, account: null, pending: null })
  })

  it('terminates an agy process that is still generating its sign-in link when the manager closes', async () => {
    const child = new FakeChild()
    const manager = new AntigravityNativeLoginManager({
      bin: '/usr/local/bin/agy',
      spawn: (() => child as unknown as ChildProcess) as never,
    })
    const started = manager.start()
    manager.close()
    await expect(started).rejects.toMatchObject({ code: 'antigravity_login_url_failed' })
    expect(child.signalCode).toBe('SIGTERM')
  })
})
