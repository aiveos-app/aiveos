import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import net from 'node:net'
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
import { assertFree, port } from './runtime.js'
import {
  allowedPath,
  PROTOCOL,
  TIMEOUT,
  requestTimeout,
  WORKBENCH_P2P_HEADER,
  WORKBENCH_PEER_PATH,
  type Frame,
} from './wire.js'

const serviceToken = crypto.randomBytes(32).toString('hex')
const tokens = [crypto.randomBytes(32).toString('hex'), crypto.randomBytes(32).toString('hex')]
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

async function until(check: () => Promise<boolean>, timeout = 5_000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('condition did not become true')
}

describe('distributed Hub security, signaling and wire policies', () => {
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

  it('allows the agent-runtime and app-update endpoints through the tunnel', () => {
    for (const p of [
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
      expect(allowedPath(p)).toBe(true)
    }
    for (const p of [
      '/api/agents/codex',
      '/api/providers/unknown/quota',
      '/api/providers/codex/quota/private',
      '/api/agents/x/delete',
      '/api/system/other',
      '/api/codex/global/auth.json',
      '/api/codex/global/../auth',
      'https://example.com/api/files',
      '//example.com',
      '/api/images/%2e%2e',
      '/api/../auth/login',
      '/api/files\\content',
      '/api/auth/login',
    ]) {
      expect(allowedPath(p)).toBe(false)
    }
  })

  it('rejects upload peer negotiation on the Hosted bridge', async () => {
    const send = vi.fn(() => true)
    const receive = bindExecutionBridge({ localUrl: 'http://127.0.0.1:1', serviceToken }, { send, onClose: () => {} })
    await receive({ type: 'http', id: 'peer', path: '/api/files/uploads/peer?offer=1', method: 'POST' })
    expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'failure', id: 'peer', error: 'path_not_allowed' })
  })

  it('allows port 3000 only for the Hub and refuses reserved or occupied executor ports', async () => {
    expect(port('3000', 5900, 'hub')).toBe(3000)
    expect(() => port('8788', 5900, 'hub')).toThrow('reserved')
    expect(() => port('3000', 5900)).toThrow('reserved')
    expect(() => port('8788', 6900)).toThrow('reserved')
    const server = net.createServer()
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const occupied = (server.address() as net.AddressInfo).port
      await expect(assertFree([occupied])).rejects.toThrow('occupied')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('gives signed release lookups and PM2 launches enough time across the tunnel', () => {
    expect(requestTimeout('/api/system/update')).toBe(180_000)
    expect(requestTimeout('/api/system/update?channel=stable')).toBe(180_000)
    expect(requestTimeout('/api/system/update/check?channel=latest')).toBe(180_000)
    expect(requestTimeout('/api/agents/codex/update')).toBe(TIMEOUT)
    expect(requestTimeout('/api/system/other')).toBe(TIMEOUT)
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
