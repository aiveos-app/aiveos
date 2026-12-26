import { describe, expect, it } from 'vitest'
import Fastify from 'fastify'
import websocket from '@fastify/websocket'
import { WebSocket, WebSocketServer } from 'ws'
import { bindExecutionBridge } from '../distributed/bridge.js'
import { RunnerTunnel } from '../distributed/tunnel.js'
import { parseFrame, sendFrame, type Frame } from '../distributed/wire.js'
import { HubTunnelTransport } from './hubTransport.js'

describe('HubTunnelTransport + botPeerOnly execution bridge', () => {
  it('blocks non-bot-peer paths when botPeerOnly is enabled', async () => {
    const sent: Frame[] = []
    const receive = bindExecutionBridge(
      { localUrl: 'http://127.0.0.1:59999', serviceToken: 'secret', botPeerOnly: true },
      {
        send: (frame) => {
          sent.push(frame)
          return true
        },
        onClose: () => {},
      },
    )

    await receive({ type: 'http', id: 'f1', method: 'GET', path: '/api/sessions' })
    await receive({ type: 'http', id: 'f2', method: 'GET', path: '/api/files/content?path=/etc/passwd' })
    await receive({ type: 'open', id: 'f3', path: '/ws/terminal' })

    expect(sent).toEqual([
      { type: 'failure', id: 'f1', error: 'path_not_allowed' },
      { type: 'failure', id: 'f2', error: 'path_not_allowed' },
      { type: 'failure', id: 'f3', error: 'path_not_allowed' },
    ])
  })

  it('forwards POST requests and /ws/bot-peer streams over RunnerTunnel', async () => {
    const localApp = Fastify({ logger: false })
    await localApp.register(websocket)
    localApp.post('/api/bot-peer/sessions', async (req) => ({
      echo: req.body,
      data: [],
    }))
    localApp.get('/ws/bot-peer', { websocket: true }, (socket) => {
      socket.on('message', (raw: Buffer) => {
        const msg = JSON.parse(raw.toString())
        if (msg.type === 'auth') {
          socket.send(JSON.stringify({ type: 'ready', runnerId: 'r1' }))
          socket.send(
            JSON.stringify({
              type: 'event',
              event: { kind: 'session.status', threadId: 's1', status: 'working' },
            }),
          )
        }
      })
    })
    const localUrl = await localApp.listen({ host: '127.0.0.1', port: 0 })

    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    await new Promise<void>((resolve) => wss.once('listening', () => resolve()))
    const address = wss.address()
    if (!address || typeof address === 'string') throw new Error('expected port')

    let serverTunnel: RunnerTunnel | undefined
    const connected = new Promise<void>((resolve) => {
      wss.once('connection', (socket) => {
        serverTunnel = new RunnerTunnel(socket)
        resolve()
      })
    })

    const runnerWs = new WebSocket(`ws://127.0.0.1:${address.port}`)
    await new Promise<void>((resolve) => runnerWs.once('open', () => resolve()))
    const receive = bindExecutionBridge(
      { localUrl, serviceToken: 'svc-token', botPeerOnly: true },
      {
        send: (frame) => sendFrame(runnerWs, frame),
        onClose: (cleanup) => runnerWs.on('close', cleanup),
      },
    )
    runnerWs.on('message', (raw) => {
      void receive(parseFrame(raw))
    })
    await connected

    const transport = new HubTunnelTransport({
      getTunnel: (id) => (id === 'r1' ? serverTunnel : undefined),
      getRunnerName: (id) => (id === 'r1' ? 'Runner 1' : undefined),
    })

    const res = await transport.request<{ echo: { grantToken: string } }>('r1', '/api/bot-peer/sessions', {
      grantToken: 'tok',
    })
    expect(res.status).toBe(200)
    expect(res.body.echo.grantToken).toBe('tok')

    const events: unknown[] = []
    const readyPromise = new Promise<void>((resolve) => {
      const stop = transport.subscribe('r1', 'tok', {
        onReady: () => {},
        onState: () => {},
        onEvent: (event) => {
          events.push(event)
          stop()
          resolve()
        },
      })
    })
    await readyPromise
    expect(events).toEqual([{ kind: 'session.status', threadId: 's1', status: 'working' }])

    runnerWs.close()
    await new Promise<void>((resolve) => wss.close(() => resolve()))
    await localApp.close()
  })
})
