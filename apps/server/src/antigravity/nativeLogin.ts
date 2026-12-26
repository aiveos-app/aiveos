import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import type { AntigravityNativeLoginPending, AntigravityNativeLoginStatus } from '@aiveos/protocol'
import type { AgentNetworkProxyConnection } from '../agents/networkProxy.js'
import { clearStaleNativeAcpAuth } from './connection.js'

const execCommand = promisify(execFile)
const DEFAULT_LOGIN_TTL_MS = 5 * 60_000
const DEFAULT_URL_TIMEOUT_MS = 15_000
const DEFAULT_SUBMIT_TIMEOUT_MS = 45_000
const DEFAULT_STATUS_TIMEOUT_MS = 20_000
const MAX_CODE_LENGTH = 4096
const MAX_OUTPUT_CHARS = 32_768
// biome-ignore lint/suspicious/noControlCharactersInRegex: strip terminal escape sequences from CLI output
const ANSI_ESCAPE = /\u001B\[[0-?]*[ -/]*[@-~]/g

export type AntigravityNativeLoginErrorCode =
  | 'antigravity_cli_unavailable'
  | 'antigravity_login_url_failed'
  | 'antigravity_login_not_found'
  | 'antigravity_login_busy'
  | 'invalid_antigravity_login_code'
  | 'antigravity_login_exchange_failed'
  | 'antigravity_login_timeout'
  | 'antigravity_logout_failed'
  | 'antigravity_turn_running'

export class AntigravityNativeLoginError extends Error {
  constructor(
    readonly code: AntigravityNativeLoginErrorCode,
    readonly statusCode: number,
  ) {
    super(code)
  }
}

export type ExecCommandResult = { stdout: string; stderr: string }
export type ExecCommandFn = (
  file: string,
  args: string[],
  options: { env: NodeJS.ProcessEnv; timeout: number; windowsHide: boolean },
) => Promise<ExecCommandResult>

export interface AntigravityNativeLoginOptions {
  bin: string | (() => string | undefined)
  openProxy?: () => Promise<AgentNetworkProxyConnection | undefined>
  onAuthChanged?: () => Promise<void>
  canChangeAuth?: () => boolean
  spawn?: typeof spawn
  exec?: ExecCommandFn
  clearStaleAuth?: () => void
  loginTtlMs?: number
  urlTimeoutMs?: number
  submitTimeoutMs?: number
  statusTimeoutMs?: number
}

interface PendingSession {
  loginId: string
  authUrl: string
  expiresAt: number
  child: ChildProcess
  proxy?: AgentNetworkProxyConnection
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>
  timer: NodeJS.Timeout
  submitting: boolean
}

function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE, '')
}

function appendBounded(current: string, chunk: string): string {
  const combined = current + chunk
  return combined.length > MAX_OUTPUT_CHARS ? combined.slice(-MAX_OUTPUT_CHARS) : combined
}

export function extractAuthUrl(output: string): string | undefined {
  const clean = stripAnsi(output)
  // A chunk can end partway through the URL, including mid-parameter.
  const complete = clean.slice(0, clean.lastIndexOf('\n') + 1)
  for (const raw of complete.match(/https:\/\/[^\s"'<>]+/g) ?? []) {
    try {
      const url = new URL(raw.replace(/[),.;]+$/, ''))
      if (
        url.origin === 'https://accounts.google.com' &&
        !url.username &&
        !url.password &&
        /^\/o\/oauth2\/(?:v2\/)?auth$/.test(url.pathname) &&
        url.searchParams.get('state')
      ) {
        return url.toString()
      }
    } catch {
      // Ignore malformed URLs.
    }
  }
}

export function parseAgyLoginStatus(output: string): string | null {
  const clean = stripAnsi(output).trim()
  if (!clean) return null
  const matched = clean.match(/^signed in as[ \t]+([^\r\n]+?)(?:[ \t]*\([^)\r\n]*\))?\.?$/im)
  return matched?.[1]?.trim().slice(0, 200) || null
}

export function validateLoginCode(value: unknown): string {
  if (typeof value !== 'string') throw new AntigravityNativeLoginError('invalid_antigravity_login_code', 400)
  const trimmed = value.trim()
  // biome-ignore lint/suspicious/noControlCharactersInRegex: reject control characters and line breaks before writing to stdin
  if (!trimmed || trimmed.length > MAX_CODE_LENGTH || /[\u0000-\u001F\u007F]/.test(trimmed)) {
    throw new AntigravityNativeLoginError('invalid_antigravity_login_code', 400)
  }
  return trimmed
}

function killProcessTree(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return
  try {
    if (process.platform === 'win32' && child.pid) {
      const result = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 2_000,
      })
      if (result.status === 0) return
    }
  } catch {
    // Fall back to Node's child.kill below.
  }
  try {
    if (child.exitCode === null && child.signalCode === null) child.kill()
  } catch {
    // Process already exited.
  }
}

export class AntigravityNativeLoginManager {
  #pending?: PendingSession
  #startingChild?: ChildProcess
  #busy = false
  #closed = false

  constructor(private readonly opts: AntigravityNativeLoginOptions) {}

  #resolveBin(): string | undefined {
    return typeof this.opts.bin === 'string' ? this.opts.bin : this.opts.bin()
  }

  async #exec(bin: string, args: string[]) {
    const proxy = await this.opts.openProxy?.()
    try {
      return await (this.opts.exec ?? execCommand)(bin, args, {
        env: { ...process.env, ...proxy?.env },
        timeout: this.opts.statusTimeoutMs ?? DEFAULT_STATUS_TIMEOUT_MS,
        windowsHide: true,
      })
    } finally {
      await proxy?.close().catch(() => undefined)
    }
  }

  #pendingSnapshot(): AntigravityNativeLoginPending | null {
    if (!this.#pending) return null
    return {
      loginId: this.#pending.loginId,
      authUrl: this.#pending.authUrl,
      expiresAt: this.#pending.expiresAt,
    }
  }

  #clearPending(session?: PendingSession) {
    const target = session ?? this.#pending
    if (!target || this.#pending !== target) return
    this.#pending = undefined
    clearTimeout(target.timer)
    killProcessTree(target.child)
    void target.proxy?.close().catch(() => undefined)
  }

  #requireIdle() {
    if (this.#closed || this.#busy) throw new AntigravityNativeLoginError('antigravity_login_busy', 409)
  }

  #requireAuthChangeAllowed() {
    if (this.opts.canChangeAuth && !this.opts.canChangeAuth()) {
      throw new AntigravityNativeLoginError('antigravity_turn_running', 409)
    }
  }

  async #authChanged() {
    const clearStaleAuth = this.opts.clearStaleAuth ?? clearStaleNativeAcpAuth
    clearStaleAuth()
    await this.opts.onAuthChanged?.()
  }

  async status(): Promise<AntigravityNativeLoginStatus> {
    const bin = this.#resolveBin()
    if (!bin) {
      this.#clearPending()
      return { available: false, authenticated: false, account: null, pending: null }
    }
    try {
      const { stdout, stderr } = await this.#exec(bin, ['login', '--status'])
      return {
        available: true,
        authenticated: true,
        account: parseAgyLoginStatus(`${stdout}\n${stderr}`),
        pending: this.#pendingSnapshot(),
      }
    } catch (error) {
      const err = error as { code?: string | number; stdout?: string; stderr?: string }
      if (err?.code === 'ENOENT') {
        this.#clearPending()
        return { available: false, authenticated: false, account: null, pending: null }
      }
      return {
        available: true,
        // AGY also exits with code 1 when it cannot verify existing credentials.
        authenticated:
          err?.code === 1 &&
          /\b(?:not signed in|not logged in|no saved credentials)\b/i.test(`${err.stdout ?? ''}\n${err.stderr ?? ''}`)
            ? false
            : null,
        account: null,
        pending: this.#pendingSnapshot(),
      }
    }
  }

  async start(): Promise<AntigravityNativeLoginPending> {
    this.#requireIdle()
    const bin = this.#resolveBin()
    if (!bin) throw new AntigravityNativeLoginError('antigravity_cli_unavailable', 503)

    this.#busy = true
    this.#clearPending()

    const spawnFn = this.opts.spawn ?? spawn
    const urlTimeoutMs = this.opts.urlTimeoutMs ?? DEFAULT_URL_TIMEOUT_MS
    const loginTtlMs = this.opts.loginTtlMs ?? DEFAULT_LOGIN_TTL_MS

    let proxy: AgentNetworkProxyConnection | undefined
    try {
      proxy = this.opts.openProxy && (await this.opts.openProxy())
      if (this.#closed) throw new AntigravityNativeLoginError('antigravity_login_url_failed', 502)
      const child = spawnFn(bin, ['login', '--no-browser'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, ...proxy?.env },
        windowsHide: true,
      })
      this.#startingChild = child

      const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>((resolve) => {
        child.once('error', (error) => resolve({ code: null, signal: null, error }))
        child.stdin?.on('error', (error) => resolve({ code: null, signal: null, error }))
        child.once('close', (code, signal) => resolve({ code, signal }))
      })

      const authUrl = await new Promise<string>((resolve, reject) => {
        let stdout = ''
        let stderr = ''
        let settled = false
        const finish = (fn: () => void) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          child.stdout?.off('data', onStdout)
          child.stderr?.off('data', onStderr)
          fn()
        }
        const check = (output: string) => {
          const found = extractAuthUrl(output)
          if (found) finish(() => resolve(found))
        }
        const onStdout = (chunk: Buffer | string) => {
          stdout = appendBounded(stdout, chunk.toString())
          check(stdout)
        }
        const onStderr = (chunk: Buffer | string) => {
          stderr = appendBounded(stderr, chunk.toString())
          check(stderr)
        }
        const timer = setTimeout(() => {
          finish(() => reject(new AntigravityNativeLoginError('antigravity_login_url_failed', 502)))
        }, urlTimeoutMs)

        child.stdout?.on('data', onStdout)
        child.stderr?.on('data', onStderr)
        void exited.then(({ error }) => {
          if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
            finish(() => reject(new AntigravityNativeLoginError('antigravity_cli_unavailable', 503)))
          } else {
            finish(() => reject(new AntigravityNativeLoginError('antigravity_login_url_failed', 502)))
          }
        })
      })
      if (this.#closed || child.exitCode !== null || child.signalCode !== null) {
        throw new AntigravityNativeLoginError('antigravity_login_url_failed', 502)
      }

      // Keep draining streams while waiting for the pasted code so the child never blocks on a full buffer.
      child.stdout?.resume()
      child.stderr?.resume()

      const session: PendingSession = {
        loginId: randomUUID(),
        authUrl,
        expiresAt: Date.now() + loginTtlMs,
        child,
        proxy,
        exited,
        submitting: false,
        timer: setTimeout(() => {
          if (this.#pending === session) this.#clearPending(session)
        }, loginTtlMs),
      }
      this.#pending = session
      void exited.then(() => {
        if (this.#pending === session && !session.submitting) this.#clearPending(session)
      })
      return { loginId: session.loginId, authUrl, expiresAt: session.expiresAt }
    } catch (error) {
      if (this.#startingChild) killProcessTree(this.#startingChild)
      await proxy?.close().catch(() => undefined)
      if (error instanceof AntigravityNativeLoginError) throw error
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        throw new AntigravityNativeLoginError('antigravity_cli_unavailable', 503)
      }
      throw new AntigravityNativeLoginError('antigravity_login_url_failed', 502)
    } finally {
      this.#startingChild = undefined
      this.#busy = false
    }
  }

  async submit(loginId: unknown, rawCode: unknown): Promise<AntigravityNativeLoginStatus> {
    this.#requireIdle()
    const code = validateLoginCode(rawCode)
    const session = this.#pending
    if (!session || typeof loginId !== 'string' || session.loginId !== loginId) {
      throw new AntigravityNativeLoginError('antigravity_login_not_found', 409)
    }
    this.#requireAuthChangeAllowed()
    if (session.child.exitCode !== null || session.child.signalCode !== null || !session.child.stdin?.writable) {
      this.#clearPending(session)
      throw new AntigravityNativeLoginError('antigravity_login_not_found', 409)
    }

    this.#busy = true
    session.submitting = true
    clearTimeout(session.timer)
    const submitTimeoutMs = this.opts.submitTimeoutMs ?? DEFAULT_SUBMIT_TIMEOUT_MS
    let timeoutHandle: NodeJS.Timeout | undefined

    try {
      session.child.stdin.end(`${code}\n`)

      const outcome = await Promise.race([
        session.exited.then((res) => ({ kind: 'exited' as const, ...res })),
        new Promise<{ kind: 'timeout' }>((resolve) => {
          timeoutHandle = setTimeout(() => resolve({ kind: 'timeout' }), submitTimeoutMs)
        }),
      ])

      if (outcome.kind === 'timeout') {
        throw new AntigravityNativeLoginError('antigravity_login_timeout', 504)
      }
      if (outcome.error || outcome.code !== 0) {
        throw new AntigravityNativeLoginError('antigravity_login_exchange_failed', 400)
      }

      this.#clearPending(session)
      await this.#authChanged()
      return await this.status()
    } catch (error) {
      if (this.#pending === session) this.#clearPending(session)
      throw error
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle)
      this.#busy = false
    }
  }

  cancel(loginId: unknown): void {
    const session = this.#pending
    if (!session || session.loginId !== loginId) return
    this.#requireIdle()
    this.#clearPending(session)
  }

  async logout(): Promise<AntigravityNativeLoginStatus> {
    this.#requireIdle()
    this.#requireAuthChangeAllowed()
    const bin = this.#resolveBin()
    if (!bin) throw new AntigravityNativeLoginError('antigravity_cli_unavailable', 503)

    this.#busy = true
    this.#clearPending()
    try {
      await this.#exec(bin, ['logout'])
      await this.#authChanged()
      return { available: true, authenticated: false, account: null, pending: null }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        throw new AntigravityNativeLoginError('antigravity_cli_unavailable', 503)
      }
      throw new AntigravityNativeLoginError('antigravity_logout_failed', 502)
    } finally {
      this.#busy = false
    }
  }

  close() {
    this.#closed = true
    if (this.#startingChild) killProcessTree(this.#startingChild)
    this.#clearPending()
  }
}
