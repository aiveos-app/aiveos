import { isolatePreview, registerPreviewGateway } from '../routes/previewGateway.js'
import crypto from 'node:crypto'
import fs from 'node:fs'
import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import websocket from '@fastify/websocket'
import fastifyStatic from '@fastify/static'
import type { Config } from '../config.js'
import { build } from '../buildInfo.js'
import type {
  CreateRunnerRequest,
  IssueBotGrantResponse,
  RenameRunnerRequest,
  SessionStatus,
  SetRunnerWorkbenchRequest,
} from '@aiveos/protocol'
import { FILE_UPLOAD_CHUNK_BYTES, FILE_UPLOAD_ID } from '@aiveos/protocol/file-upload'
import { verifySession } from '../auth/jwt.js'
import { extractSessionToken, isNativeOrigin, registerNativeCors, stripTicketQuery } from '../auth/requestAuth.js'
import { registerAuthRoutes } from '../routes/auth.js'
import { registerDeviceRoutes } from '../routes/devices.js'
import { registerSystemRoutes } from '../routes/system.js'
import { requireAuth } from '../routes/guards.js'
import { memoryClient, registerMemoryRoutes, registerRunnerMemory } from '../routes/memory.js'
import { BotStore } from '../bots/botStore.js'
import { HubTunnelTransport } from '../bots/hubTransport.js'
import { BotLiveMirror } from '../bots/mirror.js'
import { registerBotRoutes } from '../bots/routes.js'
import { signSkillAction, type SkillInstallAction } from '../memory/skillInstall.js'
import { startMemoryPack } from '../memory/pack.js'
import { MemorySettings } from '../memory/settings.js'
import { ReconnectWindow } from './reconnectWindow.js'
import { RunnerTunnel, RunnerOfflineError } from './tunnel.js'
import {
  allowedPath,
  MAX_BODY,
  MAX_FRAME,
  PROTOCOL,
  RESPONSE_HEADERS,
  validWorkbenchOffer,
  WORKBENCH_P2P_HEADER,
  WORKBENCH_PEER_BODY_LIMIT,
  WORKBENCH_PEER_PATH,
} from './wire.js'
import { registerCompression, staticAssetHeaders } from '../http/compression.js'
import { relayFileTransfer } from './fileTransfer.js'
import type { HubHttpsOptions } from './tls.js'
import type { RunnerStore } from './runnerStore.js'
import { RunnerUploadTunnel } from './uploadTunnel.js'

export interface RunnerSpec {
  id: string
  name: string
  tokenHash: string
  workbenchEnabled?: boolean
}
export const tokenHash = (token: string) => crypto.createHash('sha256').update(token).digest('hex')

export function validateRunners(value: unknown): RunnerSpec[] {
  if (!Array.isArray(value) || !value.length || value.length > 200)
    throw new Error('runner config must contain 1..200 runners')
  const ids = new Set<string>()
  for (const runner of value) {
    if (
      !runner ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(runner.id) ||
      typeof runner.name !== 'string' ||
      !runner.name.length ||
      runner.name.length > 100 ||
      !/^[a-f0-9]{64}$/.test(runner.tokenHash) ||
      (runner.workbenchEnabled !== undefined && typeof runner.workbenchEnabled !== 'boolean') ||
      ids.has(runner.id)
    )
      throw new Error('invalid or duplicate runner config')
    ids.add(runner.id)
  }
  return value as RunnerSpec[]
}

/** Comma-separated allowlist. Each entry must already be a normalized origin (lowercase, no trailing slash). */
export function parsePublicOrigins(value?: string): string[] {
  const origins = (value ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
  for (const origin of origins)
    if (new URL(origin).origin !== origin)
      throw new Error('PUBLIC_ORIGIN entries must be lowercase origins without trailing slashes')
  return origins
}

export async function createHub(
  config: Config,
  specs: RunnerSpec[],
  defaultRunner: string,
  publicOrigin?: string,
  https?: HubHttpsOptions,
  runnerStore?: RunnerStore,
) {
  const publicOrigins = parsePublicOrigins(publicOrigin)
  validateRunners(specs)
  if (!specs.some((r) => r.id === defaultRunner)) throw new Error('default runner must exist')
  const app = Fastify({
    logger: config.logLevel === 'silent' ? false : true,
    trustProxy: config.trustProxy,
    bodyLimit: 256 * 1024,
    ...(https ? { https } : {}),
  })
  await app.register(cookie)
  await app.register(websocket, { options: { maxPayload: MAX_FRAME } })
  registerCompression(app)
  // Must be installed before `@fastify/static` is registered: a plugin
  // registered first leaves the root context on Fastify's default serializer,
  // and every error then loses its `{ error }` body (the client saw the raw
  // `runner_store_unwritable` instead of a mapped message). Errors thrown by
  // the management routes carry `statusCode`; unknown ones stay 502.
  app.setErrorHandler((error, _req, reply) => {
    const err = error as Error & { statusCode?: number }
    const status = typeof err.statusCode === 'number' ? err.statusCode : 502
    reply.header('cache-control', 'no-store').code(status).send({ error: err.message })
  })
  const entries = new Map(
    specs.map((spec) => [
      spec.id,
      {
        spec,
        reconnect: new ReconnectWindow(),
        tunnel: undefined as RunnerTunnel | undefined,
        uploads: undefined as RunnerUploadTunnel | undefined,
        lastSeen: null as number | null,
      },
    ]),
  )
  /** Runners created through the Hub — the only ones the UI may rotate or delete. */
  const remoteIds = new Set(runnerStore ? runnerStore.list().map((spec) => spec.id) : [])
  const localEntry = remoteIds.has(defaultRunner) ? undefined : entries.get(defaultRunner)
  const localSettings = localEntry && runnerStore?.localSettings(defaultRunner)
  if (localEntry && localSettings) localEntry.spec = { ...localEntry.spec, ...localSettings }
  type Peer = { runner: string; tunnel: RunnerTunnel; session: string | undefined; lease: boolean; expires: number }
  const workbenchPeers = new Map<string, Peer>()
  const clientSockets = new Set<{ socket: import('ws').WebSocket; session: string | undefined }>()
  function closeWorkbenchPeers(match: (peer: Peer) => boolean) {
    for (const [id, peer] of workbenchPeers) {
      if (!match(peer)) continue
      workbenchPeers.delete(id)
      peer.tunnel.closeWorkbenchPeer(id)
    }
  }
  function closeClientSockets(match: (client: { session: string | undefined }) => boolean) {
    for (const client of clientSockets) {
      if (!match(client)) continue
      clientSockets.delete(client)
      try {
        client.socket.close(4401, 'unauthorized')
      } catch {
        // Socket already closing.
      }
    }
  }
  const peerSessions = setInterval(() => {
    closeWorkbenchPeers((peer) => peer.lease && peer.expires <= Date.now())
    if (!config.authDisabled) {
      closeWorkbenchPeers((peer) => !verifySession(config, peer.session))
      closeClientSockets((client) => !verifySession(config, client.session))
    }
  }, 5000).unref()
  app.addHook('onClose', async () => clearInterval(peerSessions))
  const sameOrigin = (origin: string | undefined, protocol: string, host: string | undefined) =>
    !origin ||
    isNativeOrigin(origin) ||
    (publicOrigins.length ? publicOrigins.includes(origin.toLowerCase()) : origin === `${protocol}://${host}`)
  app.addHook('onRequest', async (req, reply) => {
    if (req.headers.origin === 'null' && /^\/(?:api|ws)\/preview-app\/[a-f0-9]{48}\//.test(req.url)) return
    if (!sameOrigin(req.headers.origin, req.protocol, req.headers.host))
      return reply.code(403).send({ error: 'origin_not_allowed' })
  })
  registerNativeCors(app)
  const revokePreview = registerPreviewGateway(app, config, (runner) => tunnelFor(runner))
  registerAuthRoutes(app, config, (session, all, revokedSid) => {
    revokePreview(session, all)
    const revokedMatch = (s: string | undefined) => {
      if (all) return true
      if (session && s === session) return true
      if (revokedSid && s) return !verifySession(config, s)
      return false
    }
    closeWorkbenchPeers((peer) => revokedMatch(peer.session))
    closeClientSockets((client) => revokedMatch(client.session))
  })
  registerDeviceRoutes(app, config)
  registerSystemRoutes(app, config)
  const startupMemory = memoryClient(app)
  const memorySettings = new MemorySettings(config.stateDir, startupMemory, !process.env.AIVEOS_MEMORY_BIN?.trim())
  if (startupMemory) startMemoryPack(app, config)
  const canUseMemoryWorkbench = (runner: string) => entries.get(runner)?.spec.workbenchEnabled !== false
  registerRunnerMemory(
    app,
    memorySettings.client,
    (runner) => entries.get(runner)?.spec.tokenHash,
    process.env.AIVEOS_MEMORY_INJECT_LESSONS === '1' ? canUseMemoryWorkbench : undefined,
    { settings: memorySettings, canUseWorkbench: canUseMemoryWorkbench },
  )
  const auth = { preHandler: requireAuth(config) }
  app.get('/api/hub', (_req, reply) => {
    reply.header('cache-control', 'no-store')
    return {
      mode: 'hub',
      protocol: PROTOCOL,
      build,
      defaultRunnerOnline: entries.get(defaultRunner)?.tunnel?.socket.readyState === 1,
    }
  })
  app.get('/api/runners', auth, (req, reply) => {
    const retained = new Map<string, string[]>()
    const session = extractSessionToken(req)
    for (const [id, peer] of workbenchPeers) {
      if (!peer.lease || peer.session !== session || peer.expires <= Date.now()) continue
      const ids = retained.get(peer.runner) ?? []
      ids.push(id)
      retained.set(peer.runner, ids)
    }
    reply.header('cache-control', 'no-store')
    return {
      default: defaultRunner,
      data: [...entries.values()].map((entry) => {
        const { spec, tunnel, lastSeen } = entry
        const managed = remoteIds.has(spec.id)
        return {
          id: spec.id,
          name: spec.name,
          online: tunnel?.socket.readyState === 1,
          ...(tunnel?.socket.readyState !== 1 && retained.has(spec.id)
            ? { offlinePeerIds: retained.get(spec.id) }
            : {}),
          lastSeen,
          ...(tunnel?.socket.readyState === 1 && tunnel.workbenchP2p ? { workbenchP2p: true } : {}),
          ...(managed ? { managed: true } : {}),
          ...(runnerStore && (managed || entry === localEntry)
            ? { workbenchEnabled: spec.workbenchEnabled !== false }
            : {}),
        }
      }),
    }
  })

  if (runnerStore) {
    const store = runnerStore
    // The store attaches the underlying fs error as `cause`; log it before the
    // client only sees the stable code. Without this a read-only mount is
    // invisible in `docker logs`.
    const write = <T>(action: () => T): T => {
      try {
        return action()
      } catch (error) {
        const cause = (error as { cause?: unknown }).cause
        if (cause) app.log.warn({ err: cause }, 'runner credential store failed')
        throw error
      }
    }

    app.post<{ Body: Partial<CreateRunnerRequest> }>('/api/runners', auth, async (req, reply) => {
      if (entries.size >= 200) throw Object.assign(new Error('runner_limit'), { statusCode: 409 })
      const created = write(() =>
        store.create(typeof req.body?.name === 'string' ? req.body.name : '', (id) => entries.has(id)),
      )
      entries.set(created.spec.id, {
        spec: created.spec,
        reconnect: new ReconnectWindow(),
        tunnel: undefined,
        uploads: undefined,
        lastSeen: null,
      })
      remoteIds.add(created.spec.id)
      app.log.info({ runner: created.spec.id }, 'runner credential created')
      reply.header('cache-control', 'no-store')
      return reply.code(201).send({ id: created.spec.id, name: created.spec.name, token: created.token })
    })

    app.post<{ Params: { id: string } }>('/api/runners/:id/token', auth, async (req, reply) => {
      const id = req.params.id
      const entry = entries.get(id)
      if (!entry || !remoteIds.has(id)) throw Object.assign(new Error('runner_not_found'), { statusCode: 404 })
      // Persist the new hash before touching anything: a read-only file must
      // leave the old token working rather than silently invalidating it.
      const rotated = write(() => store.refresh(id))
      entry.reconnect.finish()
      entry.spec = rotated.spec
      // The old token is dead from here. Drop a live runner so a revoked
      // credential cannot keep executing work until it happens to reconnect.
      closeWorkbenchPeers((peer) => peer.runner === id)
      entry.tunnel?.socket.close(1008, 'credential rotated')
      entry.uploads?.socket.terminate()
      app.log.info({ runner: id }, 'runner credential rotated')
      reply.header('cache-control', 'no-store')
      return { id, name: rotated.spec.name, token: rotated.token }
    })

    app.patch<{ Params: { id: string }; Body: Partial<RenameRunnerRequest> }>('/api/runners/:id', auth, async (req) => {
      const { id } = req.params
      const entry = entries.get(id)
      if (!entry || (!remoteIds.has(id) && entry !== localEntry)) {
        throw Object.assign(new Error('runner_not_found'), { statusCode: 404 })
      }
      entry.spec = write(() =>
        entry === localEntry
          ? { ...entry.spec, name: store.renameLocal(id, req.body?.name) }
          : store.rename(id, req.body?.name),
      )
      return { id, name: entry.spec.name }
    })

    app.patch<{ Params: { id: string }; Body: Partial<SetRunnerWorkbenchRequest> }>(
      '/api/runners/:id/workbench',
      auth,
      async (req) => {
        const { id } = req.params
        const entry = entries.get(id)
        if (!entry || (!remoteIds.has(id) && entry !== localEntry)) {
          throw Object.assign(new Error('runner_not_found'), { statusCode: 404 })
        }
        const workbenchEnabled = req.body?.workbenchEnabled
        if (typeof workbenchEnabled !== 'boolean') {
          throw Object.assign(new Error('invalid_workbench_enabled'), { statusCode: 400 })
        }
        entry.spec = write(() =>
          entry === localEntry
            ? store.setLocalWorkbenchEnabled(entry.spec, workbenchEnabled)
            : store.setWorkbenchEnabled(id, workbenchEnabled),
        )
        if (!workbenchEnabled) closeWorkbenchPeers((peer) => peer.runner === id)
        return { workbenchEnabled }
      },
    )

    app.delete<{ Params: { id: string } }>('/api/runners/:id', auth, async (req) => {
      const id = req.params.id
      if (!entries.has(id) || !remoteIds.has(id))
        throw Object.assign(new Error('runner_not_found'), { statusCode: 404 })
      // With AIVEOS_DEFAULT_RUNNER=off the default is a stored runner;
      // removing it would leave `specs` empty and the Hub without an executor.
      if (id === defaultRunner) throw Object.assign(new Error('runner_default'), { statusCode: 409 })
      write(() => store.remove(id))
      const entry = entries.get(id)
      closeWorkbenchPeers((peer) => peer.runner === id)
      entry?.reconnect.finish()
      entry?.tunnel?.socket.close(1008, 'runner deleted')
      entry?.uploads?.socket.terminate()
      entries.delete(id)
      remoteIds.delete(id)
      app.log.info({ runner: id }, 'runner credential deleted')
      return { ok: true }
    })
  }

  const hubBotStore = new BotStore('hub', defaultRunner, config.stateDir)
  const hubBotTransport = new HubTunnelTransport({
    getTunnel: (runner) => entries.get(runner)?.tunnel,
    getRunnerName: (runner) => entries.get(runner)?.spec.name,
  })
  const hubBotMirror = new BotLiveMirror(hubBotStore, hubBotTransport)
  hubBotMirror.start()

  for (const uploading of [false, true])
    app.get(
      uploading ? '/runner/uploads' : '/runner/connect',
      {
        websocket: true,
        preValidation: async (req, reply) => {
          const id = req.headers['x-runner-id']
          const entry = typeof id === 'string' ? entries.get(id) : undefined
          const token = req.headers.authorization?.replace(/^Bearer /, '')
          if (
            !entry ||
            !token ||
            token.length < 32 ||
            !crypto.timingSafeEqual(Buffer.from(tokenHash(token), 'hex'), Buffer.from(entry.spec.tokenHash, 'hex'))
          )
            return reply.code(401).send({ error: 'invalid_runner_credentials' })
          if (req.headers['sec-websocket-protocol'] !== PROTOCOL)
            return reply.code(426).send({ error: 'runner_protocol_mismatch' })
          // A new process must not silently replace an active executor with the same identity.
          if ((uploading ? entry.uploads : entry.tunnel)?.socket.readyState === 1)
            return reply.code(409).send({ error: 'runner_already_connected' })
        },
      },
      (socket, req) => {
        const entry = entries.get(req.headers['x-runner-id'] as string)!
        if ((uploading ? entry.uploads : entry.tunnel)?.socket.readyState === 1) {
          socket.close(1008, 'duplicate runner')
          return
        }
        if (uploading) entry.uploads = new RunnerUploadTunnel(socket)
        else {
          const tunnel = new RunnerTunnel(socket, req.headers[WORKBENCH_P2P_HEADER] === '1', (id) => {
            if (workbenchPeers.get(id)?.tunnel === tunnel) workbenchPeers.delete(id)
          })
          entry.tunnel = tunnel
          entry.reconnect.finish(tunnel)
          hubBotTransport.onRunnerConnected(entry.spec.id)
          tunnel.supportsLease = req.headers['x-aiveos-peer-lease'] === '1'
          if (tunnel.supportsLease)
            socket.on('ping', (raw) => {
              const match = /^lease:([a-f0-9-]{36}):([a-f0-9-]{36})$/.exec(raw.toString())
              if (!match || entry.tunnel !== tunnel) return
              const [, id, nonce] = match
              const peer = workbenchPeers.get(id)
              const allowed =
                peer?.lease &&
                peer.runner === entry.spec.id &&
                peer.expires > Date.now() &&
                entry.spec.workbenchEnabled !== false &&
                (config.authDisabled || verifySession(config, peer.session))
              if (allowed && peer) {
                peer.tunnel = tunnel
                peer.expires = Date.now() + 300_000
              }
              socket.pong((allowed ? 'grant:' : 'deny:') + id + ':' + nonce)
            })
          socket.on('close', () => {
            for (const [id, peer] of workbenchPeers)
              if (peer.tunnel === tunnel && !peer.lease) workbenchPeers.delete(id)
          })
          entry.lastSeen = Date.now()
        }
        let missed = 0
        socket.on('pong', () => {
          missed = 0
          if (!uploading) entry.lastSeen = Date.now()
        })
        const heartbeat = setInterval(() => {
          if (missed >= 2) socket.terminate()
          else {
            missed++
            socket.ping()
          }
        }, 10_000)
        heartbeat.unref()
        socket.on('close', (code) => {
          clearInterval(heartbeat)
          if (uploading && entry.uploads?.socket === socket) entry.uploads = undefined
          else if (!uploading && entry.tunnel?.socket === socket) {
            entry.tunnel = undefined
            hubBotTransport.onRunnerDisconnected(entry.spec.id)
            if (code === 1008) entry.reconnect.finish()
            else entry.reconnect.start()
            app.log.info({ runner: entry.spec.id, code, missed }, 'runner control disconnected')
          }
        })
      },
    )

  const tunnelFor = (runner: string) => {
    const entry = entries.get(runner)
    if (!entry) throw Object.assign(new Error('unknown_runner'), { statusCode: 404 })
    if (!entry.tunnel || entry.tunnel.socket.readyState !== 1) throw new RunnerOfflineError()
    return entry.tunnel
  }
  const readyTunnel = async (runner: string, signal?: AbortSignal) => {
    const entry = entries.get(runner)
    // ws enters CLOSING before dispatching the close event.
    if (entry && entry.tunnel?.socket.readyState !== 1) {
      if (entry.tunnel) entry.reconnect.start()
      return entry.reconnect.wait(signal)
    }
    return tunnelFor(runner)
  }
  async function readFromRunner(runner: string, path: string, signal: AbortSignal) {
    const tunnel = await readyTunnel(runner, signal)
    try {
      return await tunnel.request('GET', path, undefined, undefined, signal)
    } catch (error) {
      if (!(error instanceof RunnerOfflineError)) throw error
      signal.throwIfAborted()
      const replacement = await readyTunnel(runner, signal)
      if (replacement === tunnel) throw error
      return replacement.request('GET', path, undefined, undefined, signal)
    }
  }
  registerBotRoutes(app, config, {
    hostMode: 'hub',
    hostRunnerId: defaultRunner,
    botStore: hubBotStore,
    mirror: hubBotMirror,
    transport: hubBotTransport,
    issueGrantOnTarget: async (targetRunnerId, request) => {
      const payload = Buffer.from(JSON.stringify(request), 'utf8').toString('base64')
      const response = await tunnelFor(targetRunnerId).request('POST', '/api/bot-grants', payload)
      const parsed = JSON.parse(Buffer.from(response.body, 'base64').toString('utf8')) as
        | IssueBotGrantResponse
        | { error?: string }
      if (response.status >= 400 || !('token' in parsed)) {
        throw Object.assign(new Error((parsed as { error?: string }).error || 'issue_grant_failed'), {
          statusCode: response.status >= 400 ? response.status : 502,
        })
      }
      return parsed
    },
    revokeGrantOnTarget: async (targetRunnerId, grantId) => {
      await tunnelFor(targetRunnerId).request('DELETE', `/api/bot-grants/${encodeURIComponent(grantId)}`)
    },
    mcpUrlForRunner: (targetRunnerId, mcpPath) => {
      const protocol = https ? 'https' : 'http'
      if (targetRunnerId === defaultRunner) return `${protocol}://127.0.0.1:${config.port}${mcpPath}`
      const origin = publicOrigins[0]
      return origin ? `${origin}${mcpPath}` : `${protocol}://127.0.0.1:${config.port}${mcpPath}`
    },
    createBotSessionOnRunner: async (targetRunnerId, payload) => {
      const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64')
      const response = await tunnelFor(targetRunnerId).request('POST', '/api/bot-sessions', encoded)
      const parsed = JSON.parse(Buffer.from(response.body, 'base64').toString('utf8'))
      if (response.status >= 400) {
        throw Object.assign(new Error(parsed?.error || 'create_bot_session_failed'), {
          statusCode: response.status,
        })
      }
      return parsed
    },
    deleteBotSessionOnRunner: async (targetRunnerId, sessionId) => {
      await tunnelFor(targetRunnerId).request('DELETE', `/api/bot-sessions/${encodeURIComponent(sessionId)}`)
    },
    getBotSessionStatusesOnRunner: async (targetRunnerId, sessionIds) => {
      if (!sessionIds.length) return {}
      try {
        const encoded = Buffer.from(JSON.stringify({ sessionIds }), 'utf8').toString('base64')
        const response = await tunnelFor(targetRunnerId).request('POST', '/api/bot-sessions/statuses', encoded)
        if (response.status >= 400) return {}
        const parsed = JSON.parse(Buffer.from(response.body, 'base64').toString('utf8')) as {
          statuses?: Record<string, SessionStatus>
        }
        return parsed.statuses && typeof parsed.statuses === 'object' ? parsed.statuses : {}
      } catch {
        return {}
      }
    },
  })
  registerMemoryRoutes(app, config, {
    client: memorySettings.client,
    settings: memorySettings,
    defaultRunner,
    runnerExists: (runner) => entries.has(runner),
    source: async (runner, operation, input) => {
      const body =
        operation === 'skill'
          ? signSkillAction(input as SkillInstallAction, entries.get(runner)!.spec.tokenHash)
          : input
      const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body)).toString('base64')
      const result = await tunnelFor(runner).request('POST', '/api/memory-source/' + operation, payload)
      return { status: result.status, body: JSON.parse(Buffer.from(result.body, 'base64').toString('utf8')) }
    },
  })
  app.post<{ Params: { runner: string }; Body: { sdp?: unknown; lease?: number } }>(
    `/r/:runner${WORKBENCH_PEER_PATH}`,
    { ...auth, bodyLimit: WORKBENCH_PEER_BODY_LIMIT },
    async (req, reply) => {
      reply.header('cache-control', 'no-store')
      const { runner } = req.params
      const tunnel = await readyTunnel(runner)
      if (reply.raw.destroyed) return
      if (!tunnel.workbenchP2p) return reply.code(404).send({ error: 'workbench_webrtc_unavailable' })
      if (entries.get(runner)?.spec.workbenchEnabled === false)
        return reply.code(403).send({ error: 'runner_workbench_disabled' })
      const sdp = req.body?.sdp
      if (!validWorkbenchOffer(sdp)) return reply.code(400).send({ error: 'workbench_bad_offer' })
      const id = crypto.randomUUID()
      const lease = tunnel.supportsLease && req.body?.lease === 1
      const peer = { runner, tunnel, session: extractSessionToken(req), lease, expires: Date.now() + 300_000 }
      workbenchPeers.set(id, peer)
      const cancel = () => {
        if (workbenchPeers.delete(id)) tunnel.closeWorkbenchPeer(id)
      }
      const onResponseClose = () => {
        if (!reply.raw.writableFinished) cancel()
      }
      reply.raw.once('close', onResponseClose)
      try {
        const response = await tunnel.openWorkbenchPeer(id, sdp, lease)
        const body = Buffer.from(response.body, 'base64')
        if (response.status >= 400) {
          cancel()
          return reply.code(response.status).type('application/json').send(body)
        }
        if (workbenchPeers.get(id) !== peer) return reply.code(410).send({ error: 'workbench_peer_closed' })
        const answer: { sdp?: unknown } | null = JSON.parse(body.toString())
        if (typeof answer?.sdp !== 'string') throw new Error('invalid workbench answer')
        return reply.code(201).send({ id, sdp: answer.sdp, lease: lease ? 1 : undefined })
      } catch (error) {
        cancel()
        throw error
      }
    },
  )
  app.delete<{ Params: { runner: string; id: string } }>(
    `/r/:runner${WORKBENCH_PEER_PATH}/:id`,
    auth,
    async (req, reply) => {
      const { runner, id } = req.params
      const peer = workbenchPeers.get(id)
      if (peer && peer.runner === runner && extractSessionToken(req) === peer.session) {
        workbenchPeers.delete(id)
        peer.tunnel.closeWorkbenchPeer(id)
      }
      return reply.header('cache-control', 'no-store').code(204).send()
    },
  )
  await app.register(async (relay) => {
    relay.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) =>
      done(null, body),
    )
    const reserved = new WeakMap<object, RunnerUploadTunnel>()
    relay.put<{
      Params: { runner: string; id: string }
      Querystring: { offset?: string }
      Body: Buffer
    }>(
      '/r/:runner/api/files/uploads/:id/chunk',
      {
        bodyLimit: FILE_UPLOAD_CHUNK_BYTES,
        onRequest: [
          requireAuth(config),
          async (req, reply) => {
            if (!FILE_UPLOAD_ID.test(req.params.id)) return reply.code(400).send({ error: 'upload_invalid_id' })
            const entry = entries.get(req.params.runner)
            if (!entry) return reply.code(404).send({ error: 'unknown_runner' })
            if (!entry.uploads || entry.uploads.socket.readyState !== 1)
              return reply.code(503).send({ error: 'upload_tunnel_disconnected' })
            const release = entry.uploads.reserve()
            reserved.set(req, entry.uploads)
            reply.raw.once('finish', release)
            reply.raw.once('close', release)
          },
        ],
      },
      async (req, reply) => {
        const offset = Number(req.query.offset ?? NaN)
        if (!Number.isSafeInteger(offset) || offset < 0 || !Buffer.isBuffer(req.body) || !req.body.length) {
          return reply.code(400).send({ error: 'upload_invalid_chunk' })
        }
        const tunnel = reserved.get(req)
        if (!tunnel) return reply.code(503).send({ error: 'upload_tunnel_disconnected' })
        const result = await tunnel.send(req.params.id, offset, req.body)
        return reply.header('cache-control', 'no-store').code(result.status).send(result.body)
      },
    )
  })
  for (const kind of ['download', 'video'] as const) {
    app.route<{ Params: { runner: string }; Querystring: { path?: string } }>({
      method: ['GET', 'HEAD'],
      url: `/r/:runner/api/files/${kind}`,
      ...auth,
      handler: async (req, reply) => {
        if (typeof req.query.path !== 'string' || !req.query.path)
          return reply.code(400).send({ error: 'path is required' })
        const query = new URLSearchParams({ path: req.query.path })
        return relayFileTransfer(
          await readyTunnel(req.params.runner),
          `/api/files/${kind}?${query}`,
          req.headers.range,
          req.method === 'HEAD',
          reply,
        )
      },
    })
  }
  await app.register(async (proxy) => {
    // Forward JSON request bodies as raw bytes without parse -> JSON.stringify round-trip.
    proxy.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body))
    proxy.route<{ Params: { runner: string; '*': string } }>({
      method: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
      url: '/r/:runner/api/*',
      bodyLimit: MAX_BODY,
      ...auth,
      handler: async (req, reply) => {
        let path = stripTicketQuery(
          `/api/${req.params['*']}${req.raw.url?.includes('?') ? req.raw.url.slice(req.raw.url.indexOf('?')) : ''}`,
        )
        if (path.startsWith('/api/memory-source/') || path.startsWith('/api/bot-peer/') || !allowedPath(path))
          return reply.code(404).send({ error: 'path_not_allowed' })
        // Pass the Hub-scoped mount prefix to preview routes so HTML base/src/href and redirects stay scoped to this runner.
        const previewMatch = path.match(/^\/api\/preview\/(\d{4,5})(?:\/|\?|$)/)
        if (previewMatch) {
          isolatePreview(reply)
          const prefix = `/r/${req.params.runner}/api/preview/${previewMatch[1]}`
          const sep = path.includes('?') ? '&' : '?'
          path = `${path}${sep}__aiveos_prefix=${encodeURIComponent(prefix)}`
        }
        const body =
          req.body === undefined || (Buffer.isBuffer(req.body) && req.body.length === 0)
            ? undefined
            : Buffer.isBuffer(req.body)
              ? req.body.toString('base64')
              : typeof req.body === 'string'
                ? Buffer.from(req.body).toString('base64')
                : Buffer.from(JSON.stringify(req.body)).toString('base64')
        const controller = req.method === 'GET' ? new AbortController() : undefined
        if (controller)
          reply.raw.once('close', () => {
            if (!reply.raw.writableFinished) controller.abort()
          })
        const runner = req.params.runner
        const response = controller
          ? await readFromRunner(runner, path, controller.signal)
          : await tunnelFor(runner).request(req.method, path, body)
        for (const name of RESPONSE_HEADERS) if (response.headers[name]) reply.header(name, response.headers[name])
        // Failures must never become permanent cached image misses.
        if (response.status >= 400) reply.header('cache-control', 'no-store')
        return reply.code(response.status).send(Buffer.from(response.body, 'base64'))
      },
    })
  })
  for (const endpoint of ['/r/:runner/ws', '/r/:runner/ws/terminal']) {
    app.get<{ Params: { runner: string } }>(endpoint, { websocket: true, ...auth }, (socket, req) => {
      const tracked = { socket, session: extractSessionToken(req) }
      clientSockets.add(tracked)
      socket.on('close', () => clientSockets.delete(tracked))
      socket.on('error', () => clientSockets.delete(tracked))
      try {
        const path = req.raw.url!.replace(/^\/r\/[^/]+/, '')
        if (!allowedPath(path, true)) {
          socket.close(1008, 'path not allowed')
          return
        }
        tunnelFor(req.params.runner).open(socket, path)
      } catch {
        socket.close(1013, 'runner unavailable')
      }
    })
  }
  app.addHook('onClose', async () => {
    hubBotMirror.close()
    hubBotStore.close()
    for (const entry of entries.values()) {
      entry.reconnect.finish()
      entry.tunnel?.socket.terminate()
      entry.uploads?.socket.terminate()
    }
  })
  if (fs.existsSync(config.webDist)) {
    await app.register(fastifyStatic, { root: config.webDist, index: false, setHeaders: staticAssetHeaders })
    app.get('/', (_req, reply) => reply.sendFile('index.html'))
    app.setNotFoundHandler((req, reply) => {
      if (
        req.url.startsWith('/api') ||
        req.url.startsWith('/runner') ||
        /^\/r\/[^/]+\/(?:api|ws)(?:\/|\?|$)/.test(req.url)
      )
        return reply.code(404).send({ error: 'not_found' })
      return reply.sendFile('index.html')
    })
  }
  return app
}
