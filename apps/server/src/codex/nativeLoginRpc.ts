import { spawn, type ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { AgentNetworkProxyConnection } from '../agents/networkProxy.js'
import { terminateProcessTree } from '../agents/processTree.js'
import type { ResolvedCommand } from '../agents/runtime.js'

export interface CodexRpcNotification {
  method: string
  params?: Record<string, unknown>
}

export interface CodexStdioRpcSession {
  request<T>(method: string, params: unknown, timeoutMs?: number): Promise<T>
  onNotification(listener: (notification: CodexRpcNotification) => void): () => void
  readonly exited: Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>
  close(): Promise<void>
}

export interface OpenCodexStdioOptions {
  command: ResolvedCommand
  proxy?: AgentNetworkProxyConnection
  spawn?: typeof spawn
  requestTimeoutMs?: number
}

const DEFAULT_RPC_TIMEOUT_MS = 20_000

/**
 * Opens an isolated native `codex app-server` over stdio (no TCP port, no custom
 * profile overrides) so native ChatGPT OAuth / device-code login always reads and
 * writes Codex's real credential store (auth.json or OS keyring).
 */
export async function openCodexStdioRpc(opts: OpenCodexStdioOptions): Promise<CodexStdioRpcSession> {
  const spawnFn = opts.spawn ?? spawn
  const defaultTimeoutMs = opts.requestTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS
  const proxyEnv = opts.proxy?.env
  const env = { ...process.env, ...proxyEnv }
  const args = [
    ...opts.command.args,
    ...(proxyEnv?.HTTP_PROXY ? ['-c', 'features.respect_system_proxy=false'] : []),
    'app-server',
  ]
  const child = spawnFn(opts.command.cmd, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    env,
    windowsHide: true,
  })

  let nextId = 1
  let closed = false
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
  >()
  const listeners = new Set<(notification: CodexRpcNotification) => void>()

  const rejectAll = (reason: Error) => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(reason)
    }
    pending.clear()
  }

  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>((resolve) => {
    let settled = false
    const done = (result: { code: number | null; signal: NodeJS.Signals | null; error?: Error }) => {
      if (settled) return
      settled = true
      rejectAll(result.error ?? new Error(`codex app-server exited (code=${result.code}, signal=${result.signal})`))
      resolve(result)
    }
    child.once('error', (error) => done({ code: null, signal: null, error }))
    child.stdin?.on('error', (error) => done({ code: null, signal: null, error }))
    child.once('close', (code, signal) => done({ code, signal }))
  })

  if (child.stdout) {
    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
    rl.on('line', (line) => {
      const trimmed = line.trim()
      if (!trimmed) return
      let msg: { id?: number; result?: unknown; error?: { message?: string }; method?: string; params?: unknown }
      try {
        msg = JSON.parse(trimmed) as typeof msg
      } catch {
        return
      }
      if (typeof msg.id === 'number') {
        const waiter = pending.get(msg.id)
        if (!waiter) return
        pending.delete(msg.id)
        clearTimeout(waiter.timer)
        if (msg.error) waiter.reject(new Error(msg.error.message || 'codex rpc error'))
        else waiter.resolve(msg.result)
        return
      }
      if (typeof msg.method === 'string') {
        const params =
          msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params)
            ? (msg.params as Record<string, unknown>)
            : undefined
        for (const listener of listeners) listener({ method: msg.method, params })
      }
    })
  }
  // Drain stderr continuously so the child never stalls on a full pipe buffer.
  child.stderr?.resume()

  const writeLine = (payload: unknown) => {
    if (closed || !child.stdin?.writable) throw new Error('codex app-server stdin is closed')
    child.stdin.write(`${JSON.stringify(payload)}\n`)
  }

  const request = <T>(method: string, params: unknown, timeoutMs = defaultTimeoutMs): Promise<T> => {
    const id = nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (pending.delete(id)) reject(new Error(`codex rpc timeout: ${method}`))
      }, timeoutMs)
      pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer })
      try {
        writeLine({ jsonrpc: '2.0', id, method, params })
      } catch (err) {
        pending.delete(id)
        clearTimeout(timer)
        reject(err as Error)
      }
    })
  }

  const close = async () => {
    if (closed) return
    closed = true
    rejectAll(new Error('codex rpc closed'))
    listeners.clear()
    await terminateProcessTree(child, 2_000).catch(() => undefined)
    await opts.proxy?.close().catch(() => undefined)
  }

  try {
    await request('initialize', {
      clientInfo: { name: 'aiveos', title: 'AiveOS', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    })
    writeLine({ jsonrpc: '2.0', method: 'initialized' })
  } catch (err) {
    await close()
    throw err
  }

  return {
    request,
    onNotification(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    exited,
    close,
  }
}

export function isEnoent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
}

export type CodexChildProcess = ChildProcess
