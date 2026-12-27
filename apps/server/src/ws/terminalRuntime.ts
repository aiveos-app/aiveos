import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import path from 'node:path'
import type { WebSocket } from 'ws'
import type { IPty } from 'node-pty'
import type { Terminal as HeadlessTerminal } from '@xterm/headless'
import type { SerializeAddon } from '@xterm/addon-serialize'
import type { Config } from '../config.js'
import { terminalEnvironment } from './terminalEnv.js'

export type PtyModule = typeof import('node-pty')

/** Hard cap so a stuck client cannot fork-bomb the host with shells. */
export const MAX_SESSIONS = 4
/** Output is chunked at the pty layer already; this caps a single WS frame. */
export const MAX_FRAME_CHARS = 256 * 1024
/**
 * Rows of scrollback kept in the server-side mirror, and therefore the most a
 * snapshot can carry. Deliberately NOT the browser's 5000: this string goes
 * over a phone's WiFi, and nobody scrolls back a thousand lines on a phone.
 */
export const SNAPSHOT_SCROLLBACK = 1000
/** The reaper's tick. The timeout it applies is `config.terminal.idleTimeoutMs`. */
export const SWEEP_MS = 60_000
/** How long an attaching client can be held before its snapshot, in characters. */
export const MAX_PENDING_CHARS = 256 * 1024
/** Backpressure ceiling for a single attached terminal socket (4 MiB). */
export const MAX_SOCKET_BUFFERED_BYTES = 4 * 1024 * 1024
/** Server-side ping/pong watchdog interval, matching ws/hub.ts. */
export const HEARTBEAT_MS = 30_000
/** Cache TTL for `terminalShells()` PATH scans. */
const SHELLS_CACHE_TTL_MS = 60_000

export type ClientMessage =
  | { type: 'input'; data: string }
  | { type: 'resize'; cols: number; rows: number }
  | { type: 'restart' }
  | { type: 'ping' }

export type ServerMessage =
  | { type: 'ready'; id: string; shell: string; cwd: string; attached: boolean; pid: number }
  | { type: 'snapshot'; data: string }
  | { type: 'output'; data: string }
  | { type: 'exit'; exitCode: number }
  | { type: 'error'; message: string }
  | { type: 'pong' }

/**
 * One attached browser socket.
 *
 * `ready` is the gate between "the snapshot is coming" and "output flows":
 * output that reaches this client in between has to be held in `pending`,
 * because it is not in the snapshot and sending it early would put it *before*
 * the screen it belongs after.
 */
export type Conn = { socket: WebSocket; ready: boolean; pending: string[]; pendingChars: number; alive: boolean }

/** One shell, with everything a browser needs to pick it back up. */
export type TerminalRecord = {
  id: string
  pty: IPty
  /** A headless xterm fed the exact same bytes, so a screen can be re-created. */
  mirror: HeadlessTerminal
  serialize: SerializeAddon
  /** Subscriptions to the *current* pty; replaced wholesale on restart. */
  subs: { dispose(): void }[]
  conns: Set<Conn>
  cols: number
  rows: number
  shell: string
  cwd: string
  /** Last client message, or the moment the last client left — the reaper's clock. */
  lastActivity: number
}

export type MirrorCtor = new (options: ConstructorParameters<typeof HeadlessTerminal>[0]) => HeadlessTerminal

let ptyModule: PtyModule | null = null
let ptyLoadError: string | null = null
let mirrorCtor: MirrorCtor | null = null

export async function loadPty(): Promise<PtyModule> {
  if (ptyModule) return ptyModule
  if (ptyLoadError) throw new Error(ptyLoadError)
  try {
    ptyModule = await import('node-pty')
    return ptyModule
  } catch (err) {
    ptyLoadError =
      `终端不可用：node-pty 加载失败（${(err as Error).message}）。` +
      '本机可能需要安装 C++ 构建工具后重新 npm install。'
    throw new Error(ptyLoadError)
  }
}

/**
 * The headless terminal class.
 *
 * Dynamic on purpose, and not for lazy-loading: `@xterm/headless` is CommonJS
 * with no `exports` map, and Node does not detect the named export in it, so a
 * static `import { Terminal }` type-checks and then throws at load time in the
 * built ESM. (`@xterm/addon-serialize` next to it is a plain import — its named
 * export *is* detected.)
 *
 * Both shapes are handled because the two runtimes in this repo disagree: Node
 * gives `{ default: { Terminal } }`, while tsx — which the scripts run under —
 * gives `{ Terminal }` and no `default` at all.
 */
export async function loadMirror(): Promise<MirrorCtor> {
  if (mirrorCtor) return mirrorCtor
  const mod = (await import('@xterm/headless')) as unknown as {
    default?: { Terminal: MirrorCtor }
    Terminal?: MirrorCtor
  }
  const ctor = mod.default?.Terminal ?? mod.Terminal
  if (!ctor) {
    throw new Error('终端不可用：@xterm/headless 没有导出 Terminal。')
  }
  mirrorCtor = ctor
  return mirrorCtor
}

/** Whether the terminal feature can work at all — surfaced to the UI. */
export async function terminalAvailability(config: Config): Promise<{
  enabled: boolean
  reason?: string
}> {
  if (!config.terminal.enabled) return { enabled: false, reason: '终端已在服务端关闭（AIVEOS_TERMINAL=off）' }
  try {
    // Both halves: without the mirror there is no snapshot, and a terminal that
    // silently loses its screen on every reattach is worse than a hidden tab.
    await Promise.all([loadPty(), loadMirror()])
    return { enabled: true }
  } catch (err) {
    return { enabled: false, reason: (err as Error).message }
  }
}

let shellsCache: { key: string; expiresAt: number; shells: string[] } | null = null

export function clearTerminalShellsCache(): void {
  shellsCache = null
}

/** Offer only known, installed shells, using the same PATH as the PTY. */
export async function terminalShells(config: Config): Promise<string[]> {
  const env = terminalEnvironment(config)
  const searchPath = Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] ?? ''
  const cacheKey = `${config.terminal.shell}\0${searchPath}`
  const now = Date.now()
  if (shellsCache && shellsCache.key === cacheKey && now < shellsCache.expiresAt) {
    return [...shellsCache.shells]
  }
  const dirs = searchPath.split(path.delimiter).filter((dir) => path.isAbsolute(dir))
  const names = process.platform === 'win32' ? ['powershell.exe', 'pwsh.exe', 'cmd.exe'] : ['bash', 'zsh', 'sh', 'fish']
  const shells = [config.terminal.shell]
  for (const name of names) {
    if (shells.some((shell) => path.basename(shell).toLowerCase() === name)) continue
    for (const dir of dirs) {
      const candidate = path.join(dir, name)
      try {
        await access(candidate, constants.X_OK)
        shells.push(candidate)
        break
      } catch {
        // Shell is not installed in this directory.
      }
    }
  }
  shellsCache = { key: cacheKey, expiresAt: now + SHELLS_CACHE_TTL_MS, shells }
  return [...shells]
}

/** A geometry from the query string, or the classic 80x24 if it is nonsense. */
export function dimension(raw: unknown, max: number, fallback: number): number {
  const n = Math.floor(Number(raw))
  if (!Number.isFinite(n) || n < 2) return fallback
  return Math.min(n, max)
}

export function sendRaw(socket: WebSocket, payload: string): void {
  if (socket.readyState !== 1) return
  if (socket.bufferedAmount > MAX_SOCKET_BUFFERED_BYTES) {
    try {
      socket.close(1013, 'client too slow')
    } catch {
      /* socket already closing */
    }
    return
  }
  try {
    socket.send(payload)
  } catch {
    /* socket died mid-send */
  }
}

export function send(socket: WebSocket, message: ServerMessage): void {
  sendRaw(socket, JSON.stringify(message))
}
