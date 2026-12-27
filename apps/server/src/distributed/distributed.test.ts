import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import Fastify from 'fastify'
import websocket from '@fastify/websocket'
import { WebSocket } from 'ws'
import crypto from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Config } from '../config.js'
import { hashPin } from '../config.js'
import { signSession, COOKIE_NAME } from '../auth/jwt.js'
import { createHub, tokenHash } from './hubApp.js'
import { connectRunner } from './bridge.js'
import { MAX_BODY, PROTOCOL } from './wire.js'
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
  it('allows upload peer negotiation through the self-hosted Hub', async () => {
    const result = await hub.inject({
      method: 'POST',
      url: '/r/r1/api/files/uploads/peer',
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
    const unknown = await hub.inject({ url: '/r/missing/api/sessions', headers: { cookie } })
    expect(unknown.statusCode).toBe(404)
    expect(unknown.json()).toEqual({ error: 'unknown_runner' })
    expect(unknown.headers['cache-control']).toBe('no-store')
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
