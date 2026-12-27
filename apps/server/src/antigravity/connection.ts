import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { accessSync, constants, lstatSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable, Writable } from 'node:stream'
import { parseEnv } from 'node:util'
import { ndJsonStream, type ClientApp, type ClientConnection } from '@agentclientprotocol/sdk'
import { terminateProcessTree } from '../agents/processTree.js'

const cliShutdowns = new WeakMap<ClientConnection, Promise<void>>()
const CLI_CACHE_TTL_MS = 5_000
let cachedCli: { key: string; file: string; expiresAt: number } | undefined

export class AntigravityCliUnavailableError extends Error {
  readonly statusCode = 503

  constructor() {
    super('当前执行机找不到 Antigravity CLI。请安装 agy，或用 ANTIGRAVITY_BIN 指定其可执行文件。')
  }
}

/** Closing the transport is asynchronous. Wait for the native front to exit. */
export async function closeCli(connection: ClientConnection) {
  connection.close()
  await (cliShutdowns.get(connection) ?? connection.closed)
}

function executable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK)
    return statSync(file).isFile()
  } catch {
    return false
  }
}

export function findCli(override?: string): string | undefined {
  const windows = process.platform === 'win32'
  const command = override?.trim() || 'agy'
  const profile = os.homedir()
  const configuredAppData = process.env.LOCALAPPDATA?.trim()
  const cacheKey = `${command}\0${process.env.PATH ?? ''}\0${configuredAppData ?? ''}\0${profile}`
  if (cachedCli && cachedCli.key === cacheKey && Date.now() < cachedCli.expiresAt && executable(cachedCli.file)) {
    return cachedCli.file
  }

  const name = windows && !path.extname(command) ? `${command}.exe` : command
  let resolved: string | undefined
  if (/[\\/]/.test(name) || path.parse(name).root) {
    const file = path.resolve(name)
    resolved = executable(file) ? file : undefined
  } else {
    const directories = (process.env.PATH ?? '')
      .split(path.delimiter)
      .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
      .filter((entry) => path.isAbsolute(entry))
    resolved = directories.map((dir) => path.join(dir, name)).find(executable)

    if (!resolved) {
      const defaultName = windows ? 'agy.exe' : 'agy'
      if ((windows ? name.toLowerCase() : name) === defaultName) {
        const localAppData =
          configuredAppData && path.isAbsolute(configuredAppData)
            ? configuredAppData
            : path.join(profile, 'AppData', 'Local')
        const installed = windows
          ? path.join(localAppData, 'agy', 'bin', defaultName)
          : path.join(profile, '.local', 'bin', defaultName)
        if (executable(installed)) resolved = installed
      }
    }
  }

  if (resolved) {
    cachedCli = { key: cacheKey, file: resolved, expiresAt: Date.now() + CLI_CACHE_TTL_MS }
  }
  return resolved
}

/** Read the native Gemini API configuration without overriding agy's account login. */
export function nativeApiKeyConnection(homeDir = os.homedir(), env = process.env) {
  const dir = path.join(homeDir, '.gemini')
  try {
    const settings = JSON.parse(readFileSync(path.join(dir, 'antigravity-cli', 'settings.json'), 'utf8'))
    if (settings?.modelProvider !== 'gemini') return undefined
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return undefined
    try {
      const settings = JSON.parse(readFileSync(path.join(dir, 'settings.json'), 'utf8'))
      const authType = settings?.security?.auth?.selectedType
      if (authType && authType !== 'gemini-api-key') return undefined
    } catch {
      // Older installations could configure an API key without a settings file.
    }
  }
  let nativeEnv: NodeJS.ProcessEnv = {}
  try {
    nativeEnv = parseEnv(readFileSync(path.join(dir, '.env'), 'utf8'))
  } catch {
    // The service may already inherit the API key from its environment.
  }
  const apiKey = env.GEMINI_API_KEY ?? nativeEnv.GEMINI_API_KEY
  if (!apiKey?.trim()) return undefined
  return { apiKey: apiKey.trim(), baseUrl: env.GOOGLE_GEMINI_BASE_URL ?? nativeEnv.GOOGLE_GEMINI_BASE_URL }
}

/** Selecting Gemini API Key in ACP can leave a cached method that overrides native Google login. */
export function clearStaleNativeAcpAuth(homeDir = os.homedir(), env = process.env): void {
  if (env.GEMINI_API_KEY?.trim() || env.AGY_ADC_AUTH?.trim() || env.AGY_LLM_GATEWAY_URL?.trim()) return
  const geminiDir = path.join(homeDir, '.gemini')
  const cliDir = path.join(geminiDir, 'antigravity-cli')
  const cachedMethod = path.join(cliDir, 'cache', 'acp-auth-state.json')
  try {
    const stat = lstatSync(cachedMethod)
    if (!stat.isFile() || stat.size > 4096) return
    const selection = JSON.parse(readFileSync(cachedMethod, 'utf8'))
    if (selection?.methodId !== 'gemini-api-key' || Object.keys(selection).length !== 1) return

    const settings = readNativeAuthConfig(path.join(cliDir, 'settings.json'))
    const legacy = settings === null ? readNativeAuthConfig(path.join(geminiDir, 'settings.json')) : null
    const config = readNativeAuthConfig(path.join(geminiDir, 'config', 'config.json'))
    const mode = settings?.auth?.type ?? legacy?.security?.auth?.selectedType
    if (
      settings?.modelProvider ||
      (mode && !['oauth-personal', 'oauth-business'].includes(mode)) ||
      (config?.gateway?.enabled !== false && (config?.gateway?.url || config?.gateway?.baseUrl))
    )
      return

    // This file selects a method. agy keeps the underlying Google credentials separately.
    unlinkSync(cachedMethod)
  } catch {
    // Leave absent, unrecognized or inaccessible native configuration to agy.
  }
}

function readNativeAuthConfig(file: string) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/** AGY's session/list summary can lag behind the persisted conversation. */
export function nativeHistoryRevision(nativeId: string, homeDir = os.homedir()): string | undefined {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(nativeId)) return undefined
  const file = path.join(homeDir, '.gemini', 'antigravity-cli', 'conversations', `${nativeId}.db`)
  const revision = (name: string) => {
    try {
      const stat = statSync(name)
      return stat.isFile() ? `${stat.ino}:${stat.size}:${stat.mtimeMs}` : undefined
    } catch {
      return undefined
    }
  }
  const database = revision(file)
  if (!database) return undefined
  return `${database}:${revision(`${file}-wal`) ?? ''}`
}

export async function connectCli(
  app: ClientApp,
  cwd: string,
  bin: string,
  apiKey?: string,
  baseUrl?: string,
  gateway = false,
  unattended = false,
  workerMode = true,
  proxyEnv?: NodeJS.ProcessEnv,
): Promise<ClientConnection> {
  const env = gateway
    ? { ...process.env, AGY_ACP_ENABLE_GATEWAY_AUTH: 'true' }
    : apiKey
      ? { ...process.env, GEMINI_API_KEY: apiKey, GOOGLE_GEMINI_BASE_URL: baseUrl || undefined }
      : process.env
  // The monolithic ACP server resumes every interrupted conversation at startup.
  // Native session workers isolate execution from discovery and history loading.
  const args = ['acp']
  if (workerMode) args.push('--process-per-session')
  if (unattended) args.push('--dangerously-skip-permissions')
  const childEnv = { ...env, ...proxyEnv }
  if (!gateway && !apiKey && !baseUrl) clearStaleNativeAcpAuth(undefined, childEnv)
  const child = spawn(bin, args, { cwd, env: childEnv, windowsHide: true })
  const exited = new Promise<void>((resolve) => child.once('close', () => resolve()))
  child.stderr.resume()
  try {
    await once(child, 'spawn')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new AntigravityCliUnavailableError()
    throw err
  }
  const stdout = Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>
  const connection = app.connect(ndJsonStream(Writable.toWeb(child.stdin), stdout))
  child.on('error', (error) => connection.close(error))
  const shutdown = connection.closed.then(async () => {
    // EOF lets the ACP front reap its session workers. Fall back to terminating
    // the entire process tree if the CLI does not shut down on its own (prevents
    // orphaned session workers on Windows).
    if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.end()
    const timer = setTimeout(() => {
      void terminateProcessTree(child, 2_000)
    }, 2_000)
    timer.unref?.()
    try {
      await exited
    } finally {
      clearTimeout(timer)
    }
  })
  cliShutdowns.set(connection, shutdown)
  return connection
}

export const deadline = (ms = 10_000) => ({ cancellationSignal: AbortSignal.timeout(ms), stopWaitingOnCancel: true })
