/**
 * Owns the lifecycle of the `codex app-server` child process.
 *
 * Two modes:
 *  - managed (default): spawn and babysit our own app-server on a loopback port.
 *  - attach: connect to an app-server someone else is running (CODEX_WS_URL).
 *
 * The server must bind loopback: app-server refuses to start a non-loopback
 * WS listener without auth, and we never want this port reachable anyway.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { resolveCodexBin } from '../agents/runtime.js'
import { codexProfileLaunch, type AgentConnection } from '../agents/profileRuntime.js'
import { codexNativeModelProvider } from '../agents/codexNativeProvider.js'
import { NativeAgentConfigStore } from '../agents/nativeConfig.js'
import type { AppServerRequest } from './AppServerClient.js'

export interface SupervisorOptions {
  /** When set, we attach to this URL instead of spawning. */
  attachUrl?: string
  host?: string
  port?: number
  /** Extra args passed through to `codex app-server`. */
  extraArgs?: string[]
  /** Working directory for the app-server process itself. */
  cwd?: string
  /** Explicit Codex entry point (CODEX_BIN). Wins over runtime packs. */
  bin?: string
  /** Runtime packs directory; `current` is re-read on every spawn. */
  agentsDir?: string
  stateDir?: string
  onLog?: (line: string) => void
  connection?: AgentConnection
  proxyEnv?: () => NodeJS.ProcessEnv | undefined
}

export class AppServerSupervisor extends EventEmitter {
  #opts: SupervisorOptions & Required<Pick<SupervisorOptions, 'host' | 'port' | 'extraArgs' | 'cwd'>>
  #child?: ChildProcess
  #stopping = false
  #restarts = 0
  /** Pending crash-backoff spawn, so restart() can cancel it. */
  #restartTimer?: NodeJS.Timeout
  #modelProvider?: string
  #loginApiKey?: string
  #loginConfigured = false

  constructor(opts: SupervisorOptions = {}) {
    super()
    this.#opts = {
      host: '127.0.0.1',
      port: 8788,
      extraArgs: [],
      cwd: process.cwd(),
      ...opts,
    }
  }

  get url(): string {
    if (this.#opts.attachUrl) return this.#opts.attachUrl
    return `ws://${this.#opts.host}:${this.#opts.port}`
  }

  get isManaged(): boolean {
    return !this.#opts.attachUrl
  }

  get modelProvider(): string | undefined {
    return this.#modelProvider
  }

  /** Load a managed profile into Codex's process-local credential store. */
  async configureClient(request: AppServerRequest): Promise<void> {
    if (this.#loginApiKey === undefined || this.#loginConfigured) return
    const child = this.#child
    const apiKey = this.#loginApiKey
    // Codex may fall back to defaults on a configuration error. Never send a
    // managed key unless the effective credential store is explicitly ephemeral.
    const result = await request<{ config?: { cli_auth_credentials_store?: string } }>('config/read', {})
    if (result.config?.cli_auth_credentials_store !== 'ephemeral') {
      throw new Error('Codex profile requires ephemeral authentication storage')
    }
    if (child !== this.#child) throw new Error('Codex app-server restarted during authentication')
    if (apiKey) {
      try {
        await request('account/login/start', { type: 'apiKey', apiKey })
      } catch {
        throw new Error('Codex profile authentication failed')
      }
    }
    if (child !== this.#child) throw new Error('Codex app-server restarted during authentication')
    this.#loginConfigured = true
  }

  async start(): Promise<void> {
    if (this.#opts.attachUrl) {
      this.#log(`attaching to external app-server at ${this.#opts.attachUrl}`)
      return
    }
    if (this.#child) return
    this.#spawn()
    await this.#waitForReady()
  }

  #spawn() {
    // A backoff timer may already be waiting to do this; two children would
    // fight over the listen port and restart-loop each other.
    if (this.#child) return
    if (this.#restartTimer) {
      clearTimeout(this.#restartTimer)
      this.#restartTimer = undefined
    }
    // Resolved on every spawn, never cached: switching a runtime pack's
    // `current` must take effect on the respawn that follows the update.
    const { cmd, args } = resolveCodexBin({ bin: this.#opts.bin, agentsDir: this.#opts.agentsDir })
    if (this.#opts.stateDir) new NativeAgentConfigStore(this.#opts.stateDir).repairCodex()
    const connection = this.#opts.connection?.()
    this.#modelProvider = codexNativeModelProvider(undefined, Boolean(connection?.baseUrl || connection?.apiKey))
    const profile = codexProfileLaunch(connection, this.#modelProvider)
    this.#loginApiKey = profile.loginApiKey
    this.#loginConfigured = false
    const proxyEnv = this.#opts.proxyEnv?.()
    const env = { ...process.env, ...profile.env, ...proxyEnv }
    // An inherited Codex access token would take precedence over the isolated
    // profile login and could be sent to the selected gateway.
    if (profile.loginApiKey !== undefined) delete env.CODEX_ACCESS_TOKEN
    const fullArgs = [
      ...args,
      ...profile.args,
      ...(proxyEnv?.HTTP_PROXY ? ['-c', 'features.respect_system_proxy=false'] : []),
      'app-server',
      '--listen',
      `ws://${this.#opts.host}:${this.#opts.port}`,
      ...this.#opts.extraArgs,
    ]
    this.#log(`spawning: ${cmd} ${fullArgs.join(' ')}`)
    const child = spawn(cmd, fullArgs, {
      cwd: this.#opts.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
      // Behind PM2 / a service there is no console to inherit, so the Codex
      // launcher (node.exe) otherwise gets a new visible console window.
      windowsHide: true,
    })
    this.#child = child

    const pipe = (stream: NodeJS.ReadableStream | null, tag: string) => {
      stream?.on('data', (buf: Buffer) => {
        for (const line of buf.toString().split(/\r?\n/)) {
          if (line.trim()) this.#log(`[${tag}] ${line}`)
        }
      })
    }
    pipe(child.stdout, 'app-server')
    pipe(child.stderr, 'app-server:err')

    child.on('exit', (code, signal) => {
      this.#child = undefined
      this.#log(`app-server exited (code=${code} signal=${signal})`)
      this.emit('exit', code, signal)
      if (this.#stopping) return
      // Restart with a bounded backoff. The clients above us handle
      // reconnection and will re-resume their threads.
      const delay = Math.min(500 * 2 ** this.#restarts, 15_000)
      this.#restarts++
      this.#log(`restarting app-server in ${delay}ms`)
      this.#restartTimer = setTimeout(() => {
        this.#restartTimer = undefined
        if (this.#stopping) return
        this.#spawn()
      }, delay)
    })
  }

  async #waitForReady(timeoutMs = 30_000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    const readyUrl = `http://${this.#opts.host}:${this.#opts.port}/readyz`
    while (Date.now() < deadline) {
      if (!this.#child) {
        // Process died during startup; the exit handler will retry.
        throw new Error('app-server exited before becoming ready')
      }
      try {
        const res = await fetch(readyUrl)
        if (res.ok) {
          this.#restarts = 0
          this.#log('app-server is ready')
          return
        }
      } catch {
        /* not listening yet */
      }
      await new Promise((r) => setTimeout(r, 250))
    }
    throw new Error(`app-server not ready within ${timeoutMs}ms (${readyUrl})`)
  }

  #log(line: string) {
    if (this.#opts.onLog) this.#opts.onLog(line)
    else this.emit('log', line)
  }

  /**
   * Replace the running app-server with a fresh spawn, picking up whatever the
   * runtime pack's `current` points at now.
   *
   * Deliberately not `stop()` + `start()`: `stop()` leaves `#stopping` set, so
   * the exit handler would swallow the respawn. In-flight turns are lost — the
   * caller warns the user before asking for this.
   */
  async restart(): Promise<void> {
    if (this.#opts.attachUrl) return
    const child = this.#child
    if (child) {
      this.#stopping = true
      await this.#kill(child)
      this.#stopping = false
    }
    this.#restarts = 0
    this.#spawn()
    await this.#waitForReady()
  }

  async stop(): Promise<void> {
    this.#stopping = true
    if (this.#restartTimer) {
      clearTimeout(this.#restartTimer)
      this.#restartTimer = undefined
    }
    const child = this.#child
    if (!child) return
    await this.#kill(child)
  }

  #kill(child: ChildProcess): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
        resolve()
      }, 5_000)
      child.once('exit', () => {
        clearTimeout(timeout)
        resolve()
      })
      if (process.platform === 'win32' && child.pid) {
        // CODEX_BIN can be a Node launcher; killing only it leaves codex.exe listening.
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
      } else child.kill()
    })
  }
}
