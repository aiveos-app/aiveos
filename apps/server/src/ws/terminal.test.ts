import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config.js'
import { SocketSessionTracker } from '../auth/socketTracker.js'

const spawnedPtys: Array<{
  pid: number
  cols: number
  rows: number
  writes: string[]
  resizes: Array<[number, number]>
  killed: boolean
  emitData: (data: string) => void
  emitExit: (exitCode: number) => void
}> = []

vi.mock('node-pty', () => ({
  spawn: (_shell: string, _args: string[], opts: { cols: number; rows: number }) => {
    const dataListeners = new Set<(data: string) => void>()
    const exitListeners = new Set<(e: { exitCode: number }) => void>()
    const record = {
      pid: 1000 + spawnedPtys.length,
      cols: opts.cols,
      rows: opts.rows,
      writes: [] as string[],
      resizes: [] as Array<[number, number]>,
      killed: false,
      emitData: (data: string) => {
        for (const fn of [...dataListeners]) fn(data)
      },
      emitExit: (exitCode: number) => {
        for (const fn of [...exitListeners]) fn({ exitCode })
      },
    }
    spawnedPtys.push(record)
    return {
      pid: record.pid,
      write: (data: string) => record.writes.push(data),
      resize: (cols: number, rows: number) => {
        record.cols = cols
        record.rows = rows
        record.resizes.push([cols, rows])
      },
      kill: () => {
        record.killed = true
      },
      onData: (fn: (data: string) => void) => {
        dataListeners.add(fn)
        return { dispose: () => dataListeners.delete(fn) }
      },
      onExit: (fn: (e: { exitCode: number }) => void) => {
        exitListeners.add(fn)
        return { dispose: () => exitListeners.delete(fn) }
      },
    }
  },
}))

let pendingMirrorCallbacks: Array<() => void> = []
let deferMirrorCallbacks = false
const serializeCalls: Array<{ excludeAltBuffer?: boolean }> = []

vi.mock('@xterm/headless', () => {
  class FakeMirror {
    cols: number
    rows: number
    constructor(opts: { cols: number; rows: number }) {
      this.cols = opts.cols
      this.rows = opts.rows
    }
    write(_data: string, cb?: () => void) {
      if (!cb) return
      if (deferMirrorCallbacks) pendingMirrorCallbacks.push(cb)
      else cb()
    }
    resize(cols: number, rows: number) {
      this.cols = cols
      this.rows = rows
    }
    reset() {}
    dispose() {}
  }
  return { Terminal: FakeMirror, default: { Terminal: FakeMirror } }
})

vi.mock('@xterm/addon-serialize', () => ({
  SerializeAddon: class FakeSerialize {
    activate() {}
    serialize(opts?: { excludeAltBuffer?: boolean }) {
      serializeCalls.push({ excludeAltBuffer: opts?.excludeAltBuffer })
      return 'SNAPSHOT_BODY'
    }
  },
}))

import { clearTerminalShellsCache, registerTerminal, terminalShells } from './terminal.js'

const tempDirs: string[] = []

function makeFakeSocket(bufferedAmount = 0) {
  const sent: string[] = []
  const socket = Object.assign(new EventEmitter(), {
    readyState: 1,
    bufferedAmount,
    sent,
    parsed: () => sent.map((s) => JSON.parse(s)),
    send: vi.fn((payload: string) => {
      sent.push(payload)
    }),
    close: vi.fn(function (this: { readyState: number; emit: (e: string) => void }) {
      this.readyState = 3
      this.emit('close')
    }),
    ping: vi.fn(),
    terminate: vi.fn(function (this: { readyState: number; emit: (e: string) => void }) {
      this.readyState = 3
      this.emit('close')
    }),
  })
  return socket
}

function createHarness(config: ReturnType<typeof loadConfig>, tracker?: SocketSessionTracker) {
  let routeHandler: ((socket: unknown, req: unknown) => Promise<void>) | undefined
  const onCloseHooks: Array<() => Promise<void>> = []
  const fakeApp = {
    log: { info: vi.fn(), warn: vi.fn() },
    addHook: vi.fn((name: string, fn: () => Promise<void>) => {
      if (name === 'onClose') onCloseHooks.push(fn)
    }),
    get: vi.fn((_path: string, _opts: unknown, handler: (socket: unknown, req: unknown) => Promise<void>) => {
      routeHandler = handler
    }),
  }
  registerTerminal(fakeApp as unknown as Parameters<typeof registerTerminal>[0], config, tracker)
  return {
    connect: async (socket: ReturnType<typeof makeFakeSocket>, query: Record<string, string> = {}) => {
      if (!routeHandler) throw new Error('route handler not registered')
      await routeHandler(socket, { query, headers: {}, cookies: {} })
    },
    close: async () => {
      for (const hook of onCloseHooks) await hook()
    },
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  spawnedPtys.length = 0
  pendingMirrorCallbacks = []
  deferMirrorCallbacks = false
  serializeCalls.length = 0
  clearTerminalShellsCache()
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('ws/terminal', () => {
  it('enforces MAX_PENDING_CHARS by total characters and delivers snapshot before pending output', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-term-pending-'))
    tempDirs.push(dir)
    const config = loadConfig({ authDisabled: true, stateDir: dir, workspaceRoots: [dir] })
    const harness = createHarness(config)
    deferMirrorCallbacks = true

    try {
      const sock = makeFakeSocket()
      await harness.connect(sock, { cwd: dir, cols: '80', rows: '24' })
      expect(sock.parsed()[0]).toMatchObject({ type: 'ready' })
      const pty = spawnedPtys[0]
      expect(pty).toBeDefined()
      if (!pty) return

      // Send 3 chunks of 100k chars before snapshot barrier finishes:
      // first 2 fit within 256 KiB (200k <= 262,144), 3rd (300k > 262,144) is dropped!
      const chunk = 'a'.repeat(100_000)
      pty.emitData(chunk)
      pty.emitData(chunk)
      pty.emitData(chunk)

      // Snapshot not yet flushed, only 'ready' has been sent
      expect(sock.parsed().map((m) => m.type)).toEqual(['ready'])

      // Flush mirror barrier
      for (const cb of pendingMirrorCallbacks.splice(0)) cb()

      const messages = sock.parsed()
      expect(messages.map((m) => m.type)).toEqual(['ready', 'snapshot', 'output', 'output'])
      expect(messages[1]).toEqual({ type: 'snapshot', data: 'SNAPSHOT_BODY' })
      expect(messages[2]).toEqual({ type: 'output', data: chunk })
      expect(messages[3]).toEqual({ type: 'output', data: chunk })
    } finally {
      await harness.close()
    }
  })

  it('rejects NaN, Infinity, and float resize payloads while accepting valid integers', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-term-resize-'))
    tempDirs.push(dir)
    const config = loadConfig({ authDisabled: true, stateDir: dir, workspaceRoots: [dir] })
    const harness = createHarness(config)

    try {
      const sock = makeFakeSocket()
      await harness.connect(sock, { cwd: dir, cols: '80', rows: '24' })
      expect(sock.parsed()[0]).toMatchObject({ type: 'ready' })
      const pty = spawnedPtys[0]
      expect(pty).toBeDefined()
      if (!pty) return

      for (const bad of [
        { type: 'resize', cols: Number.NaN, rows: 30 },
        { type: 'resize', cols: Number.POSITIVE_INFINITY, rows: 30 },
        { type: 'resize', cols: 100.5, rows: 30 },
        { type: 'resize', cols: 100, rows: 30.2 },
        { type: 'resize', cols: 0, rows: 0 },
      ]) {
        sock.emit('message', Buffer.from(JSON.stringify(bad)))
      }
      expect(pty.resizes).toEqual([])

      sock.emit('message', Buffer.from(JSON.stringify({ type: 'resize', cols: 120, rows: 40 })))
      expect(pty.resizes).toEqual([[120, 40]])
    } finally {
      await harness.close()
    }
  })

  it('pre-serializes output once across viewers and closes slow sockets (>4 MiB bufferedAmount) with 1013', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-term-bp-'))
    tempDirs.push(dir)
    const config = loadConfig({ authDisabled: true, stateDir: dir, workspaceRoots: [dir] })
    const harness = createHarness(config)

    try {
      const fast = makeFakeSocket(0)
      await harness.connect(fast, { cwd: dir, cols: '80', rows: '24' })
      const termId = fast.parsed()[0].id as string

      const slow = makeFakeSocket(0)
      await harness.connect(slow, { id: termId, cols: '80', rows: '24' })
      // Same size attach keeps excludeAltBuffer = false
      expect(serializeCalls.at(-1)).toEqual({ excludeAltBuffer: false })

      const stringifySpy = vi.spyOn(JSON, 'stringify')
      spawnedPtys[0]?.emitData('hello\n')
      expect(stringifySpy).toHaveBeenCalledTimes(1)

      // Now stall `slow` above 4 MiB ceiling
      slow.bufferedAmount = 5 * 1024 * 1024
      spawnedPtys[0]?.emitData('burst\n')
      expect(slow.close).toHaveBeenCalledWith(1013, 'client too slow')
    } finally {
      await harness.close()
    }
  })

  it('terminates unresponsive sockets via 30s ping/pong watchdog and supports socketTracker revocation', async () => {
    vi.useFakeTimers()
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-term-hb-'))
    tempDirs.push(dir)
    const config = loadConfig({ authDisabled: true, stateDir: dir, workspaceRoots: [dir] })
    const tracker = new SocketSessionTracker()
    const harness = createHarness(config, tracker)

    try {
      const deadSock = makeFakeSocket()
      await harness.connect(deadSock, { cwd: dir, cols: '80', rows: '24' })
      expect(tracker.size).toBe(1)

      // First tick: sends ping, marks alive = false
      await vi.advanceTimersByTimeAsync(30_000)
      expect(deadSock.ping).toHaveBeenCalledTimes(1)
      expect(deadSock.terminate).not.toHaveBeenCalled()

      // Second tick with no pong: terminates dead socket
      await vi.advanceTimersByTimeAsync(30_000)
      expect(deadSock.terminate).toHaveBeenCalledTimes(1)

      // Re-attach live socket and verify socketTracker.revokeAll closes it with 4401
      const liveSock = makeFakeSocket()
      await harness.connect(liveSock, { id: deadSock.parsed()[0].id, cols: '80', rows: '24' })
      tracker.revokeAll()
      expect(liveSock.close).toHaveBeenCalledWith(4401, 'unauthorized')
    } finally {
      tracker.dispose()
      await harness.close()
    }
  })

  it('caches terminalShells() for 60s', async () => {
    vi.useFakeTimers()
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-term-shells-'))
    tempDirs.push(dir)
    const config = loadConfig({ authDisabled: true, stateDir: dir, workspaceRoots: [dir] })
    const first = await terminalShells(config)
    const second = await terminalShells(config)
    expect(second).toEqual(first)
    expect(second).not.toBe(first)
  })
})
