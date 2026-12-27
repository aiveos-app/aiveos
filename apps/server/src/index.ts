import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import websocket from '@fastify/websocket'
import fastifyStatic from '@fastify/static'
import { loadConfig } from './config.js'
import { registry } from './providers/registry.js'
import { probeCache } from './providers/probeCache.js'
import { clearProviderModels } from './providers/modelCache.js'
import { CodexProvider } from './codex/CodexProvider.js'
import { ClaudeProvider } from './claude/ClaudeProvider.js'
import { OpencodeProvider } from './opencode/OpencodeProvider.js'
import { AntigravityProvider } from './antigravity/AntigravityProvider.js'
import { AntigravityNativeLoginManager } from './antigravity/nativeLogin.js'
import { findCli, nativeApiKeyConnection } from './antigravity/connection.js'
import { verifySession } from './auth/jwt.js'
import { registerNativeCors } from './auth/requestAuth.js'
import { SocketSessionTracker } from './auth/socketTracker.js'
import { registerCompression, staticAssetHeaders } from './http/compression.js'
import { registerAuthRoutes } from './routes/auth.js'
import { registerDeviceRoutes } from './routes/devices.js'
import { registerSessionRoutes } from './routes/sessions.js'
import { SessionColors } from './providers/sessionColors.js'
import { SessionFavorites } from './providers/sessionFavorites.js'
import { SessionUnread } from './providers/sessionUnread.js'
import { registerFileRoutes } from './routes/files.js'
import { registerGitRoutes } from './routes/git.js'
import { registerPreviewGateway } from './routes/previewGateway.js'
import { registerPreviewRoutes, registerPreviewSocket } from './routes/preview.js'
import { registerImageRoutes } from './routes/images.js'
import { registerHealthRoutes } from './routes/health.js'
import { registerAgentRoutes } from './routes/agents.js'
import { registerAgentNetworkProxyRoutes } from './routes/agentNetworkProxy.js'
import { registerAntigravityLoginRoutes } from './routes/antigravityLogin.js'
import { AgentNetworkProxyStore } from './agents/networkProxy.js'
import type { AgentNetworkProxyId } from '@aiveos/protocol'
import { AgentProfileStore, AgentProfileError } from './agents/profiles.js'
import { opencodeProfileEnv } from './agents/profileRuntime.js'
import { NativeAgentConfigStore } from './agents/nativeConfig.js'
import { registerAgentProfileRoutes } from './routes/agentProfiles.js'
import { registerAgentGlobalRoutes, registerCodexGlobalRoutes } from './routes/codexGlobal.js'
import {
  AntigravityGlobalStore,
  ClaudeGlobalStore,
  CodexGlobalStore,
  OpencodeGlobalStore,
} from './agents/codexGlobal.js'
import { CodexExtensions } from './codex/extensions.js'
import { ClaudeExtensions } from './claude/extensions.js'
import { OpencodeExtensions } from './opencode/extensions.js'
import { AntigravityExtensions } from './antigravity/extensions.js'
import { registerSystemRoutes } from './routes/system.js'
import { callMemorySource, memoryClient, registerMemoryRoutes, registerMemorySource } from './routes/memory.js'
import { createLessonRecall, createMemorySource } from './memory/runtime.js'
import { startMemoryPack } from './memory/pack.js'
import { MemorySettings } from './memory/settings.js'
import { registerHub } from './ws/hub.js'
import { registerTerminal } from './ws/terminal.js'
import { BotGrantStore } from './bots/grantStore.js'
import { BotPeerRuntime } from './bots/peerRuntime.js'
import {
  createIsolatedBotSession,
  deleteIsolatedBotSession,
  isPeerEventKind,
  registerBotPeerRoutes,
  resolveBotSessionStatuses,
} from './bots/peerRoutes.js'
import { isBotWorkspacePath } from './bots/workspace.js'
import { BotStore } from './bots/botStore.js'
import { BotLiveMirror } from './bots/mirror.js'
import { LocalBotTransport } from './bots/transport.js'
import { HostedWebRtcBotTransport } from './bots/hostedTransport.js'
import { registerBotRoutes } from './bots/routes.js'
import { ConversationService } from './conversations/service.js'
import { ConversationStore } from './conversations/store.js'
import { ImageStore } from './images/store.js'
import { resolveNativeDirectory, workspaceAccessRoots } from './files/workspace.js'

const config = loadConfig()
const botGrantStore = new BotGrantStore(config.stateDir)
const resolveSessionMcp = (sessionId: string) => botGrantStore.getBotSession(sessionId)?.mcp
const resolveAgyCli = () => findCli(config.antigravityBin)
const agentNetworkProxies = new AgentNetworkProxyStore(config.stateDir)
// Runner-local provider profiles are loaded before any agent child process is
// created, so each agent uses its configured credentials on the first probe.
const agentProfiles = new AgentProfileStore(config.stateDir, {
  beforeApply: async (agent, profile) => {
    if ((agent === 'claude' || agent === 'codex') && conversations.hasActiveProvider(agent))
      throw new AgentProfileError('agent_profile_turn_running', 409)
    if (agent === 'antigravity' && antigravity.hasActiveTurn)
      throw new AgentProfileError('antigravity_turn_running', 409)
    if (agent === 'codex' && config.codex.attachUrl) throw new AgentProfileError('agent_profile_external_service', 409)
    if (agent === 'opencode') {
      opencodeProfileEnv(profile, process.env.OPENCODE_CONFIG_CONTENT)
      await opencode.assertProfileManaged()
    }
  },
  apply: async (agent) => {
    try {
      if (agent === 'codex') await codex.restartAppServer()
      if (agent === 'opencode') await opencode.restartServer()
      if (agent === 'antigravity') {
        await antigravity.stop()
        // Removing a saved key must also work when the native CLI needs login.
        if (agentProfiles.antigravityApiKey && resolveAgyCli()) await antigravity.start()
      }
    } finally {
      clearProviderModels(registry.require(agent))
      probeCache.clear(agent)
    }
  },
})

const app = Fastify({
  logger: {
    level: config.logLevel === 'silent' ? 'silent' : config.logLevel === 'debug' ? 'debug' : 'info',
  },
  // Opt-in (AIVEOS_TRUST_PROXY), because the login throttle keys on
  // `req.ip` and this is what decides whether that is the socket address or a
  // header the client wrote. See the field comment in `config.ts`: with it on
  // unconditionally, a rotating `X-Forwarded-For` defeats the throttle
  // entirely, and the throttle is the only thing standing between the network
  // and the login PIN.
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
    // Only a local release manager can call the minimal readiness probe. This
    // route contains no workspace/user data and is excluded by the tunnel's
    // explicit execution API allowlist.
    if (req.method === 'GET' && req.url === '/api/manager-health' && req.raw.socket.remoteAddress === '127.0.0.1')
      return
    // Loopback MCP clients on a Runner authenticate directly with a Bot MCP bearer token.
    if (
      (req.url === '/api/bot-mcp' || req.url.startsWith('/api/bot-mcp?')) &&
      (req.raw.socket.remoteAddress === '127.0.0.1' || req.raw.socket.remoteAddress === '::1')
    )
      return
    if (req.headers.authorization !== `Bearer ${serviceToken}`) return reply.code(401).send({ error: 'unauthorized' })
  })
  config.workspaceMountedAccess = true
}

// ---------------------------------------------------------------- provider

// The routing layer's own diagnostics (a provider that failed a session
// lookup) go to the service log rather than a console nobody reads.
registry.log = (message, detail) => app.log.warn({ detail }, message)

const codex = new CodexProvider({
  connection: () => agentProfiles.current('codex'),
  proxyEnv: () => agentNetworkProxies.env('codex'),
  port: config.codex.port,
  attachUrl: config.codex.attachUrl,
  bin: config.codex.bin,
  agentsDir: config.agentsDir,
  workspaceRoots: config.workspaceRoots,
  stateDir: config.stateDir,
  onLog: (line) => app.log.debug(line),
  // Same reasoning as Claude's below: the only thing ever sent here is the
  // notice that a thread came back on an unattended pair, and `debug` is
  // invisible at the deployed level.
  onNotice: (line) => app.log.warn(line),
  resolveSessionMcp,
})
registry.register(codex)

// Registered AFTER Codex on purpose: `registry.default` is "the first provider
// registered", so this keeps existing behaviour for every request that does not
// name one. Nothing here is fatal either — if the Claude CLI is missing,
// `probe()` reports it unavailable and the UI says so rather than the server
// refusing to start.
const claude = new ClaudeProvider({
  connection: () => agentProfiles.current('claude'),
  workspaceRoots: config.workspaceRoots,
  stateDir: config.stateDir,
  agentsDir: config.agentsDir,
  onLog: (line) => app.log.debug(line),
  // Warn rather than debug: this is the line that says a session came back on
  // a level that acts without asking, and the deployment runs at `info`.
  onNotice: (line) => app.log.warn(line),
  resolveSessionMcp,
})
registry.register(claude)

// Third, and never first: `registry.default` stays Codex. opencode has no
// eager requirement either — attach discovery is cheap, and a missing binary
// shows up in `probe()` like Claude's.
const opencode = new OpencodeProvider({
  connection: () => agentProfiles.current('opencode'),
  workspaceRoots: config.workspaceRoots,
  stateDir: config.stateDir,
  agentsDir: config.agentsDir,
  attachUrl: config.opencode.attachUrl,
  port: config.opencode.port,
  bin: config.opencode.bin,
  password: config.opencode.password,
  serviceFile: config.opencode.serviceFile,
  noAttach: config.opencode.noAttach,
  onLog: (line) => app.log.debug(line),
  onNotice: (line) => app.log.warn(line),
})
registry.register(opencode)

const antigravity = new AntigravityProvider({
  bin: resolveAgyCli,
  profile: () => agentProfiles.current('antigravity'),
  nativeConnection: nativeApiKeyConnection,
  proxyEnv: () => agentNetworkProxies.env('antigravity'),
  workspaceRoots: config.workspaceRoots,
  workspaceMountedAccess: config.workspaceMountedAccess,
  stateDir: config.stateDir,
  resolveSessionMcp,
  maxOpenSessions: 24,
  onTurnTiming: (timing) => {
    if (timing.totalMs >= 1_000) app.log.info(timing, 'Antigravity turn startup')
    else app.log.debug(timing, 'Antigravity turn startup')
  },
  onTurnFirstEvent: (timing) => {
    if (timing.firstEventMs >= 1_000) app.log.info(timing, 'Antigravity turn first event')
    else app.log.debug(timing, 'Antigravity turn first event')
  },
})
registry.register(antigravity)

const startupMemory = serviceToken ? undefined : memoryClient(app)
const memorySettings = serviceToken
  ? undefined
  : new MemorySettings(config.stateDir, startupMemory, !process.env.AIVEOS_MEMORY_BIN?.trim())
if (startupMemory) startMemoryPack(app, config)
const memoryMcpTokens = process.env.AIVEOS_MEMORY_MCP_TOKENS
delete process.env.AIVEOS_MEMORY_TOKEN
delete process.env.AIVEOS_MEMORY_MCP_TOKENS
const memoryRunner = process.env.AIVEOS_RUNNER_ID ?? 'local'
const legacyMemoryPreference = memorySettings ? () => memorySettings.preference(memoryRunner) : undefined
const memoryOperationSignal = memorySettings?.operationSignal
const memorySource = createMemorySource(
  app,
  config,
  registry.list(),
  memoryRunner,
  memorySettings?.client,
  legacyMemoryPreference,
  memoryOperationSignal,
)
const lessonRecall = createLessonRecall(
  memoryRunner,
  memorySettings?.client,
  legacyMemoryPreference,
  memorySource.discoverDirectory,
  memoryOperationSignal,
  (signal) => {
    if (!memorySource.collectionEnabled()) return
    void memorySource.outbox?.enqueue([signal]).catch(() => app.log.warn('memory_recall_delivery_failed'))
  },
)
if (serviceToken) registerMemorySource(app, memorySource)
else
  registerMemoryRoutes(app, config, {
    client: memorySettings?.client,
    settings: memorySettings,
    mcpTokens: memoryMcpTokens,
    defaultRunner: memoryRunner,
    runnerExists: (runner) => runner === memoryRunner,
    source: (_runner, operation, input) => callMemorySource(memorySource, operation, input),
  })

const networkProxyAvailability = (id: AgentNetworkProxyId) =>
  id === 'codex'
    ? { managed: !config.codex.attachUrl, available: true }
    : { managed: true, available: Boolean(resolveAgyCli()) }
// A Runner can install its native CLI after startup and immediately use its saved proxy.
await agentNetworkProxies.start((id) => id === 'antigravity' || !config.codex.attachUrl)

codex.on('reconnected', async () => {
  app.log.warn('app-server reconnected; re-subscribing known threads')
  await codex.resubscribeAll?.().catch((err) => app.log.error({ err }, 'resubscribe failed'))
})
codex.on('error', (err: Error) => app.log.error({ err }, 'codex provider error'))
claude.on('error', (err: Error) => app.log.error({ err }, 'claude provider error'))
opencode.on('error', (err: Error) => app.log.error({ err }, 'opencode provider error'))

const antigravityNativeLogin = new AntigravityNativeLoginManager({
  bin: resolveAgyCli,
  openProxy: () => agentNetworkProxies.openSavedProxy('antigravity'),
  canChangeAuth: () => Boolean(agentProfiles.current('antigravity')) || !antigravity.hasActiveTurn,
  onAuthChanged: async () => {
    try {
      if (!agentProfiles.current('antigravity') && !antigravity.hasActiveTurn) await antigravity.stop()
    } finally {
      clearProviderModels(antigravity)
      probeCache.clear('antigravity')
    }
  },
})

app.addHook('preClose', async () => antigravityNativeLogin.close())
app.addHook('onClose', async () => {
  await Promise.allSettled(registry.list().map((provider) => provider.stop()))
  await agentNetworkProxies.close()
})

// ------------------------------------------------------------------ routes

registerHealthRoutes(app, config)
const revokePreview = serviceToken ? undefined : registerPreviewGateway(app, config)
const socketTracker = serviceToken ? undefined : new SocketSessionTracker()
socketTracker?.startSweep(config)
registerAuthRoutes(app, config, (session, all) => {
  revokePreview?.(session, all)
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
if (!serviceToken) registerDeviceRoutes(app, config)
registerAgentRoutes(app, config, {
  codex: () => codex.restartAppServer().finally(() => clearProviderModels(codex)),
  opencode: () => opencode.restartServer().finally(() => clearProviderModels(opencode)),
  claude: () => clearProviderModels(claude),
})
registerAgentNetworkProxyRoutes(app, config, agentNetworkProxies, networkProxyAvailability, async (id) => {
  try {
    if (id === 'codex') {
      await codex.restartAppServer(true)
    } else {
      await antigravity.stop()
      await antigravity.start()
    }
  } finally {
    clearProviderModels(registry.require(id))
    probeCache.clear(id)
  }
})
registerAntigravityLoginRoutes(app, config, antigravityNativeLogin)
registerAgentProfileRoutes(
  app,
  config,
  agentProfiles,
  () => ({
    ...(config.codex.attachUrl ? { codex: 'agent_profile_external_service' } : {}),
    ...(opencode.profileLimitation ? { opencode: opencode.profileLimitation } : {}),
  }),
  new NativeAgentConfigStore(config.stateDir),
)
const conversationImages = new ImageStore(path.join(config.stateDir, 'images'))
const conversations: ConversationService = new ConversationService(new ConversationStore(config.stateDir), {
  provider: (id) => registry.get(id),
  locate: (id) => registry.forSession(id),
  handoffDirectory: path.join(config.stateDir, 'conversation-handoffs'),
  imagePath: (token) => conversationImages.get(token)?.path,
  checkDirectory: (cwd) =>
    isBotWorkspacePath(config.stateDir, cwd)
      ? Promise.resolve(path.resolve(cwd))
      : resolveNativeDirectory(workspaceAccessRoots(config.workspaceRoots, config.workspaceMountedAccess), cwd),
  resolveSessionMcp,
  onBindingCreated: (conversationId, binding) => {
    const parent = botGrantStore.getBotSession(conversationId)
    if (!parent) return
    botGrantStore.registerBotSession({
      sessionId: binding.nativeSessionId,
      botId: parent.botId,
      botName: parent.botName,
      runnerId: parent.runnerId,
      provider: binding.provider,
      title: parent.title,
      cwd: binding.cwd,
      mcp: parent.mcp,
    })
  },
  startTurn: (provider, id, input, options) =>
    lessonRecall ? lessonRecall.startTurn(provider, id, input, options) : provider.startTurn(id, input, options),
  warn: (err, message) => app.log.warn({ err }, message),
})
const sessionColors = new SessionColors(config.stateDir)
const sessionFavorites = new SessionFavorites(config.stateDir)
const sessionUnread = new SessionUnread(config.stateDir)
const botRuntime = new BotPeerRuntime()
const hasActiveTasks = registerHub(
  app,
  config,
  lessonRecall,
  conversations,
  sessionColors,
  sessionFavorites,
  botRuntime,
  sessionUnread,
  socketTracker,
)
registerBotPeerRoutes(app, config, {
  runnerId: memoryRunner,
  grantStore: botGrantStore,
  botRuntime,
  conversations,
  lessonRecall,
  sessionUnread,
})
const runnerBotStore = new BotStore('runner', memoryRunner, config.stateDir)
const localBotTransport = new LocalBotTransport({
  selfRunnerId: memoryRunner,
  selfRunnerName: process.env.AIVEOS_RUNNER_NAME?.trim() || memoryRunner,
  localUrl: () => `http://127.0.0.1:${config.port}`,
  serviceToken,
  subscribeLocal: (grantToken, callbacks) => {
    const grant = botGrantStore.verifyToken(grantToken)
    if (!grant || !botGrantStore.hasAction(grant, 'observe')) {
      callbacks.onState(false)
      return () => {}
    }
    callbacks.onState(true)
    callbacks.onReady?.()
    return botRuntime.subscribe((event) => {
      if (!isPeerEventKind(event.kind)) return
      const current = botGrantStore.getGrant(grant.grantId)
      if (!current) {
        callbacks.onState(false)
        return
      }
      const threadId =
        event.kind === 'approval.requested'
          ? event.approval.threadId
          : 'threadId' in event && typeof event.threadId === 'string'
            ? event.threadId
            : undefined
      if (threadId && current.scope.sessions.includes(threadId)) callbacks.onEvent(event)
    })
  },
})
const runnerBotTransport = process.env.AIVEOS_HOSTED_PAIRING_FILE
  ? new HostedWebRtcBotTransport(memoryRunner, localBotTransport)
  : localBotTransport
const runnerBotMirror = new BotLiveMirror(runnerBotStore, runnerBotTransport)
runnerBotMirror.start()
registerBotRoutes(app, config, {
  hostMode: 'runner',
  hostRunnerId: memoryRunner,
  botStore: runnerBotStore,
  mirror: runnerBotMirror,
  transport: runnerBotTransport,
  issueGrantOnTarget: async (targetRunnerId, request) => {
    if (targetRunnerId !== memoryRunner) throw Object.assign(new Error('grant_token_required'), { statusCode: 400 })
    return botGrantStore.issueGrant(request)
  },
  revokeGrantOnTarget: async (targetRunnerId, grantId) => {
    if (targetRunnerId === memoryRunner) botGrantStore.revokeGrant(grantId)
  },
  mcpUrlForRunner: (_targetRunnerId, mcpPath) => `http://127.0.0.1:${config.port}${mcpPath}`,
  createBotSessionOnRunner: async (targetRunnerId, payload) => {
    if (targetRunnerId !== memoryRunner) throw Object.assign(new Error('runner_not_local'), { statusCode: 400 })
    return createIsolatedBotSession(
      config,
      { runnerId: memoryRunner, grantStore: botGrantStore, conversations },
      payload,
    )
  },
  deleteBotSessionOnRunner: async (targetRunnerId, sessionId) => {
    if (targetRunnerId !== memoryRunner) return
    await deleteIsolatedBotSession(botGrantStore, sessionId)
    sessionUnread.set(sessionId, false)
  },
  getBotSessionStatusesOnRunner: async (targetRunnerId, sessionIds) => {
    if (targetRunnerId !== memoryRunner) return {}
    return resolveBotSessionStatuses(sessionIds, { botRuntime, conversations })
  },
})
app.addHook('onClose', async () => {
  socketTracker?.dispose()
  runnerBotMirror.close()
  if (runnerBotTransport instanceof HostedWebRtcBotTransport) runnerBotTransport.close()
  runnerBotStore.close()
  botGrantStore.close()
  await conversations.close()
})
registerSystemRoutes(app, config, hasActiveTasks)
const codexGlobal = new CodexGlobalStore({ skills: () => codex.listGlobalSkills() })
registerCodexGlobalRoutes(
  app,
  config,
  codexGlobal,
  new CodexExtensions(
    codex.requestGlobalSettings,
    config.workspaceRoots,
    config.codex.attachUrl ? undefined : codexGlobal,
  ),
)
const claudeExtensions = new ClaudeExtensions({ workspaceRoots: config.workspaceRoots, agentsDir: config.agentsDir })
registerAgentGlobalRoutes(
  app,
  config,
  'claude',
  new ClaudeGlobalStore({ skills: () => claudeExtensions.listGlobalSkills() }),
  claudeExtensions,
)
registerAgentGlobalRoutes(
  app,
  config,
  'opencode',
  new OpencodeGlobalStore(),
  new OpencodeExtensions({ status: (name) => opencode.mcpStatus(name) }),
)
const antigravityGlobal = new AntigravityGlobalStore()
registerAgentGlobalRoutes(
  app,
  config,
  'antigravity',
  antigravityGlobal,
  new AntigravityExtensions(antigravityGlobal, {
    bin: resolveAgyCli,
    proxyEnv: () => agentNetworkProxies.env('antigravity'),
  }),
)
registerSessionRoutes(
  app,
  config,
  agentProfiles,
  lessonRecall,
  conversations,
  sessionColors,
  sessionFavorites,
  (id) => botGrantStore.isBotSession(id),
  sessionUnread,
)
registerFileRoutes(app, config)
registerGitRoutes(app, config)
registerPreviewRoutes(app, config)
if (serviceToken) registerPreviewSocket(app, config)
registerImageRoutes(app, config)
registerTerminal(app, config, socketTracker)

// ------------------------------------------------------------------ static

if (fs.existsSync(config.webDist)) {
  await app.register(fastifyStatic, { root: config.webDist, index: false, setHeaders: staticAssetHeaders })

  // With `index: false`, @fastify/static answers 403 for any path that
  // resolves to a directory — including `/` itself, which is exactly where the
  // app lives. A static route beats its wildcard, so this wins.
  app.get('/', (req, reply) => reply.sendFile('index.html'))

  // SPA fallback: anything that is not /api or /ws renders the app shell.
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api') || req.url.startsWith('/ws')) {
      return reply.code(404).send({ error: 'not found' })
    }
    return reply.sendFile('index.html')
  })
  app.log.info({ webDist: config.webDist }, 'serving built web assets')
} else {
  app.log.info(
    { webDist: config.webDist },
    'no built web assets found — run the Vite dev server (npm run dev:web) or `npm run build`',
  )
}

// ------------------------------------------------------------------- start

await app.listen({ host: config.host, port: config.port })

await Promise.allSettled([
  codex
    .start()
    .then(() => app.log.info('codex app-server ready'))
    .catch((err) => {
      // The HTTP server stays up so the UI can explain what is wrong.
      app.log.error({ err }, 'codex app-server failed to start — check `codex login status`')
    }),
  // Claude needs no eager startup — its `start()` only flips a flag, because the
  // CLI is spawned per turn. Any real problem (missing binary, bad credentials)
  // shows up in `probe()`, which is what the UI reads.
  claude.start().catch((err) => app.log.error({ err }, 'claude provider failed to start')),
  // Attach to the user's opencode service when there is one, otherwise spawn a
  // private server. A failure is not fatal: the provider reports unavailable and
  // every request retries discovery.
  opencode
    .start()
    .catch((err) => app.log.error({ err }, 'opencode provider failed to start — check `opencode auth login`')),
])

// Warm the probe cache while nobody is waiting. `probe()` is not cheap —
// Claude's spawns a ~230 MB native CLI binary — and the session list screen
// reads provider status before it renders anything, so the first phone to
// connect used to pay that spawn itself. Nothing here is awaited: a provider
// that is down will burn the app-server's 30 s readiness timeout, and that must
// not delay startup or the HTTP listener.
void probeCache.probeAll(registry.list())

printBanner(app.log)

// ---------------------------------------------------------------- shutdown

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    app.log.info(`received ${signal}, shutting down`)
    app.close().finally(() => process.exit(0))
  })
}

function printBanner(log: typeof app.log) {
  if (serviceToken) {
    log.info({ port: config.port }, 'private runner execution service (loopback, bridge authentication required)')
    return
  }
  const lines: string[] = []
  const lan = lanAddresses()

  lines.push('')
  lines.push('  AiveOS is running')
  lines.push('')
  for (const addr of lan) lines.push(`    phone  ->  http://${addr}:${config.port}`)
  if (!lan.length) lines.push(`    local  ->  http://localhost:${config.port}`)
  lines.push('')

  if (config.authDisabled) {
    lines.push('  AUTH DISABLED — anyone who can reach this port controls your machine.')
  } else {
    const generated = readGeneratedPin(config.stateDir)
    if (generated) {
      lines.push(`  PIN:  ${generated}`)
      lines.push('  (auto-generated; set AIVEOS_PIN to choose your own)')
    } else {
      lines.push('  PIN:  as configured via AIVEOS_PIN')
    }
  }

  lines.push('')
  lines.push(`  workspaces: ${config.workspaceRoots.join(', ')}`)
  lines.push('')
  log.info(lines.join('\n'))
}

function lanAddresses(): string[] {
  const out: string[] = []
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const iface of ifaces ?? []) {
      if (iface.family === 'IPv4' && !iface.internal) out.push(iface.address)
    }
  }
  return out
}

function readGeneratedPin(stateDir: string): string | undefined {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(stateDir, 'state.json'), 'utf8'))
    return raw?.generatedPin
  } catch {
    return undefined
  }
}
