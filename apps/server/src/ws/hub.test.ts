import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import websocket from '@fastify/websocket'
import { WebSocket } from 'ws'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent } from '@aiveos/protocol'
import { loadConfig } from '../config.js'
import { COOKIE_NAME, signSession } from '../auth/jwt.js'
import { SocketSessionTracker } from '../auth/socketTracker.js'
import { registry } from '../providers/registry.js'
import type { AgentProvider } from '../providers/types.js'
import { registerHub } from './hub.js'

const tempDirs: string[] = []
const eventListeners = new Set<(event: AgentEvent) => void>()

if (!registry.get('hub-test-stub')) {
  registry.register({
    id: 'hub-test-stub',
    displayName: 'Hub Test Stub',
    probe: async () => ({ id: 'hub-test-stub', displayName: 'Hub Test Stub', available: true }),
    start: async () => {},
    stop: async () => {},
    subscribe: (listener: (event: AgentEvent) => void) => {
      eventListeners.add(listener)
      return () => eventListeners.delete(listener)
    },
    listModels: async () => [],
    listProjects: async () => [],
    listSessions: async () => [],
    getSession: async () => null,
    getTranscript: async () => null,
    createSession: async () => {
      throw new Error('not implemented')
    },
    resumeSession: async () => null,
    renameSession: async () => {},
    deleteSession: async () => {},
    startTurn: async () => ({ turnId: 't1' }),
    steer: async () => {},
    interrupt: async () => {},
    answerApproval: async () => {},
  } as unknown as AgentProvider)
}

function emitEvent(event: AgentEvent): void {
  for (const listener of eventListeners) listener(event)
}

function connectWs(url: string, headers?: Record<string, string>) {
  const ws = new WebSocket(url, { headers })
  const queue: unknown[] = []
  const waiters: Array<(msg: unknown) => void> = []
  ws.on('message', (raw) => {
    const parsed = JSON.parse(raw.toString())
    const waiter = waiters.shift()
    if (waiter) waiter(parsed)
    else queue.push(parsed)
  })
  const next = () => {
    if (queue.length) return Promise.resolve(queue.shift())
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out waiting for ws message')), 5_000)
      waiters.push((msg) => {
        clearTimeout(timer)
        resolve(msg)
      })
    })
  }
  return { ws, next }
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('ws/hub', () => {
  it('pre-serializes broadcast events once across multiple connected clients and revokes via socketTracker', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-hub-ws-'))
    tempDirs.push(dir)
    const config = loadConfig({ authDisabled: false, stateDir: dir, workspaceRoots: [dir] })
    const tracker = new SocketSessionTracker()

    const app = Fastify()
    await app.register(cookie)
    await app.register(websocket)
    registerHub(app, config, undefined, undefined, undefined, undefined, undefined, undefined, tracker)
    const address = await app.listen({ port: 0, host: '127.0.0.1' })
    const wsUrl = `${address.replace('http:', 'ws:')}/ws`

    const s1 = signSession(config)
    const s2 = signSession(config)
    const c1 = connectWs(wsUrl, { cookie: `${COOKIE_NAME}=${s1.token}` })
    const c2 = connectWs(wsUrl, { cookie: `${COOKIE_NAME}=${s2.token}` })

    try {
      expect((await c1.next()) as { type: string }).toMatchObject({ type: 'hello' })
      expect((await c2.next()) as { type: string }).toMatchObject({ type: 'hello' })
      expect(tracker.size).toBe(2)

      const stringifySpy = vi.spyOn(JSON, 'stringify')
      emitEvent({ kind: 'thread.title', threadId: 'th-1', title: 'Updated Title' })

      const [m1, m2] = await Promise.all([c1.next(), c2.next()])
      expect(m1).toMatchObject({ type: 'event', event: { kind: 'thread.title', title: 'Updated Title' } })
      expect(m2).toMatchObject({ type: 'event', event: { kind: 'thread.title', title: 'Updated Title' } })
      expect(stringifySpy).toHaveBeenCalledTimes(1)

      // Revoking s1 closes only c1 with 4401
      const c1Closed = new Promise<number>((resolve) => c1.ws.once('close', (code) => resolve(code)))
      tracker.revokeToken((token) => token === s1.token)
      expect(await c1Closed).toBe(4401)
      expect(tracker.size).toBe(1)

      // revokeAll closes c2 with 4401
      const c2Closed = new Promise<number>((resolve) => c2.ws.once('close', (code) => resolve(code)))
      tracker.revokeAll()
      expect(await c2Closed).toBe(4401)
      expect(tracker.size).toBe(0)
    } finally {
      c1.ws.terminate()
      c2.ws.terminate()
      tracker.dispose()
      await app.close()
    }
  })

  it('closes a stalled client with 1013 when bufferedAmount exceeds backpressure ceiling', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-hub-bp-'))
    tempDirs.push(dir)
    const config = loadConfig({ authDisabled: true, stateDir: dir, workspaceRoots: [dir] })

    const fakeSocket = Object.assign(new EventEmitter(), {
      readyState: 1,
      bufferedAmount: 9 * 1024 * 1024,
      send: vi.fn(),
      close: vi.fn(),
      ping: vi.fn(),
      terminate: vi.fn(),
    })

    let routeHandler: ((socket: unknown, req: unknown) => void) | undefined
    const fakeApp = {
      log: { info: vi.fn(), warn: vi.fn() },
      addHook: vi.fn(),
      get: vi.fn((_path: string, _opts: unknown, handler: (socket: unknown, req: unknown) => void) => {
        routeHandler = handler
      }),
    }

    registerHub(fakeApp as unknown as Parameters<typeof registerHub>[0], config)
    expect(routeHandler).toBeDefined()
    routeHandler?.(fakeSocket, { headers: {}, cookies: {} })
    // Even the initial hello triggers backpressure close(1013) without calling send()
    expect(fakeSocket.send).not.toHaveBeenCalled()
    expect(fakeSocket.close).toHaveBeenCalledWith(1013, 'client too slow')
  })
})
