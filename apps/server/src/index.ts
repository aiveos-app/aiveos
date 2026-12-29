import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import websocket from '@fastify/websocket'
import { findCli } from './antigravity/connection.js'
import { verifySession } from './auth/jwt.js'
import { registerNativeCors } from './auth/requestAuth.js'
import { SocketSessionTracker } from './auth/socketTracker.js'
import { printStartupBanner, registerStaticWebAssets } from './bootstrap/banner.js'
import { bootstrapProviders, startProviders } from './bootstrap/providers.js'
import { bootstrapMemory, bootstrapRuntimeRoutes } from './bootstrap/routes.js'
import type { BotStore } from './bots/botStore.js'
import { BotGrantStore } from './bots/grantStore.js'
import { ensureBotWorkspace } from './bots/workspace.js'
import { loadConfig } from './config.js'
import type { ConversationService } from './conversations/service.js'
import { registerCompression } from './http/compression.js'
import { registerCommunityMemos } from './memos/community.js'
import { registerAuthRoutes } from './routes/auth.js'
import { registerDeviceRoutes } from './routes/devices.js'
import { registerHealthRoutes } from './routes/health.js'
import { registerPreviewGateway } from './routes/previewGateway.js'
import { registerWebPushRoutes } from './routes/webPush.js'
import { subscribeRunnerNotify } from './push/runnerNotifyBus.js'
import { WebPushService } from './push/webPushService.js'

const config = loadConfig()
const botGrantStore = new BotGrantStore(config.stateDir)
let localBotStore: BotStore | undefined
const resolveSessionMcp = (sessionId: string) => {
  const session = botGrantStore.getBotSession(sessionId)
  if (!session) return undefined
  const auth = session.mcp.headers?.Authorization
  const rawToken = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : ''
  if (!process.env.AIVEOS_RUNNER_SERVICE_TOKEN && localBotStore && rawToken.startsWith('abs_')) {
    if (localBotStore.isSessionTokenExpiring(rawToken)) {
      const refreshed = localBotStore.refreshSessionToken(rawToken, { isStrictLoopback: true })
      if (refreshed.ok) {
        const nextMcp = {
          ...session.mcp,
          headers: { ...session.mcp.headers, Authorization: `Bearer ${refreshed.token}` },
        }
        botGrantStore.registerBotSession({
          sessionId: session.sessionId,
          botId: session.botId,
          botName: session.botName,
          runnerId: session.runnerId,
          provider: session.provider,
          title: session.title,
          cwd: session.cwd,
          mcp: nextMcp,
        })
        if (config.stateDir) {
          ensureBotWorkspace(config.stateDir, {
            botId: session.botId,
            botName: session.botName,
            mcp: nextMcp,
          })
        }
        return nextMcp
      }
    }
  }
  return session.mcp
}
const resolveAgyCli = () => findCli(config.antigravityBin)

let conversations: ConversationService | undefined

const app = Fastify({
  logger: {
    level: config.logLevel === 'silent' ? 'silent' : config.logLevel === 'debug' ? 'debug' : 'info',
  },
  // Opt-in (AIVEOS_TRUST_PROXY), because the login throttle keys on `req.ip`.
  trustProxy: config.trustProxy,
})

await app.register(cookie)
await app.register(websocket)

// A distributed runner's loopback API accepts only its bridge's private token.
// Browser cookies and public runner credentials never enter this local service.
const serviceToken = process.env.AIVEOS_RUNNER_SERVICE_TOKEN
if (!serviceToken) {
  registerNativeCors(app)
  registerCompression(app)
}
if (serviceToken) {
  app.addHook('onRequest', async (req, reply) => {
    // Only a local release manager can call the minimal readiness probe.
    if (req.method === 'GET' && req.url === '/api/manager-health' && req.raw.socket.remoteAddress === '127.0.0.1')
      return
    // Loopback MCP clients on a Runner authenticate directly with a Bot MCP bearer token.
    if (
      (req.url === '/api/bot-mcp' ||
        req.url.startsWith('/api/bot-mcp?') ||
        req.url === '/api/bot-mcp/refresh' ||
        req.url === '/api/bot-mcp/session-refresh' ||
        req.url === '/api/bot-mcp-relay' ||
        req.url.startsWith('/api/bot-mcp-relay?')) &&
      !req.headers['x-forwarded-for'] &&
      !req.headers.forwarded &&
      !req.headers['x-real-ip'] &&
      (req.raw.socket.remoteAddress === '127.0.0.1' ||
        req.raw.socket.remoteAddress === '::1' ||
        req.raw.socket.remoteAddress === '::ffff:127.0.0.1')
    )
      return
    if (req.headers.authorization !== `Bearer ${serviceToken}`) return reply.code(401).send({ error: 'unauthorized' })
  })
  config.workspaceMountedAccess = true
}

const providers = await bootstrapProviders(app, config, {
  resolveSessionMcp,
  resolveAgyCli,
  hasActiveConversationProvider: (agent) => conversations?.hasActiveProvider(agent) ?? false,
})

const { memoryRunner, lessonRecall } = bootstrapMemory(app, config, serviceToken)

registerHealthRoutes(app, config)
const webPush = serviceToken ? undefined : new WebPushService(config.stateDir)
const unsubscribePush = webPush
  ? subscribeRunnerNotify((payload) => {
      const bareTag = payload.tag.replace(/^aiveos:/, '')
      void webPush.notify({ ...payload, tag: `aiveos:local:${bareTag}` })
    })
  : undefined
if (unsubscribePush) app.addHook('onClose', async () => unsubscribePush())
const revokePreview = serviceToken ? undefined : registerPreviewGateway(app, config)
const socketTracker = serviceToken ? undefined : new SocketSessionTracker()
socketTracker?.startSweep(config)
const revokeMemos = serviceToken ? undefined : registerCommunityMemos(app, config)
registerAuthRoutes(app, config, (session, all, revokedSid) => {
  revokeMemos?.(all, revokedSid)
  revokePreview?.(session, all)
  if (all) webPush?.clearAll()
  if (!socketTracker) return
  if (all) {
    socketTracker.revokeAll()
    return
  }
  socketTracker.sweep((token) => {
    if (session && token === session) return false
    return Boolean(verifySession(config, token))
  })
})
if (!serviceToken) {
  registerDeviceRoutes(app, config)
  if (webPush) registerWebPushRoutes(app, config, webPush)
}

conversations = bootstrapRuntimeRoutes(app, {
  config,
  serviceToken,
  memoryRunner,
  lessonRecall,
  botGrantStore,
  resolveSessionMcp,
  onLocalBotStoreReady: (store) => {
    localBotStore = store
  },
  resolveAgyCli,
  socketTracker,
  providers,
})

await registerStaticWebAssets(app, config)
await app.listen({ host: config.host, port: config.port })
await startProviders(app, providers)
printStartupBanner(app.log, config, serviceToken)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    app.log.info(`received ${signal}, shutting down`)
    app.close().finally(() => process.exit(0))
  })
}
