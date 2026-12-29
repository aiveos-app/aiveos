import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import {
  AntigravityGlobalStore,
  ClaudeGlobalStore,
  CodexGlobalStore,
  OpencodeGlobalStore,
} from '../agents/codexGlobal.js'
import { NativeAgentConfigStore } from '../agents/nativeConfig.js'
import { AntigravityExtensions } from '../antigravity/extensions.js'
import type { SocketSessionTracker } from '../auth/socketTracker.js'
import { BotStore } from '../bots/botStore.js'
import type { BotGrantStore } from '../bots/grantStore.js'
import { HostedWebRtcBotTransport } from '../bots/hostedTransport.js'
import { BotLiveMirror } from '../bots/mirror.js'
import {
  createIsolatedBotSession,
  deleteIsolatedBotSession,
  isPeerEventKind,
  registerBotPeerRoutes,
  resolveBotSessionStatuses,
} from '../bots/peerRoutes.js'
import { BotPeerRuntime } from '../bots/peerRuntime.js'
import { registerBotRoutes } from '../bots/routes.js'
import { LocalBotTransport } from '../bots/transport.js'
import { ensureBotWorkspace, isBotWorkspacePath } from '../bots/workspace.js'
import { ClaudeExtensions } from '../claude/extensions.js'
import { CodexExtensions } from '../codex/extensions.js'
import type { Config } from '../config.js'
import { ConversationService } from '../conversations/service.js'
import { ConversationStore } from '../conversations/store.js'
import { resolveNativeDirectory, workspaceAccessRoots } from '../files/workspace.js'
import { ImageStore } from '../images/store.js'
import { registerMemoRoutes } from '../memos/routes.js'
import { MemoStore } from '../memos/store.js'
import { startMemoryPack } from '../memory/pack.js'
import { createLessonRecall, createMemorySource } from '../memory/runtime.js'
import { MemorySettings } from '../memory/settings.js'
import { OpencodeExtensions } from '../opencode/extensions.js'
import { clearProviderModels } from '../providers/modelCache.js'
import { probeCache } from '../providers/probeCache.js'
import { registry } from '../providers/registry.js'
import { SessionColors } from '../providers/sessionColors.js'
import { SessionFavorites } from '../providers/sessionFavorites.js'
import { SessionUnread } from '../providers/sessionUnread.js'
import type { SessionMcpServer } from '../providers/types.js'
import { registerAgentNetworkProxyRoutes } from '../routes/agentNetworkProxy.js'
import { registerAgentProfileRoutes } from '../routes/agentProfiles.js'
import { registerAgentRoutes } from '../routes/agents.js'
import { registerAntigravityLoginRoutes } from '../routes/antigravityLogin.js'
import { registerCodexLoginRoutes } from '../routes/codexLogin.js'
import { registerAgentGlobalRoutes, registerCodexGlobalRoutes } from '../routes/codexGlobal.js'
import { registerFileRoutes } from '../routes/files.js'
import { registerGitRoutes } from '../routes/git.js'
import { registerImageRoutes } from '../routes/images.js'
import { callMemorySource, memoryClient, registerMemoryRoutes, registerMemorySource } from '../routes/memory.js'
import { registerPreviewRoutes, registerPreviewSocket } from '../routes/preview.js'
import { registerSessionRoutes } from '../routes/sessions.js'
import { registerSystemRoutes } from '../routes/system.js'
import { registerHub } from '../ws/hub.js'
import { registerTerminal } from '../ws/terminal.js'
import type { bootstrapProviders } from './providers.js'

export function bootstrapMemory(app: FastifyInstance, config: Config, serviceToken: string | undefined) {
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

  return { memoryRunner, lessonRecall }
}

export interface RouteBootstrapDeps {
  config: Config
  serviceToken: string | undefined
  memoryRunner: string
  lessonRecall: ReturnType<typeof createLessonRecall>
  botGrantStore: BotGrantStore
  resolveSessionMcp: (sessionId: string) => SessionMcpServer | undefined
  onLocalBotStoreReady?: (store: BotStore) => void
  resolveAgyCli: () => string | undefined
  socketTracker: SocketSessionTracker | undefined
  providers: Awaited<ReturnType<typeof bootstrapProviders>>
}

export function bootstrapRuntimeRoutes(app: FastifyInstance, deps: RouteBootstrapDeps): ConversationService {
  const {
    config,
    serviceToken,
    memoryRunner,
    lessonRecall,
    botGrantStore,
    resolveSessionMcp,
    onLocalBotStoreReady,
    resolveAgyCli,
    socketTracker,
    providers,
  } = deps
  const {
    agentNetworkProxies,
    agentProfiles,
    codex,
    claude,
    opencode,
    antigravity,
    antigravityNativeLogin,
    codexNativeLogin,
    networkProxyAvailability,
  } = providers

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
  registerCodexLoginRoutes(app, config, codexNativeLogin)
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
  const conversations = new ConversationService(new ConversationStore(config.stateDir), {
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
      ensureBotWorkspace(config.stateDir, {
        botId: parent.botId,
        botName: parent.botName,
        mcp: parent.mcp,
      })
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
  onLocalBotStoreReady?.(runnerBotStore)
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

  const memoStore = serviceToken ? undefined : new MemoStore(config.stateDir)
  if (memoStore) registerMemoRoutes(app, config, memoStore)

  app.addHook('onClose', async () => {
    socketTracker?.dispose()
    runnerBotMirror.close()
    if (runnerBotTransport instanceof HostedWebRtcBotTransport) runnerBotTransport.close()
    runnerBotStore.close()
    botGrantStore.close()
    memoStore?.close()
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

  return conversations
}
