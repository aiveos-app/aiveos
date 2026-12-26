import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer as createHttpServer, request } from 'node:http'
import { createServer as createTcpServer, type AddressInfo, type Server, type Socket } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentNetworkProxyStore } from './networkProxy.js'

const managed = () => ({ managed: true, available: true })
let directory: string | undefined
let store: AgentNetworkProxyStore | undefined
const servers: Server[] = []
const sockets = new Set<Socket>()

function openStore() {
  directory = mkdtempSync(path.join(os.tmpdir(), 'aiveos-network-proxy-'))
  store = new AgentNetworkProxyStore(directory)
  return store
}

async function listen(server: Server) {
  servers.push(server)
  server.on('connection', (socket: Socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  await once(server.listen(0, '127.0.0.1'), 'listening')
  return (server.address() as AddressInfo).port
}

function connect(proxy: string | undefined) {
  if (!proxy) throw new Error('missing proxy environment')
  return new Promise<number | undefined>((resolve, reject) => {
    const req = request(proxy, { method: 'CONNECT', path: 'model.example.test:443', agent: false })
    req.on('connect', (res, socket) => {
      socket.destroy()
      resolve(res.statusCode)
    })
    req.on('error', reject)
    req.setTimeout(2000, () => req.destroy(new Error('CONNECT timed out')))
    req.end()
  })
}

afterEach(async () => {
  await store?.close()
  for (const socket of sockets) socket.destroy()
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))))
  if (directory?.startsWith(path.join(os.tmpdir(), 'aiveos-network-proxy-'))) {
    rmSync(directory, { recursive: true, force: true })
  }
  vi.unstubAllEnvs()
})

describe('agent network proxy', () => {
  it('applies only on restart and forwards CONNECT through the saved HTTP proxy', async () => {
    const proxy = openStore()
    vi.stubEnv('NO_PROXY', 'runner.internal')
    const targets: string[] = []
    const upstream = createHttpServer()
    upstream.on('connect', (req, socket) => {
      targets.push(req.url ?? '')
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    })
    const port = await listen(upstream)
    await proxy.start(() => true)
    proxy.save('codex', { url: `http://127.0.0.1:${port}`, noProxy: 'mcp.internal' })
    expect(proxy.env('codex')).toBeUndefined()

    await proxy.restart('codex', async () => {
      const env = proxy.env('codex')
      expect(env?.NO_PROXY?.split(',')).toEqual(
        expect.arrayContaining(['localhost', '127.0.0.1', '::1', 'runner.internal', 'mcp.internal']),
      )
      expect(await connect(env?.HTTPS_PROXY)).toBe(200)
    })
    expect(targets).toEqual(['model.example.test:443'])
    expect(proxy.env('antigravity')).toBeUndefined()
    expect(proxy.status('codex', managed()).restartRequired).toBe(false)
    proxy.save('codex', { url: '', noProxy: '' })
    expect(proxy.status('codex', managed()).restartRequired).toBe(true)
    await proxy.restart('codex', async () => expect(proxy.env('codex')).toBeUndefined())
  })

  it('passes the destination hostname to a SOCKS5 upstream', async () => {
    const proxy = openStore()
    const names: string[] = []
    const upstream = createTcpServer((socket) => {
      socket.once('data', () => {
        socket.write(Buffer.from([5, 0]))
        socket.once('data', (message) => {
          names.push(message.subarray(5, 5 + message.readUInt8(4)).toString())
          socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]))
        })
      })
    })
    const port = await listen(upstream)
    proxy.save('antigravity', { url: `socks5h://127.0.0.1:${port}`, noProxy: '' })
    expect(proxy.env('antigravity')).toBeUndefined()
    const loginProxy = await proxy.openSavedProxy('antigravity')
    try {
      expect(await connect(loginProxy?.env.HTTPS_PROXY)).toBe(200)
      expect(proxy.env('antigravity')).toBeUndefined()
    } finally {
      await loginProxy?.close()
    }
    await proxy.restart('antigravity', async () => {
      expect(await connect(proxy.env('antigravity')?.HTTPS_PROXY)).toBe(200)
    })
    expect(names).toEqual(['model.example.test', 'model.example.test'])
  })
})
