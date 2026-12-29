import type { CodexNativeLoginMode, CodexNativeLoginPending, CodexNativeLoginStatus } from '@aiveos/protocol'
import type { AgentNetworkProxyConnection } from '../agents/networkProxy.js'
import type { ResolvedCommand } from '../agents/runtime.js'
import { isEnoent, openCodexStdioRpc, type CodexStdioRpcSession } from './nativeLoginRpc.js'

const DEFAULT_LOGIN_TTL_MS = 10 * 60_000
const DEFAULT_START_TIMEOUT_MS = 20_000
const DEFAULT_SUBMIT_TIMEOUT_MS = 45_000
const DEFAULT_STATUS_TIMEOUT_MS = 15_000
const MAX_CALLBACK_URL_LENGTH = 4096

export type CodexNativeLoginErrorCode =
  | 'codex_cli_unavailable'
  | 'codex_login_start_failed'
  | 'codex_login_not_found'
  | 'codex_login_busy'
  | 'invalid_codex_callback_url'
  | 'codex_login_exchange_failed'
  | 'codex_login_timeout'
  | 'codex_logout_failed'
  | 'codex_turn_running'

export class CodexNativeLoginError extends Error {
  constructor(
    readonly code: CodexNativeLoginErrorCode,
    readonly statusCode: number,
  ) {
    super(code)
  }
}

export interface CodexNativeLoginOptions {
  resolveCommand: () => ResolvedCommand | undefined
  openProxy?: () => Promise<AgentNetworkProxyConnection | undefined>
  onAuthChanged?: () => Promise<void>
  canChangeAuth?: () => boolean
  openRpc?: (opts: {
    command: ResolvedCommand
    proxy?: AgentNetworkProxyConnection
    requestTimeoutMs?: number
  }) => Promise<CodexStdioRpcSession>
  forwardCallback?: (loopbackUrl: string) => Promise<void>
  loginTtlMs?: number
  startTimeoutMs?: number
  submitTimeoutMs?: number
  statusTimeoutMs?: number
}

interface AccountReadResponse {
  account?: {
    type?: string
    email?: string | null
    planType?: string | null
    workspaceName?: string | null
  } | null
}

type LoginStartResponse =
  | { type: 'chatgpt'; loginId: string; authUrl: string }
  | { type: 'chatgptDeviceCode'; loginId: string; verificationUrl: string; userCode: string }

interface PendingSession {
  loginId: string
  mode: CodexNativeLoginMode
  authUrl: string
  userCode?: string
  expiresAt: number
  redirectUri?: URL
  expectedState?: string
  rpc: CodexStdioRpcSession
  timer: NodeJS.Timeout
  submitting: boolean
  completed: Promise<{ success: boolean; error?: string | null }>
  resolveCompleted: (outcome: { success: boolean; error?: string | null }) => void
}

export function validateCodexAuthUrl(raw: unknown): { authUrl: string; redirectUri?: URL; expectedState?: string } {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new CodexNativeLoginError('codex_login_start_failed', 502)
  }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new CodexNativeLoginError('codex_login_start_failed', 502)
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new CodexNativeLoginError('codex_login_start_failed', 502)
  }
  const redirectRaw = url.searchParams.get('redirect_uri')
  let redirectUri: URL | undefined
  if (redirectRaw) {
    try {
      const parsed = new URL(redirectRaw)
      if (parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')) {
        redirectUri = parsed
      }
    } catch {
      // Ignore unparseable redirect_uri.
    }
  }
  const expectedState = url.searchParams.get('state') || undefined
  return { authUrl: url.toString(), redirectUri, expectedState }
}

/**
 * Validates a user-pasted browser callback URL from a remote device and rewrites
 * it strictly to a local loopback URL matching Codex's active callback listener.
 */
export function buildLoopbackCallbackUrl(raw: unknown, redirectUri?: URL, expectedState?: string): string {
  if (typeof raw !== 'string') throw new CodexNativeLoginError('invalid_codex_callback_url', 400)
  const trimmed = raw.trim()
  // biome-ignore lint/suspicious/noControlCharactersInRegex: reject control chars and line breaks
  if (!trimmed || trimmed.length > MAX_CALLBACK_URL_LENGTH || /[\u0000-\u001F\u007F]/.test(trimmed)) {
    throw new CodexNativeLoginError('invalid_codex_callback_url', 400)
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new CodexNativeLoginError('invalid_codex_callback_url', 400)
  }
  if (
    parsed.protocol !== 'http:' ||
    (parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') ||
    parsed.username ||
    parsed.password
  ) {
    throw new CodexNativeLoginError('invalid_codex_callback_url', 400)
  }
  const targetPort = redirectUri?.port || '1455'
  const targetPath = redirectUri?.pathname || '/auth/callback'
  if (parsed.port !== targetPort || parsed.pathname !== targetPath) {
    throw new CodexNativeLoginError('invalid_codex_callback_url', 400)
  }
  const code = parsed.searchParams.get('code')
  const authError = parsed.searchParams.get('error')
  if (!code && !authError) {
    throw new CodexNativeLoginError('invalid_codex_callback_url', 400)
  }
  if (expectedState && parsed.searchParams.get('state') !== expectedState) {
    throw new CodexNativeLoginError('invalid_codex_callback_url', 400)
  }
  return `http://127.0.0.1:${targetPort}${targetPath}${parsed.search}`
}

function parseAccountResponse(res: AccountReadResponse | undefined): {
  authenticated: boolean
  authMode: 'chatgpt' | 'apiKey' | null
  account: string | null
  planType: string | null
} {
  const acc = res?.account
  if (!acc) return { authenticated: false, authMode: null, account: null, planType: null }
  if (acc.type === 'chatgpt') {
    const email = typeof acc.email === 'string' ? acc.email.trim() : ''
    const workspace = typeof acc.workspaceName === 'string' ? acc.workspaceName.trim() : ''
    const label = [email, workspace].filter(Boolean).join(' · ') || null
    const planType = typeof acc.planType === 'string' && acc.planType.trim() ? acc.planType.trim() : null
    return { authenticated: true, authMode: 'chatgpt', account: label, planType }
  }
  if (acc.type === 'apiKey') {
    return { authenticated: true, authMode: 'apiKey', account: 'API Key', planType: null }
  }
  return { authenticated: true, authMode: null, account: acc.type ?? null, planType: null }
}

async function defaultForwardCallback(loopbackUrl: string): Promise<void> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15_000)
  try {
    await fetch(loopbackUrl, { method: 'GET', redirect: 'manual', signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

export class CodexNativeLoginManager {
  #pending?: PendingSession
  #busy = false
  #closed = false
  #lastError: string | null = null

  constructor(private readonly opts: CodexNativeLoginOptions) {}

  #resolveCommand(): ResolvedCommand | undefined {
    try {
      return this.opts.resolveCommand()
    } catch {
      return undefined
    }
  }

  async #openRpc(timeoutMs: number): Promise<CodexStdioRpcSession> {
    const command = this.#resolveCommand()
    if (!command) throw new CodexNativeLoginError('codex_cli_unavailable', 503)
    const proxy = await this.opts.openProxy?.()
    try {
      const open = this.opts.openRpc ?? openCodexStdioRpc
      return await open({ command, proxy, requestTimeoutMs: timeoutMs })
    } catch (error) {
      await proxy?.close().catch(() => undefined)
      if (isEnoent(error)) throw new CodexNativeLoginError('codex_cli_unavailable', 503)
      throw error
    }
  }

  #pendingSnapshot(): CodexNativeLoginPending | null {
    const session = this.#pending
    if (!session) return null
    return {
      loginId: session.loginId,
      mode: session.mode,
      authUrl: session.authUrl,
      ...(session.userCode ? { userCode: session.userCode } : {}),
      expiresAt: session.expiresAt,
    }
  }

  async #clearPending(session?: PendingSession, sendCancel = false): Promise<void> {
    const target = session ?? this.#pending
    if (!target || this.#pending !== target) return
    this.#pending = undefined
    clearTimeout(target.timer)
    if (sendCancel) {
      await target.rpc.request('account/login/cancel', { loginId: target.loginId }, 3_000).catch(() => undefined)
    }
    await target.rpc.close().catch(() => undefined)
  }

  #requireIdle() {
    if (this.#closed || this.#busy) throw new CodexNativeLoginError('codex_login_busy', 409)
  }

  #requireAuthChangeAllowed() {
    if (this.opts.canChangeAuth && !this.opts.canChangeAuth()) {
      throw new CodexNativeLoginError('codex_turn_running', 409)
    }
  }

  async status(): Promise<CodexNativeLoginStatus> {
    const command = this.#resolveCommand()
    if (!command) {
      await this.#clearPending()
      return {
        available: false,
        authenticated: false,
        authMode: null,
        account: null,
        planType: null,
        pending: null,
      }
    }
    const timeoutMs = this.opts.statusTimeoutMs ?? DEFAULT_STATUS_TIMEOUT_MS
    const activePending = this.#pending
    let rpc: CodexStdioRpcSession | undefined
    try {
      rpc = activePending ? activePending.rpc : await this.#openRpc(timeoutMs)
      const res = await rpc.request<AccountReadResponse>('account/read', { refreshToken: false }, timeoutMs)
      const parsed = parseAccountResponse(res)
      return {
        available: true,
        ...parsed,
        pending: this.#pendingSnapshot(),
        ...(this.#lastError ? { lastError: this.#lastError } : {}),
      }
    } catch (error) {
      if (error instanceof CodexNativeLoginError && error.code === 'codex_cli_unavailable') {
        await this.#clearPending()
        return {
          available: false,
          authenticated: false,
          authMode: null,
          account: null,
          planType: null,
          pending: null,
        }
      }
      return {
        available: true,
        authenticated: null,
        authMode: null,
        account: null,
        planType: null,
        pending: this.#pendingSnapshot(),
        ...(this.#lastError ? { lastError: this.#lastError } : {}),
      }
    } finally {
      if (rpc && !activePending) await rpc.close().catch(() => undefined)
    }
  }

  async start(rawMode?: unknown): Promise<CodexNativeLoginPending> {
    this.#requireIdle()
    this.#requireAuthChangeAllowed()
    const mode: CodexNativeLoginMode = rawMode === 'chatgptDeviceCode' ? 'chatgptDeviceCode' : 'chatgpt'
    const startTimeoutMs = this.opts.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS
    const loginTtlMs = this.opts.loginTtlMs ?? DEFAULT_LOGIN_TTL_MS

    this.#busy = true
    this.#lastError = null
    await this.#clearPending(undefined, true)

    let rpc: CodexStdioRpcSession | undefined
    try {
      rpc = await this.#openRpc(startTimeoutMs)
      if (this.#closed) throw new CodexNativeLoginError('codex_login_start_failed', 502)

      const res = await rpc.request<LoginStartResponse>('account/login/start', { type: mode }, startTimeoutMs)
      let loginId: string
      let authUrl: string
      let userCode: string | undefined
      let redirectUri: URL | undefined
      let expectedState: string | undefined

      if (mode === 'chatgpt' && res?.type === 'chatgpt' && res.loginId && res.authUrl) {
        const validated = validateCodexAuthUrl(res.authUrl)
        loginId = res.loginId
        authUrl = validated.authUrl
        redirectUri = validated.redirectUri
        expectedState = validated.expectedState
      } else if (
        mode === 'chatgptDeviceCode' &&
        res?.type === 'chatgptDeviceCode' &&
        res.loginId &&
        res.verificationUrl &&
        res.userCode
      ) {
        const validated = validateCodexAuthUrl(res.verificationUrl)
        loginId = res.loginId
        authUrl = validated.authUrl
        userCode = res.userCode.trim()
      } else {
        throw new CodexNativeLoginError('codex_login_start_failed', 502)
      }

      let resolveCompleted!: (outcome: { success: boolean; error?: string | null }) => void
      const completed = new Promise<{ success: boolean; error?: string | null }>((resolve) => {
        resolveCompleted = resolve
      })

      const session: PendingSession = {
        loginId,
        mode,
        authUrl,
        userCode,
        expiresAt: Date.now() + loginTtlMs,
        redirectUri,
        expectedState,
        rpc,
        submitting: false,
        completed,
        resolveCompleted,
        timer: setTimeout(() => {
          if (this.#pending !== session) return
          this.#lastError = 'codex_login_timeout'
          session.resolveCompleted({ success: false, error: 'codex_login_timeout' })
          void this.#clearPending(session, true)
        }, loginTtlMs),
      }
      session.timer.unref?.()

      rpc.onNotification((notification) => {
        if (notification.method !== 'account/login/completed') return
        const params = notification.params ?? {}
        if (params.loginId && params.loginId !== session.loginId) return
        const success = params.success === true
        const err = typeof params.error === 'string' && params.error.trim() ? params.error.trim() : null
        session.resolveCompleted({ success, error: err })
        if (this.#pending !== session) return
        this.#lastError = success ? null : err || 'codex_login_exchange_failed'
        if (session.submitting) return
        void this.#clearPending(session, false).then(() => {
          if (success) return this.opts.onAuthChanged?.().catch(() => undefined)
        })
      })

      void rpc.exited.then(() => {
        if (this.#pending === session && !session.submitting) {
          session.resolveCompleted({ success: false, error: 'codex_login_exchange_failed' })
          void this.#clearPending(session, false)
        }
      })

      this.#pending = session
      return {
        loginId: session.loginId,
        mode: session.mode,
        authUrl: session.authUrl,
        ...(session.userCode ? { userCode: session.userCode } : {}),
        expiresAt: session.expiresAt,
      }
    } catch (error) {
      if (rpc && this.#pending?.rpc !== rpc) await rpc.close().catch(() => undefined)
      if (error instanceof CodexNativeLoginError) throw error
      if (isEnoent(error)) throw new CodexNativeLoginError('codex_cli_unavailable', 503)
      throw new CodexNativeLoginError('codex_login_start_failed', 502)
    } finally {
      this.#busy = false
    }
  }

  async submit(loginId: unknown, rawCallbackUrl: unknown): Promise<CodexNativeLoginStatus> {
    this.#requireIdle()
    const session = this.#pending
    if (!session || typeof loginId !== 'string' || session.loginId !== loginId || session.mode !== 'chatgpt') {
      throw new CodexNativeLoginError('codex_login_not_found', 409)
    }
    const loopbackUrl = buildLoopbackCallbackUrl(rawCallbackUrl, session.redirectUri, session.expectedState)
    this.#requireAuthChangeAllowed()

    this.#busy = true
    session.submitting = true
    const submitTimeoutMs = this.opts.submitTimeoutMs ?? DEFAULT_SUBMIT_TIMEOUT_MS
    let timeoutHandle: NodeJS.Timeout | undefined

    try {
      const forward = this.opts.forwardCallback ?? defaultForwardCallback
      await forward(loopbackUrl).catch(() => {
        throw new CodexNativeLoginError('codex_login_exchange_failed', 400)
      })

      const outcome = await Promise.race([
        session.completed.then((res) => ({ kind: 'completed' as const, ...res })),
        new Promise<{ kind: 'timeout' }>((resolve) => {
          timeoutHandle = setTimeout(() => resolve({ kind: 'timeout' }), submitTimeoutMs)
        }),
      ])

      if (outcome.kind === 'timeout') {
        await this.#clearPending(session, true)
        throw new CodexNativeLoginError('codex_login_timeout', 504)
      }
      if (!outcome.success) {
        await this.#clearPending(session, false)
        throw new CodexNativeLoginError('codex_login_exchange_failed', 400)
      }

      await this.#clearPending(session, false)
      await this.opts.onAuthChanged?.()
      return await this.status()
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle)
      session.submitting = false
      this.#busy = false
    }
  }

  async cancel(loginId: unknown): Promise<void> {
    const session = this.#pending
    if (!session || session.loginId !== loginId) return
    this.#requireIdle()
    this.#lastError = null
    await this.#clearPending(session, true)
  }

  async logout(): Promise<CodexNativeLoginStatus> {
    this.#requireIdle()
    this.#requireAuthChangeAllowed()

    this.#busy = true
    this.#lastError = null
    await this.#clearPending(undefined, true)
    let rpc: CodexStdioRpcSession | undefined
    try {
      rpc = await this.#openRpc(this.opts.statusTimeoutMs ?? DEFAULT_STATUS_TIMEOUT_MS)
      await rpc.request('account/logout', {}, this.opts.statusTimeoutMs ?? DEFAULT_STATUS_TIMEOUT_MS)
      await rpc.close()
      rpc = undefined
      await this.opts.onAuthChanged?.()
      return {
        available: true,
        authenticated: false,
        authMode: null,
        account: null,
        planType: null,
        pending: null,
      }
    } catch (error) {
      if (error instanceof CodexNativeLoginError) throw error
      if (isEnoent(error)) throw new CodexNativeLoginError('codex_cli_unavailable', 503)
      throw new CodexNativeLoginError('codex_logout_failed', 502)
    } finally {
      if (rpc) await rpc.close().catch(() => undefined)
      this.#busy = false
    }
  }

  close(): void {
    this.#closed = true
    void this.#clearPending(undefined, false)
  }
}
