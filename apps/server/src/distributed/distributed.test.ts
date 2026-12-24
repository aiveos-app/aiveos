import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import Fastify from 'fastify'
import websocket from '@fastify/websocket'
import { WebSocket } from 'ws'
import crypto from 'node:crypto'
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RunnerStore } from './runnerStore.js'
import type { Config } from '../config.js'
import { hashPin } from '../config.js'
import { signSession, COOKIE_NAME } from '../auth/jwt.js'
import { createHub, parsePublicOrigins, tokenHash } from './hubApp.js'
import { bindExecutionBridge, connectRunner, parseHubUrl } from './bridge.js'
import {
  allowedPath,
  MAX_BODY,
  PROTOCOL,
  TIMEOUT,
  requestTimeout,
  WORKBENCH_P2P_HEADER,
  WORKBENCH_PEER_PATH,
  type Frame,
} from './wire.js'
import { assertFree, port } from './runtime.js'
import { AgentProfileStore } from '../agents/profiles.js'
import { AgentNetworkProxyStore } from '../agents/networkProxy.js'
import { registerAgentNetworkProxyRoutes } from '../routes/agentNetworkProxy.js'
import { registerAgentProfileRoutes } from '../routes/agentProfiles.js'
import { NativeAgentConfigStore } from '../agents/nativeConfig.js'
import { CodexGlobalStore } from '../agents/codexGlobal.js'
import { registerCodexGlobalRoutes } from '../routes/codexGlobal.js'
import { sendFileTransfer } from '../files/transfer.js'
import { registerUploadRoutes } from '../routes/uploads.js'

const serviceToken = crypto.randomBytes(32).toString('hex')
const tokens = [crypto.randomBytes(32).toString('hex'), crypto.randomBytes(32).toString('hex')]
const image = Buffer.from([0, 255, 128, 10, 13, 42])
let interruptedReads = 0
const config: Config = {
  host: '127.0.0.1',
  port: 0,
  secret: crypto.randomBytes(32).toString('hex'),
  pinHash: hashPin('test-login'),
  authDisabled: false,
  sessionTtlMs: 60_000,
  sessionVersion: 1,
  workspaceRoots: [],
  codex: { port: 0 },
  opencode: { port: 0 },
  stateDir: '',
  agentsDir: '',
  installDir: '',
  releaseDir: '',
  update: { enabled: false, channel: 'stable', ttlMs: 0 },
  webDist: 'missing-test-web-dist',
  trustProxy: false,
  terminal: { enabled: true, shell: '', idleTimeoutMs: 60_000 },
  logLevel: 'silent',
}
const cookie = `${COOKIE_NAME}=${signSession(config).token}`
let hub: Awaited<ReturnType<typeof createHub>>
let hubUrl: string
const backends: ReturnType<typeof Fastify>[] = []
const agentRestarts: string[] = []
const stops: (() => void)[] = []
const clients: WebSocket[] = []
const turns = [0, 0]
const profileDirs: string[] = []

async function until(check: () => Promise<boolean>, timeout = 5_000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('condition did not become true')
}
async function online(id: string) {
  const response = await hub.inject({ url: '/api/runners', headers: { cookie } })
  return response.json().data.find((r: { id: string }) => r.id === id)?.online === true
}
function client(path: string, headers: Record<string, string> = { cookie }) {
  const ws = new WebSocket(hubUrl.replace('http:', 'ws:') + path, { headers })
  clients.push(ws)
  const messages: { data: Buffer; binary: boolean }[] = []
  ws.on('message', (data, binary) => messages.push({ data: Buffer.from(data as Buffer), binary }))
  ws.on('error', () => undefined)
  return {
    ws,
    async next() {
      await until(async () => messages.length > 0)
      return messages.shift()!
    },
  }
}

beforeAll(async () => {
  for (let index = 0; index < 2; index++) {
    const app = Fastify()
    await app.register(websocket)
    app.addHook('onRequest', async (req, reply) => {
      if (req.headers.authorization !== `Bearer ${serviceToken}`) return reply.code(401).send({ error: 'private' })
    })
    const profileDir = mkdtempSync(path.join(os.tmpdir(), 'aiveos-tunnel-profiles-'))
    profileDirs.push(profileDir)
    registerUploadRoutes(app, {
      ...config,
      authDisabled: true,
      workspaceRoots: [profileDir],
      stateDir: profileDir,
    })
    for (const kind of ['download', 'video'] as const) {
      app.route<{ Querystring: { path: string } }>({
        method: ['GET', 'HEAD'],
        url: `/api/files/${kind}`,
        handler: (req, reply) =>
          sendFileTransfer(
            [profileDir],
            req.query.path,
            kind === 'video',
            req.headers.range,
            req.method === 'HEAD',
            reply,
          ),
      })
    }
    registerCodexGlobalRoutes(
      app,
      { ...config, authDisabled: true },
      new CodexGlobalStore({ home: profileDir, env: {} }),
    )
    registerAgentProfileRoutes(
      app,
      { ...config, authDisabled: true },
      new AgentProfileStore(profileDir),
      undefined,
      new NativeAgentConfigStore(profileDir, { home: profileDir, env: {} }),
    )
    const networkProxy = new AgentNetworkProxyStore(profileDir)
    registerAgentNetworkProxyRoutes(
      app,
      { ...config, authDisabled: true },
      networkProxy,
      () => ({ managed: true, available: true }),
      async (id) => {
        agentRestarts.push(`${index}:${id}`)
      },
    )
    app.addHook('onClose', () => networkProxy.close())
    app.get('/api/sessions/interrupted', () => {
      if (++interruptedReads === 1)
        for (const ws of hub.websocketServer.clients) if (ws.protocol === PROTOCOL) ws.terminate()
      return { index, interruptedReads }
    })
    app.get('/api/sessions', () => ({
      data: [{ id: 'same-id', provider: 'codex', title: `runner-${index}`, cwd: `/workspace/${index}` }],
    }))
    app.post('/api/sessions', async (req) => ({ id: 'created', index, body: req.body }))
    app.post('/api/sessions/same-id/open', () => ({ opened: true, index }))
    app.get<{ Querystring: { over?: string } }>('/api/sessions/large', (req, reply) =>
      reply.type('application/octet-stream').send(Buffer.alloc(MAX_BODY + (req.query.over ? 1 : 0), 0x5a)),
    )
    app.get('/api/files/locations', () => ({ data: [index === 0 ? '/' : 'D:\\'] }))
    app.get('/api/files/content', (req) => ({ index, query: req.query }))
    app.put('/api/files/content', (req, reply) => {
      if ((req.body as { rev: string }).rev !== 'current') return reply.code(409).send({ error: 'file_changed' })
      return { index, body: req.body }
    })
    app.get('/api/images/picture.png', (_req, reply) =>
      reply.header('cache-control', 'private, max-age=31536000, immutable').type('image/png').send(image),
    )
    app.get('/api/files/image', (_req, reply) =>
      reply
        .header('cache-control', 'private, max-age=0')
        .header('x-content-type-options', 'nosniff')
        .type('image/png')
        .send(image),
    )
    app.get('/ws', { websocket: true }, (ws) => {
      ws.send(JSON.stringify({ type: 'hello', runner: index, approvalId: 'same-approval' }))
      ws.on('message', (raw) => {
        const message = JSON.parse(raw.toString())
        if (message.type === 'startTurn') turns[index]++
        ws.send(
          JSON.stringify({
            type: 'ack',
            runner: index,
            requestId: message.clientRequestId,
            approvalId: message.requestId,
            turns: turns[index],
          }),
        )
      })
    })
    app.get('/ws/terminal', { websocket: true }, (ws) => {
      ws.send(JSON.stringify({ type: 'snapshot', data: `screen-${index}` }))
      ws.on('message', (data, binary) => ws.send(data, { binary }))
    })
    await app.listen({ host: '127.0.0.1', port: 0 })
    backends.push(app)
  }
  hub = await createHub(
    config,
    tokens.map((token, index) => ({ id: `r${index}`, name: `机器 ${index}`, tokenHash: tokenHash(token) })),
    'r0',
    '',
  )
  hubUrl = await hub.listen({ host: '127.0.0.1', port: 0 })
  for (let index = 0; index < 2; index++)
    stops.push(
      connectRunner({
        hubUrl: hubUrl.replace('http:', 'ws:'),
        runnerId: `r${index}`,
        token: tokens[index],
        localUrl: `http://127.0.0.1:${(backends[index].server.address() as { port: number }).port}`,
        serviceToken,
      }),
    )
  await until(async () => (await online('r0')) && (await online('r1')))
}, 15_000)

afterAll(async () => {
  stops.forEach((stop) => {
    stop()
  })
  clients.forEach((ws) => {
    ws.terminate()
  })
  await hub?.close()
  await Promise.all(backends.map((app) => app.close()))
  for (const dir of profileDirs) rmSync(dir, { recursive: true, force: true })
})

describe('distributed Hub and two reverse runners', () => {
  it('allows upload peer negotiation through the self-hosted Hub and rejects it on the Hosted bridge', async () => {
    const peerPath = '/api/files/uploads/peer'
    const send = vi.fn(() => true)
    const receive = bindExecutionBridge({ localUrl: 'http://127.0.0.1:1', serviceToken }, { send, onClose: () => {} })
    await receive({ type: 'http', id: 'peer', path: peerPath + '?offer=1', method: 'POST' })
    expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'failure', id: 'peer', error: 'path_not_allowed' })

    const result = await hub.inject({
      method: 'POST',
      url: '/r/r1' + peerPath,
      headers: { cookie },
      payload: { sdp: 'invalid' },
    })
    expect(result.statusCode).toBe(400)
    expect(result.json()).toMatchObject({ error: 'upload_bad_offer' })
  })

  it('delivers binary upload chunks to the selected runner using its upload tunnel', async () => {
    const id = crypto.randomBytes(16).toString('hex')
    const directory = profileDirs[1]
    const base = '/r/r1/api/files/uploads'
    const bytes = Buffer.from([0, 255, 128, 10, 13, 42])
    const start = await hub.inject({
      method: 'POST',
      url: base,
      headers: { cookie },
      payload: { id, directory, relativePath: 'upload.bin', type: 'file', size: bytes.length, policy: 'ask' },
    })
    expect(start.statusCode).toBe(200)
    const chunk = base + '/' + id + '/chunk?offset=0'
    const headers = { cookie, 'content-type': 'application/octet-stream' }
    expect(
      (
        await hub.inject({
          method: 'PUT',
          url: chunk,
          payload: bytes,
          headers: { 'content-type': 'application/octet-stream' },
        })
      ).statusCode,
    ).toBe(401)
    await until(async () => {
      const result = await hub.inject({ method: 'PUT', url: chunk, payload: bytes, headers })
      if (result.statusCode === 503) return false
      expect(result.json()).toMatchObject({ state: 'pending', offset: bytes.length })
      return true
    })
    const status = await hub.inject({ url: base + '/' + id, headers: { cookie } })
    expect(status.json()).toMatchObject({ offset: bytes.length })
    const result = await hub.inject({
      method: 'POST',
      url: base + '/' + id + '/complete',
      headers: { cookie },
      payload: {},
    })
    expect(result.json()).toMatchObject({ state: 'complete' })
    expect(readFileSync(path.join(directory, 'upload.bin'))).toEqual(bytes)
    expect((await hub.inject({ url: '/r/r0/api/files/uploads/' + id, headers: { cookie } })).statusCode).toBe(404)
  })

  it('stores proxy settings on the selected runner and only restarts on the separate request', async () => {
    const url = '/r/r1/api/agents/antigravity/network-proxy'
    const headers = { cookie }
    const saved = await hub.inject({
      method: 'PUT',
      url,
      headers,
      payload: { url: 'socks5h://user:secret@127.0.0.1:1080', noProxy: 'internal.test' },
    })
    expect(saved.statusCode).toBe(200)
    expect(saved.json()).toMatchObject({ url: 'socks5h://127.0.0.1:1080', hasCredentials: true, restartRequired: true })
    expect(saved.body).not.toContain('secret')
    expect(agentRestarts).toEqual([])
    const other = await hub.inject({ url: '/r/r0/api/agents/antigravity/network-proxy', headers })
    expect(other.json()).toMatchObject({ url: '', restartRequired: false })
    const restartUrl = '/r/r1/api/agents/antigravity/restart'
    expect((await hub.inject({ method: 'POST', url: restartUrl })).statusCode).toBe(401)
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await hub.inject({ method: 'POST', url: restartUrl, headers })
      expect(response.statusCode).toBe(200)
      expect(response.json()).toMatchObject({ restartRequired: false, noProxy: 'internal.test' })
    }
    expect(agentRestarts).toEqual(['1:antigravity', '1:antigravity'])
  })

  it('manages named Antigravity suppliers through the same runner profile routes', async () => {
    const url = '/r/r1/api/agent-profiles/antigravity'
    const headers = { cookie }
    const created = await hub.inject({
      method: 'POST',
      url,
      headers,
      payload: {
        name: 'Gemini gateway',
        apiKey: 'managed-test-secret',
        baseUrl: 'https://gemini.example.test',
      },
    })
    expect(created.statusCode).toBe(201)
    const id = created.json().data.antigravity[0].id
    expect(created.body).not.toContain('managed-test-secret')
    const enabled = await hub.inject({ method: 'POST', url: `${url}/${id}/activate`, headers })
    expect(enabled.json().active.antigravity).toBe(id)
    const edited = await hub.inject({
      method: 'PATCH',
      url: `${url}/${id}`,
      headers,
      payload: { name: 'Updated Gemini' },
    })
    expect(edited.json().data.antigravity[0]).toMatchObject({ name: 'Updated Gemini', hasApiKey: true, active: true })
    const restored = await hub.inject({ method: 'POST', url: `${url}/native/activate`, headers })
    expect(restored.json().active.antigravity).toBeNull()
    const removed = await hub.inject({ method: 'DELETE', url: `${url}/${id}`, headers })
    expect(removed.json().data.antigravity).toEqual([])
  })

  it('saves, rotates and removes the Gemini key only on the selected runner', async () => {
    const url = '/r/r1/api/agent-profiles/antigravity/key'
    const headers = { cookie }
    for (const method of ['GET', 'PUT'] as const) expect((await hub.inject({ method, url })).statusCode).toBe(401)
    for (const apiKey of ['first-runner-key', 'replacement-runner-key']) {
      const saved = await hub.inject({ method: 'PUT', url, headers, payload: { apiKey } })
      expect(saved.statusCode).toBe(200)
      expect(saved.json()).toEqual({ hasApiKey: true, baseUrl: null })
      expect((await hub.inject({ url, headers })).json()).toEqual({ hasApiKey: true, baseUrl: null })
    }
    const baseUrl = 'https://gemini.example.test'
    const updated = await hub.inject({ method: 'PUT', url, headers, payload: { baseUrl } })
    expect(updated.statusCode).toBe(200)
    expect(updated.json()).toEqual({ hasApiKey: true, baseUrl })
    const other = await hub.inject({ url: '/r/r0/api/agent-profiles/antigravity/key', headers })
    expect(other.json()).toEqual({ hasApiKey: false, baseUrl: null })
    for (const payload of [
      {},
      { apiKey: '  ' },
      { apiKey: 123 },
      { baseUrl: 'ftp://example.test' },
      { baseUrl: 'https://example.test?key=secret' },
    ])
      expect((await hub.inject({ method: 'PUT', url, headers, payload })).statusCode).toBe(400)
    expect((await hub.inject({ url, headers })).json()).toEqual({ hasApiKey: true, baseUrl })
    const cleared = await hub.inject({ method: 'PUT', url, headers, payload: { apiKey: null } })
    expect(cleared.json()).toEqual({ hasApiKey: false, baseUrl: null })
  })

  it('keeps agent profiles on the selected runner across the authenticated tunnel', async () => {
    const created = await hub.inject({
      method: 'POST',
      url: '/r/r1/api/agent-profiles/codex',
      headers: { cookie },
      payload: { name: 'Runner one gateway', apiKey: 'runner-one-private-key' },
    })
    expect(created.statusCode).toBe(201)
    expect(created.body).not.toContain('runner-one-private-key')
    const id = created.json().data.codex[0].id
    const active = await hub.inject({
      method: 'POST',
      url: `/r/r1/api/agent-profiles/codex/${id}/activate`,
      headers: { cookie },
    })
    expect(active.statusCode).toBe(200)
    expect(active.json().active.codex).toBe(id)
    const other = await hub.inject({ url: '/r/r0/api/agent-profiles', headers: { cookie } })
    expect(other.statusCode).toBe(200)
    expect(other.json().data.codex).toEqual([])
    expect(other.json().active.codex).toBeNull()
    const denied = await hub.inject({ url: '/r/r1/api/agent-profiles' })
    expect(denied.statusCode).toBe(401)
  })

  it('edits native config only on the selected runner through the tunnel', async () => {
    const read = await hub.inject({ url: '/r/r1/api/agent-profiles', headers: { cookie } })
    const updated = await hub.inject({
      method: 'PATCH',
      url: '/r/r1/api/agent-profiles/claude/native',
      headers: { cookie },
      payload: {
        revision: read.json().native.claude.revision,
        baseUrl: 'https://runner-one.example.test',
        apiKey: 'native-private',
      },
    })
    expect(updated.statusCode).toBe(200)
    expect(updated.json().native.claude).toMatchObject({ baseUrl: 'https://runner-one.example.test', hasApiKey: true })
    expect(updated.body).not.toContain('native-private')
    const other = await hub.inject({ url: '/r/r0/api/agent-profiles', headers: { cookie } })
    expect(other.json().native.claude).toMatchObject({ baseUrl: null, hasApiKey: false, exists: false })
  })

  it('authenticates once at the Hub and keeps private runner tokens out of the list', async () => {
    expect((await hub.inject('/api/runners')).statusCode).toBe(401)
    const login = await hub.inject({ method: 'POST', url: '/api/auth/login', payload: { pin: 'test-login' } })
    expect(login.statusCode).toBe(200)
    expect(login.headers['set-cookie']).toBeTruthy()
    const result = await hub.inject({ url: '/api/runners', headers: { cookie } })
    expect(result.json().data).toHaveLength(2)
    expect(result.body).not.toContain('tokenHash')
    expect(result.body).not.toContain(tokens[0])
    expect(
      (await hub.inject({ url: '/api/runners', headers: { cookie, host: new URL(hubUrl).host, origin: hubUrl } }))
        .statusCode,
    ).toBe(200)
  })

  it('accepts every configured public origin and nothing else', async () => {
    expect(() => parsePublicOrigins('https://Hub.LAN:3000')).toThrow('lowercase')
    expect(() => parsePublicOrigins('https://hub.lan:3000/')).toThrow()
    const app = await createHub(
      config,
      [{ id: 'r0', name: 'machine 0', tokenHash: tokenHash(tokens[0]) }],
      'r0',
      'https://hub.lan:3000,https://127.0.0.1:3000',
    )
    try {
      for (const origin of ['https://hub.lan:3000', 'https://127.0.0.1:3000']) {
        expect(
          (
            await app.inject({
              method: 'POST',
              url: '/api/auth/login',
              headers: { origin },
              payload: { pin: 'test-login' },
            })
          ).statusCode,
        ).toBe(200)
      }
      expect((await app.inject({ url: '/api/hub', headers: { origin: 'https://attacker.example' } })).statusCode).toBe(
        403,
      )
      // Top-level navigations carry no Origin header and must stay available.
      expect((await app.inject({ url: '/api/hub' })).statusCode).toBe(200)
    } finally {
      await app.close()
    }
  })

  it('routes identical local IDs to the selected machine', async () => {
    for (let i = 0; i < 2; i++) {
      const response = await hub.inject({ url: `/r/r${i}/api/sessions?provider=all`, headers: { cookie } })
      expect(response.statusCode).toBe(200)
      expect(response.json().data[0]).toMatchObject({ id: 'same-id', title: `runner-${i}` })
    }
  })

  it('returns file locations from the selected Runner through the Hub', async () => {
    const linux = await hub.inject({ url: '/r/r0/api/files/locations', headers: { cookie } })
    const windows = await hub.inject({ url: '/r/r1/api/files/locations', headers: { cookie } })
    expect(linux.statusCode).toBe(200)
    expect(windows.statusCode).toBe(200)
    expect(linux.json()).toEqual({ data: ['/'] })
    expect(windows.json()).toEqual({ data: ['D:\\'] })
  })

  it('relays large downloads and video ranges using bounded tunnel responses', async () => {
    const file = path.join(profileDirs[0], 'large.mp4')
    const payload = Buffer.alloc(MAX_BODY + 19, 0x5a)
    payload[0] = 0
    payload[payload.length - 1] = 0xff
    writeFileSync(file, payload)
    const query = '?path=' + encodeURIComponent(file)
    const range = await hub.inject({
      url: '/r/r0/api/files/video' + query,
      headers: { cookie, range: 'bytes=-19' },
    })
    expect(range.statusCode).toBe(206)
    expect(range.headers['content-range']).toBe(`bytes ${MAX_BODY}-${payload.length - 1}/${payload.length}`)
    expect(range.rawPayload).toEqual(payload.subarray(MAX_BODY))
    const download = await hub.inject({ url: '/r/r0/api/files/download' + query, headers: { cookie } })
    expect(download.statusCode).toBe(200)
    expect(download.rawPayload.equals(payload)).toBe(true)
    expect(download.headers['content-disposition']).toContain('attachment')
  }, 20_000)

  it('forwards JSON bodies and query strings without changing file revisions', async () => {
    const created = await hub.inject({
      method: 'POST',
      url: '/r/r1/api/sessions',
      headers: { cookie },
      payload: { cwd: 'D:\\代码\\demo', provider: 'claude' },
    })
    expect(created.json()).toMatchObject({ index: 1, body: { cwd: 'D:\\代码\\demo' } })
    const read = await hub.inject({ url: '/r/r0/api/files/content?path=%2Fworkspace%2Ftest.txt', headers: { cookie } })
    expect(read.json().query.path).toBe('/workspace/test.txt')
    const stale = await hub.inject({
      method: 'PUT',
      url: '/r/r1/api/files/content',
      headers: { cookie },
      payload: { path: 'a', text: 'b', rev: 'stale' },
    })
    expect(stale.statusCode).toBe(409)
    expect(stale.json().error).toBe('file_changed')
    const opened = await hub.inject({ method: 'POST', url: '/r/r1/api/sessions/same-id/open', headers: { cookie } })
    expect(opened.statusCode).toBe(200)
    expect(opened.json()).toMatchObject({ opened: true, index: 1 })
  })

  it('forwards a response at the byte limit and rejects a larger one', async () => {
    const url = '/r/r0/api/sessions/large'
    const atLimit = await hub.inject({ url, headers: { cookie } })
    expect(atLimit.statusCode).toBe(200)
    expect(atLimit.rawPayload.equals(Buffer.alloc(MAX_BODY, 0x5a))).toBe(true)

    const overLimit = await hub.inject({ url: `${url}?over=1`, headers: { cookie } })
    expect(overLimit.statusCode).toBe(502)
    expect(await online('r0')).toBe(true)
  })

  it('preserves image bytes, MIME and private immutable caching', async () => {
    const response = await hub.inject({ url: '/r/r0/api/images/picture.png', headers: { cookie } })
    expect(response.rawPayload).toEqual(image)
    expect(response.headers['content-type']).toBe('image/png')
    expect(response.headers['cache-control']).toContain('private')
    expect(response.headers['cache-control']).toContain('immutable')
  })

  it('forwards authenticated workspace image previews with their original bytes and headers', async () => {
    const url = '/r/r0/api/files/image?path=D%3A%5Cworkspace%5Cpicture.png&refresh=1'
    expect((await hub.inject(url)).statusCode).toBe(401)
    const response = await hub.inject({ url, headers: { cookie } })
    expect(response.statusCode).toBe(200)
    expect(response.rawPayload).toEqual(image)
    expect(response.headers['content-type']).toBe('image/png')
    expect(response.headers['cache-control']).toBe('private, max-age=0')
    expect(response.headers['x-content-type-options']).toBe('nosniff')
  })

  it('isolates chat and approval traffic between machines', async () => {
    const a = client('/r/r0/ws')
    const b = client('/r/r1/ws')
    expect(JSON.parse((await a.next()).data.toString()).runner).toBe(0)
    expect(JSON.parse((await b.next()).data.toString()).runner).toBe(1)
    a.ws.send(JSON.stringify({ type: 'answerApproval', requestId: 'same-approval', clientRequestId: 'answer' }))
    expect(JSON.parse((await a.next()).data.toString())).toMatchObject({
      runner: 0,
      approvalId: 'same-approval',
      requestId: 'answer',
    })
  })

  it('forwards terminal snapshots and binary frames without corruption', async () => {
    const terminal = client('/r/r1/ws/terminal?id=local-shell&cols=80&rows=24')
    expect(JSON.parse((await terminal.next()).data.toString()).data).toBe('screen-1')
    terminal.ws.send(image, { binary: true })
    const echo = await terminal.next()
    expect(echo.binary).toBe(true)
    expect(echo.data).toEqual(image)
  })

  it('rejects unsigned HTTP, cross-origin HTTP and browser WebSockets', async () => {
    expect((await hub.inject('/r/r0/api/sessions')).statusCode).toBe(401)
    expect(
      (await hub.inject({ url: '/r/r0/api/sessions', headers: { cookie, origin: 'https://attacker.example' } }))
        .statusCode,
    ).toBe(403)
    for (const [headers, status] of [
      [{}, 401],
      [{ cookie, origin: 'https://attacker.example' }, 403],
    ] as [Record<string, string>, number][]) {
      const ws = client('/r/r0/ws', headers).ws
      const actual = await new Promise<number>((resolve) =>
        ws.on('unexpected-response', (_req, response) => {
          resolve(response.statusCode!)
          response.resume()
          ws.terminate()
        }),
      )
      expect(actual).toBe(status)
    }
  })

  it('negotiates workbench peers only for supported runners and closes the signed-out session', async () => {
    const signalingHub = await createHub(
      config,
      tokens.map((token, index) => ({ id: `r${index}`, name: `Runner ${index}`, tokenHash: tokenHash(token) })),
      'r0',
    )
    const address = await signalingHub.listen({ host: '127.0.0.1', port: 0 })
    const createRunner = (index: number, supportsP2p: boolean) =>
      new WebSocket(address.replace('http:', 'ws:') + '/runner/connect', PROTOCOL, {
        headers: {
          authorization: `Bearer ${tokens[index]}`,
          'x-runner-id': `r${index}`,
          ...(supportsP2p ? { [WORKBENCH_P2P_HEADER]: '1' } : {}),
        },
      })
    const modern = createRunner(0, true)
    const legacy = createRunner(1, false)
    const closed: string[] = []
    modern.on('message', (raw) => {
      const frame = JSON.parse(raw.toString()) as Frame
      if (frame.type === 'close') closed.push(frame.id)
      else if (frame.type === 'http' && frame.path === WORKBENCH_PEER_PATH) {
        modern.send(
          JSON.stringify({
            type: 'response',
            id: frame.id,
            status: 201,
            headers: {},
            body: Buffer.from(JSON.stringify({ sdp: 'answer' })).toString('base64'),
          } satisfies Frame),
        )
      }
    })
    try {
      const login = await signalingHub.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { pin: 'test-login' },
      })
      expect(login.statusCode).toBe(200)
      const sessionCookie = login.cookies.find((entry) => entry.name === COOKIE_NAME)
      expect(sessionCookie).toBeDefined()
      const sessionHeaders = { cookie: `${COOKIE_NAME}=${sessionCookie?.value ?? ''}` }

      await until(async () => modern.readyState === WebSocket.OPEN && legacy.readyState === WebSocket.OPEN)
      const runners = await signalingHub.inject({ url: '/api/runners', headers: sessionHeaders })
      expect(runners.json().data).toMatchObject([{ id: 'r0', workbenchP2p: true }, { id: 'r1' }])
      expect(runners.json().data[1]).not.toHaveProperty('workbenchP2p')
      const offer = (runner: string, headers: Record<string, string>) =>
        signalingHub.inject({
          url: `/r/${runner}${WORKBENCH_PEER_PATH}`,
          method: 'POST',
          headers,
          payload: { sdp: 'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n' },
        })
      expect((await offer('r0', {})).statusCode).toBe(401)
      expect((await offer('r0', { ...sessionHeaders, origin: 'https://foreign.example' })).statusCode).toBe(403)
      expect((await offer('r1', sessionHeaders)).statusCode).toBe(404)
      const answer = await offer('r0', sessionHeaders)
      expect(answer.statusCode).toBe(201)
      const { id, sdp } = answer.json()
      expect(sdp).toBe('answer')
      await signalingHub.inject({ method: 'DELETE', url: `/r/r1${WORKBENCH_PEER_PATH}/${id}`, headers: sessionHeaders })
      expect(closed).toEqual([])
      expect(
        (await signalingHub.inject({ method: 'POST', url: '/api/auth/logout', headers: sessionHeaders })).statusCode,
      ).toBe(200)
      await until(async () => closed.includes(id))
    } finally {
      modern.terminate()
      legacy.terminate()
      await signalingHub.close()
    }
  })

  it('rejects wrong runner credentials and duplicate live identities', async () => {
    for (const [token, status] of [
      ['x'.repeat(64), 401],
      [tokens[0], 409],
    ] as const) {
      const ws = new WebSocket(hubUrl.replace('http:', 'ws:') + '/runner/connect', PROTOCOL, {
        headers: { authorization: `Bearer ${token}`, 'x-runner-id': 'r0' },
      })
      ws.on('error', () => undefined)
      const response = new Promise<number>((resolve) =>
        ws.on('unexpected-response', (_req, res) => {
          resolve(res.statusCode!)
          res.resume()
          ws.terminate()
        }),
      )
      expect(await response).toBe(status)
    }
  })

  it('allows the agent-runtime and app-update endpoints through the tunnel', () => {
    for (const path of [
      '/api/agents',
      '/api/providers/codex/quota',
      '/api/providers/claude/quota?refresh=1',
      '/api/providers/antigravity/quota',
      '/api/agents/codex/update',
      '/api/agents/claude/check',
      '/api/codex/global',
      '/api/codex/global/document?id=test',
      '/api/codex/global/skills',
      '/api/agent-profiles/antigravity/models',
      '/api/agent-profiles/antigravity/profile-0123456789abcdef/models',
      '/api/system/update',
      '/api/system/update/check',
    ]) {
      expect(allowedPath(path)).toBe(true)
    }
    for (const path of [
      '/api/agents/codex',
      '/api/providers/unknown/quota',
      '/api/providers/codex/quota/private',
      '/api/agents/x/delete',
      '/api/system/other',
      '/api/codex/global/auth.json',
      '/api/codex/global/../auth',
    ]) {
      expect(allowedPath(path)).toBe(false)
    }
  })

  it('gives signed release lookups and PM2 launches enough time across the tunnel', () => {
    expect(requestTimeout('/api/system/update')).toBe(180_000)
    expect(requestTimeout('/api/system/update?channel=stable')).toBe(180_000)
    expect(requestTimeout('/api/system/update/check?channel=latest')).toBe(180_000)
    expect(requestTimeout('/api/agents/codex/update')).toBe(TIMEOUT)
    expect(requestTimeout('/api/system/other')).toBe(TIMEOUT)
  })

  it('routes global document edits to the selected runner and requires Hub authentication', async () => {
    const catalog = await hub.inject({ url: '/r/r1/api/codex/global', headers: { cookie } })
    expect(catalog.statusCode).toBe(200)
    const id = catalog.json().entries[0].id
    const read = await hub.inject({ url: `/r/r1/api/codex/global/document?id=${id}`, headers: { cookie } })
    const saved = await hub.inject({
      method: 'PUT',
      url: '/r/r1/api/codex/global/document',
      headers: { cookie },
      payload: {
        id,
        text: 'runner-1 rules',
        revision: read.json().revision,
      },
    })
    expect(saved.statusCode).toBe(200)
    expect(saved.headers['cache-control']).toBe('no-store')
    const other = await hub.inject({ url: `/r/r0/api/codex/global/document?id=${id}`, headers: { cookie } })
    expect(other.json().text).toBe('')
    expect((await hub.inject('/r/r1/api/codex/global')).statusCode).toBe(401)
  })

  it('rejects non-execution paths and unknown runners', async () => {
    expect((await hub.inject({ url: '/r/r0/api/auth/login', headers: { cookie } })).statusCode).toBe(404)
    // The body shape matters: the custom handler must win over Fastify's
    // default serializer, which would replace `{ error }` with
    // `{statusCode,error,message}` and break the client's code mapping.
    const unknown = await hub.inject({ url: '/r/missing/api/sessions', headers: { cookie } })
    expect(unknown.statusCode).toBe(404)
    expect(unknown.json()).toEqual({ error: 'unknown_runner' })
    expect(unknown.headers['cache-control']).toBe('no-store')
    for (const path of [
      'https://example.com/api/files',
      '//example.com',
      '/api/images/%2e%2e',
      '/api/../auth/login',
      '/api/files\\content',
      '/api/auth/login',
    ])
      expect(allowedPath(path)).toBe(false)
  })

  it('accepts WS and WSS Hub addresses across machines while rejecting invalid transports and embedded credentials', () => {
    for (const url of [
      'ws://192.168.1.10:5900',
      'ws://hub.lan:5900',
      'ws://[fd00::10]:5900',
      'wss://vibe.example.com',
    ]) {
      expect(parseHubUrl(url).href).toBe(new URL(url).href)
    }
    for (const url of [
      'http://192.168.1.10:5900',
      'https://hub.lan',
      'ws://user:password@hub.lan:5900',
      'wss://user@hub.lan',
      'not-a-url',
    ]) {
      expect(() => parseHubUrl(url)).toThrow()
    }
    expect(() =>
      connectRunner({
        hubUrl: 'ws://hub.lan:5900',
        runnerId: 'test',
        token: tokens[0],
        localUrl: 'http://192.168.1.10:5901',
        serviceToken,
      }),
    ).toThrow('loopback')
  })

  it('allows port 3000 only for the Hub and refuses reserved or occupied executor ports', async () => {
    expect(port('3000', 5900, 'hub')).toBe(3000)
    expect(() => port('8788', 5900, 'hub')).toThrow('reserved')
    expect(() => port('3000', 5900)).toThrow('reserved')
    expect(() => port('8788', 6900)).toThrow('reserved')
    const occupied = (backends[0].server.address() as { port: number }).port
    await expect(assertFree([occupied])).rejects.toThrow('occupied')
  })

  it('retries an interrupted GET once on the same runner after a simultaneous disconnect', async () => {
    interruptedReads = 0
    const response = await hub.inject({ url: '/r/r1/api/sessions/interrupted', headers: { cookie } })
    expect(response.json()).toEqual({ index: 1, interruptedReads: 2 })
    await until(async () => await online('r0'))
  })

  it('reconnects the reverse link and never replays an execution command', async () => {
    const chat = client('/r/r0/ws')
    await chat.next()
    chat.ws.send(JSON.stringify({ type: 'startTurn', clientRequestId: 'turn-1' }))
    expect(JSON.parse((await chat.next()).data.toString()).turns).toBe(1)
    for (const ws of hub.websocketServer.clients) if (ws.protocol === PROTOCOL) ws.terminate()
    await until(async () => !(await online('r0')))
    const url = '/r/r0/api/sessions'
    const write = await hub.inject({ method: 'POST', url, headers: { cookie } })
    expect(write.statusCode).toBe(503)
    expect(write.json().error).toBe('runner_offline')
    const response = await hub.inject({ url, headers: { cookie } })
    expect(response.statusCode).toBe(200)
    expect(response.json().data[0].title).toBe('runner-0')
    expect(write.headers['cache-control']).toBe('no-store')
    await until(async () => await online('r0'))
    const recovered = client('/r/r0/ws')
    expect(JSON.parse((await recovered.next()).data.toString()).approvalId).toBe('same-approval')
    expect(turns[0]).toBe(1)
    expect((await hub.inject({ url: '/r/r0/api/sessions', headers: { cookie } })).statusCode).toBe(200)
  })

  it('recovers remote runner connections after the Hub restarts', async () => {
    const previousPort = (hub.server.address() as { port: number }).port
    await hub.close()
    hub = await createHub(
      config,
      tokens.map((token, index) => ({ id: `r${index}`, name: `机器 ${index}`, tokenHash: tokenHash(token) })),
      'r0',
    )
    hubUrl = await hub.listen({ host: '127.0.0.1', port: previousPort })
    await until(async () => (await online('r0')) && (await online('r1')))
    const response = await hub.inject({ url: '/r/r1/api/sessions', headers: { cookie } })
    expect(response.json().data[0].title).toBe('runner-1')
    expect(turns).toEqual([1, 0])
  })
})

describe('runner credential management', () => {
  let dir: string
  let storeFile: string
  let admin: Awaited<ReturnType<typeof createHub>>

  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'aiveos-hub-admin-'))
    storeFile = path.join(dir, 'runners.json')
    admin = await createHub(
      config,
      [{ id: 'local', name: '本机', tokenHash: tokenHash(crypto.randomBytes(32).toString('hex')) }],
      'local',
      '',
      undefined,
      new RunnerStore(storeFile),
    )
  })

  afterAll(async () => {
    await admin?.close()
    rmSync(dir, { recursive: true, force: true })
  })

  async function create(name: string) {
    const response = await admin.inject({ method: 'POST', url: '/api/runners', headers: { cookie }, payload: { name } })
    expect(response.statusCode).toBe(201)
    return response.json() as { id: string; name: string; token: string }
  }

  const persisted = () => JSON.parse(readFileSync(storeFile, 'utf8')) as { id: string; tokenHash: string }[]
  const list = async () =>
    (await admin.inject({ url: '/api/runners', headers: { cookie } })).json() as {
      default: string
      data: { id: string; managed?: boolean; online: boolean; workbenchEnabled: boolean }[]
    }

  it('requires a session and rejects cross-origin mutation', async () => {
    expect((await admin.inject({ method: 'POST', url: '/api/runners', payload: { name: '机器B' } })).statusCode).toBe(
      401,
    )
    const crossOrigin = await admin.inject({
      method: 'POST',
      url: '/api/runners',
      headers: { cookie, origin: 'https://attacker.example' },
      payload: { name: '机器B' },
    })
    expect(crossOrigin.statusCode).toBe(403)
  })

  it('creates a runner and returns the token exactly once', async () => {
    const response = await admin.inject({
      method: 'POST',
      url: '/api/runners',
      headers: { cookie },
      payload: { name: '  机器B ' },
    })
    expect(response.statusCode).toBe(201)
    expect(response.headers['cache-control']).toBe('no-store')
    const body = response.json()
    expect(body.name).toBe('机器B')
    expect(body.token).toMatch(/^[a-f0-9]{64}$/)
    expect(response.body).not.toContain('tokenHash')

    const runners = await list()
    expect(runners.data.find((runner) => runner.id === body.id)?.managed).toBe(true)
    expect(runners.data.find((runner) => runner.id === 'local')?.managed).toBeUndefined()
    expect(persisted()).toEqual([{ id: body.id, name: '机器B', tokenHash: tokenHash(body.token) }])
  })

  it('rejects an invalid name', async () => {
    expect(
      (await admin.inject({ method: 'POST', url: '/api/runners', headers: { cookie }, payload: { name: '   ' } }))
        .statusCode,
    ).toBe(400)
  })

  it('persists remote and local Runner names and workbench preferences across a Hub restart', async () => {
    const remote = await create('原执行机')
    const setWorkbench = (id: string, workbenchEnabled: unknown, headers = { cookie }) =>
      admin.inject({ method: 'PATCH', url: `/api/runners/${id}/workbench`, headers, payload: { workbenchEnabled } })
    expect((await list()).data.every((runner) => runner.workbenchEnabled)).toBe(true)
    expect((await setWorkbench(remote.id, false, { cookie: '' })).statusCode).toBe(401)
    expect((await setWorkbench(remote.id, 'false')).statusCode).toBe(400)
    expect((await setWorkbench('missing', false)).statusCode).toBe(404)
    expect((await setWorkbench(remote.id, false)).json()).toEqual({ workbenchEnabled: false })
    expect((await setWorkbench('local', false)).json()).toEqual({ workbenchEnabled: false })
    const patch = (id: string, name: string, headers = { cookie }) =>
      admin.inject({ method: 'PATCH', url: `/api/runners/${id}`, headers, payload: { name } })
    expect((await patch(remote.id, '无权限的名称', { cookie: '' })).statusCode).toBe(401)
    expect((await patch(remote.id, '  ')).statusCode).toBe(400)
    expect((await patch('missing', '不存在')).statusCode).toBe(404)
    const remoteUpdated = await patch(remote.id, '  新执行机  ')
    expect(remoteUpdated.statusCode).toBe(200)
    expect(remoteUpdated.json()).toEqual({ id: remote.id, name: '新执行机' })
    const localUpdated = await patch('local', '本地工作站')
    expect(localUpdated.statusCode).toBe(200)
    expect(localUpdated.json()).toEqual({ id: 'local', name: '本地工作站' })
    expect((await list()).data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: remote.id, name: '新执行机', managed: true }),
        expect.objectContaining({ id: 'local', name: '本地工作站' }),
      ]),
    )
    const reloaded = new RunnerStore(storeFile)
    expect(reloaded.list().find((runner) => runner.id === remote.id)).toEqual({
      id: remote.id,
      name: '新执行机',
      tokenHash: tokenHash(remote.token),
      workbenchEnabled: false,
    })
    const restarted = await createHub(
      config,
      [{ id: 'local', name: '本机', tokenHash: tokenHash(crypto.randomBytes(32).toString('hex')) }, ...reloaded.list()],
      'local',
      '',
      undefined,
      reloaded,
    )
    try {
      const response = await restarted.inject({ url: '/api/runners', headers: { cookie } })
      expect(response.json().data).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: remote.id, name: '新执行机', workbenchEnabled: false }),
          expect.objectContaining({ id: 'local', name: '本地工作站', workbenchEnabled: false }),
        ]),
      )
    } finally {
      await restarted.close()
    }
  })

  it('rotates the token so the old one no longer matches', async () => {
    const created = await create('机器C')
    const response = await admin.inject({
      method: 'POST',
      url: `/api/runners/${created.id}/token`,
      headers: { cookie },
    })
    expect(response.statusCode).toBe(200)
    expect(response.headers['cache-control']).toBe('no-store')
    const rotated = response.json()
    expect(rotated.token).not.toBe(created.token)

    const spec = persisted().find((runner) => runner.id === created.id)
    expect(spec).toBeDefined()
    expect(spec?.tokenHash).toBe(tokenHash(rotated.token))
    expect(spec?.tokenHash).not.toBe(tokenHash(created.token))
  })

  it('deletes the runner from the list and the file', async () => {
    const created = await create('机器D')
    expect(
      (await admin.inject({ method: 'DELETE', url: `/api/runners/${created.id}`, headers: { cookie } })).statusCode,
    ).toBe(200)
    expect((await list()).data.some((runner) => runner.id === created.id)).toBe(false)
    expect(persisted().some((runner) => runner.id === created.id)).toBe(false)
    // A retried delete is a plain 404, which the UI treats as already gone.
    expect(
      (await admin.inject({ method: 'DELETE', url: `/api/runners/${created.id}`, headers: { cookie } })).statusCode,
    ).toBe(404)
  })

  it('reports an unwritable store as a stable error code', async () => {
    const brokenDir = path.join(dir, 'blocked')
    const broken = await createHub(
      config,
      [{ id: 'local', name: '本机', tokenHash: tokenHash(crypto.randomBytes(32).toString('hex')) }],
      'local',
      '',
      undefined,
      new RunnerStore(path.join(brokenDir, 'runners.json')),
    )
    try {
      const first = await broken.inject({
        method: 'POST',
        url: '/api/runners',
        headers: { cookie },
        payload: { name: 'a' },
      })
      expect(first.statusCode).toBe(201)
      // Make the parent path a regular file so mkdir/rename cannot succeed.
      renameSync(brokenDir, `${brokenDir}-moved`)
      writeFileSync(brokenDir, 'blocked')
      const response = await broken.inject({
        method: 'POST',
        url: '/api/runners',
        headers: { cookie },
        payload: { name: 'b' },
      })
      expect(response.statusCode).toBe(500)
      expect(response.json()).toEqual({ error: 'runner_store_unwritable' })
    } finally {
      await broken.close()
    }
  })

  it('never lets the default local runner be rotated or deleted', async () => {
    expect(
      (await admin.inject({ method: 'POST', url: '/api/runners/local/token', headers: { cookie } })).statusCode,
    ).toBe(404)
    expect((await admin.inject({ method: 'DELETE', url: '/api/runners/local', headers: { cookie } })).statusCode).toBe(
      404,
    )
  })
})
