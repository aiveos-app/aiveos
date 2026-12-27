import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { AppServerClient } from './AppServerClient.js'

const servers: WebSocketServer[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve())
        }),
    ),
  )
})

function startServer(onConnection: (ws: import('ws').WebSocket) => void): Promise<string> {
  return new Promise((resolve) => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    servers.push(wss)
    wss.on('connection', onConnection)
    wss.once('listening', () => {
      const addr = wss.address() as AddressInfo
      resolve(`ws://127.0.0.1:${addr.port}`)
    })
  })
}

describe('AppServerClient', () => {
  it('single-flights concurrent start() calls and waits until handshake completes', async () => {
    let connections = 0
    const url = await startServer((ws) => {
      connections += 1
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString())
        if (msg.method === 'initialize') {
          setTimeout(() => {
            ws.send(JSON.stringify({ id: msg.id, result: { userAgent: 'aiveos/0.175.0', platformOs: 'win32' } }))
          }, 30)
        }
      })
    })

    const client = new AppServerClient({ url })
    try {
      const first = client.start()
      const second = client.start()
      expect(client.isReady).toBe(false)
      await Promise.all([first, second])
      expect(client.isReady).toBe(true)
      expect(connections).toBe(1)
    } finally {
      await client.close()
    }
  })

  it('cleans up the request timeout if ws.send throws synchronously', async () => {
    const url = await startServer((ws) => {
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString())
        if (msg.method === 'initialize') {
          ws.send(JSON.stringify({ id: msg.id, result: { userAgent: 'aiveos/0.175.0', platformOs: 'win32' } }))
        }
      })
    })

    const client = new AppServerClient({ url, requestTimeoutMs: 60_000 })
    try {
      await client.start()
      const clearSpy = vi.spyOn(globalThis, 'clearTimeout')
      // Simulate synchronous WebSocket send failure (e.g. broken pipe)
      const wsProto = (await import('ws')).default.prototype
      vi.spyOn(wsProto, 'send').mockImplementationOnce(() => {
        throw new Error('socket write failed')
      })

      await expect(client.request('thread/list', {})).rejects.toThrow('socket write failed')
      expect(clearSpy).toHaveBeenCalled()
    } finally {
      await client.close()
    }
  })
})
