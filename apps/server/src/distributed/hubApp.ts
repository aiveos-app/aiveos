import crypto from 'node:crypto'
import fs from 'node:fs'
import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import websocket from '@fastify/websocket'
import fastifyStatic from '@fastify/static'
import type { IssueBotGrantResponse, SessionStatus, WebPushNotificationPayload } from '@aiveos/protocol'
import { verifySession } from '../auth/jwt.js'
import { isNativeOrigin, registerNativeCors } from '../auth/requestAuth.js'
import { BotStore } from '../bots/botStore.js'
import { HubTunnelTransport } from '../bots/hubTransport.js'
import { BotLiveMirror } from '../bots/mirror.js'
import { registerBotRoutes } from '../bots/routes.js'
import type { Config } from '../config.js'
import { registerCompression, staticAssetHeaders } from '../http/compression.js'
import { registerMemoRoutes } from '../memos/routes.js'
import { MemoStore } from '../memos/store.js'
import { startMemoryPack } from '../memory/pack.js'
import { MemorySettings } from '../memory/settings.js'
import { signSkillAction, type SkillInstallAction } from '../memory/skillInstall.js'
import { registerAuthRoutes } from '../routes/auth.js'
import { registerDeviceRoutes } from '../routes/devices.js'
import { requireAuth } from '../routes/guards.js'
import { memoryClient, registerMemoryRoutes, registerRunnerMemory } from '../routes/memory.js'
import { registerPreviewGateway } from '../routes/previewGateway.js'
import { registerSystemRoutes } from '../routes/system.js'
import { registerWebPushRoutes } from '../routes/webPush.js'
import { WebPushService } from '../push/webPushService.js'
import { registerHubManagementRoutes } from './hubManagementRoutes.js'
import { registerHubRelayRoutes } from './hubRelayRoutes.js'
import { ReconnectWindow } from './reconnectWindow.js'
import {
  parsePublicOrigins,
  tokenHash,
  validateRunners,
  type HubClientSocket,
  type HubRunnerEntry,
  type HubWorkbenchPeer,
  type RunnerSpec,
} from './runnerAuth.js'
import type { RunnerStore } from './runnerStore.js'
import type { HubHttpsOptions } from './tls.js'
import { RunnerOfflineError } from './tunnel.js'
import { MAX_FRAME } from './wire.js'

export { parsePublicOrigins, tokenHash, validateRunners, type RunnerSpec }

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

  const entries = new Map<string, HubRunnerEntry>(
    specs.map((spec) => [
      spec.id,
      {
        spec,
        reconnect: new ReconnectWindow(),
        tunnel: undefined,
        uploads: undefined,
        lastSeen: null,
      },
    ]),
  )
  /** Runners created through the Hub — the only ones the UI may rotate or delete. */
  const remoteIds = new Set(runnerStore ? runnerStore.list().map((spec) => spec.id) : [])
  const localEntry = remoteIds.has(defaultRunner) ? undefined : entries.get(defaultRunner)
  const localSettings = localEntry && runnerStore?.localSettings(defaultRunner)
  if (localEntry && localSettings) localEntry.spec = { ...localEntry.spec, ...localSettings }

  const workbenchPeers = new Map<string, HubWorkbenchPeer>()
  const clientSockets = new Set<HubClientSocket>()
  function closeWorkbenchPeers(match: (peer: HubWorkbenchPeer) => boolean) {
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

  const webPush = new WebPushService(config.stateDir)
  const revokePreview = registerPreviewGateway(app, config, (runner) => tunnelFor(runner))
  registerAuthRoutes(app, config, (session, all, revokedSid) => {
    revokePreview(session, all)
    if (all) webPush.clearAll()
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
  registerWebPushRoutes(app, config, webPush)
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
  const memoStore = new MemoStore(config.stateDir)
  registerMemoRoutes(app, config, memoStore)
  const hubBotStore = new BotStore('hub', defaultRunner, config.stateDir)
  const hubBotTransport = new HubTunnelTransport({
    getTunnel: (runner) => entries.get(runner)?.tunnel,
    getRunnerName: (runner) => entries.get(runner)?.spec.name,
  })
  const hubBotMirror = new BotLiveMirror(hubBotStore, hubBotTransport)
  hubBotMirror.start()

  registerHubManagementRoutes(app, {
    config,
    auth,
    defaultRunner,
    entries,
    remoteIds,
    localEntry,
    runnerStore,
    workbenchPeers,
    closeWorkbenchPeers,
    hubBotTransport,
    onRunnerNotify: (runnerId, runnerName, rawPayload) => {
      try {
        const parsed = JSON.parse(rawPayload) as WebPushNotificationPayload
        if (!parsed || typeof parsed !== 'object' || typeof parsed.kind !== 'string' || typeof parsed.tag !== 'string')
          return
        const url = parsed.threadId
          ? `/r/${encodeURIComponent(runnerId)}/chat/${encodeURIComponent(parsed.threadId)}`
          : '/'
        const title =
          parsed.kind === 'dismiss'
            ? ''
            : runnerName && !parsed.title.includes(runnerName)
              ? `[${runnerName}] ${parsed.title}`
              : parsed.title
        const bareTag = parsed.tag.replace(/^aiveos:/, '')
        void webPush.notify({
          ...parsed,
          runnerId,
          runnerName,
          title,
          tag: `aiveos:${runnerId}:${bareTag}`,
          url,
        })
      } catch {
        /* ignore malformed runner notification */
      }
    },
  })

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
    verifyRunnerRelay: (runnerId, runnerToken) => {
      const entry = entries.get(runnerId)
      if (!entry || !runnerToken) return false
      const actual = Buffer.from(tokenHash(runnerToken), 'hex')
      const expected = Buffer.from(entry.spec.tokenHash, 'hex')
      return actual.length === expected.length && crypto.timingSafeEqual(actual, expected)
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

  await registerHubRelayRoutes(app, {
    config,
    auth,
    entries,
    workbenchPeers,
    clientSockets,
    tunnelFor,
    readyTunnel,
    readFromRunner,
  })

  app.addHook('onClose', async () => {
    hubBotMirror.close()
    hubBotStore.close()
    memoStore.close()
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
