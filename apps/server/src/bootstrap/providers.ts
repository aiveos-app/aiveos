import type { FastifyInstance } from 'fastify'
import type { AgentNetworkProxyId } from '@aiveos/protocol'
import { AgentNetworkProxyStore } from '../agents/networkProxy.js'
import { AgentProfileError, AgentProfileStore } from '../agents/profiles.js'
import { opencodeProfileEnv } from '../agents/profileRuntime.js'
import { resolveCodexBin } from '../agents/runtime.js'
import { AntigravityProvider } from '../antigravity/AntigravityProvider.js'
import { nativeApiKeyConnection } from '../antigravity/connection.js'
import { AntigravityNativeLoginManager } from '../antigravity/nativeLogin.js'
import { ClaudeProvider } from '../claude/ClaudeProvider.js'
import { CodexProvider } from '../codex/CodexProvider.js'
import { CodexNativeLoginManager } from '../codex/nativeLogin.js'
import type { Config } from '../config.js'
import { OpencodeProvider } from '../opencode/OpencodeProvider.js'
import { clearProviderModels } from '../providers/modelCache.js'
import { probeCache } from '../providers/probeCache.js'
import { registry } from '../providers/registry.js'
import type { SessionMcpServer } from '../providers/types.js'

export interface ProviderBootstrapDeps {
  resolveSessionMcp: (sessionId: string) => SessionMcpServer | undefined
  resolveAgyCli: () => string | undefined
  hasActiveConversationProvider: (agent: 'claude' | 'codex') => boolean
}

export async function bootstrapProviders(app: FastifyInstance, config: Config, deps: ProviderBootstrapDeps) {
  const { resolveSessionMcp, resolveAgyCli, hasActiveConversationProvider } = deps
  const agentNetworkProxies = new AgentNetworkProxyStore(config.stateDir)

  // Runner-local provider profiles are loaded before any agent child process is
  // created, so each agent uses its configured credentials on the first probe.
  const agentProfiles = new AgentProfileStore(config.stateDir, {
    beforeApply: async (agent, profile) => {
      if ((agent === 'claude' || agent === 'codex') && hasActiveConversationProvider(agent))
        throw new AgentProfileError('agent_profile_turn_running', 409)
      if (agent === 'antigravity' && antigravity.hasActiveTurn)
        throw new AgentProfileError('antigravity_turn_running', 409)
      if (agent === 'codex' && config.codex.attachUrl)
        throw new AgentProfileError('agent_profile_external_service', 409)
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

  // The routing layer's own diagnostics go to the service log rather than stdout.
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
    onNotice: (line) => app.log.warn(line),
    resolveSessionMcp,
  })
  registry.register(codex)

  // Registered AFTER Codex on purpose: `registry.default` is the first provider.
  const claude = new ClaudeProvider({
    connection: () => agentProfiles.current('claude'),
    workspaceRoots: config.workspaceRoots,
    stateDir: config.stateDir,
    agentsDir: config.agentsDir,
    onLog: (line) => app.log.debug(line),
    onNotice: (line) => app.log.warn(line),
    resolveSessionMcp,
  })
  registry.register(claude)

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

  const codexNativeLogin = new CodexNativeLoginManager({
    resolveCommand: () => resolveCodexBin({ bin: config.codex.bin, agentsDir: config.agentsDir }),
    openProxy: () => agentNetworkProxies.openSavedProxy('codex'),
    canChangeAuth: () => Boolean(agentProfiles.current('codex')) || !hasActiveConversationProvider('codex'),
    onAuthChanged: async () => {
      try {
        if (!agentProfiles.current('codex') && !config.codex.attachUrl && !hasActiveConversationProvider('codex')) {
          await codex.restartAppServer()
        }
      } finally {
        clearProviderModels(codex)
        probeCache.clear('codex')
      }
    },
  })

  app.addHook('preClose', async () => {
    antigravityNativeLogin.close()
    codexNativeLogin.close()
  })
  app.addHook('onClose', async () => {
    await Promise.allSettled(registry.list().map((provider) => provider.stop()))
    await agentNetworkProxies.close()
  })

  return {
    agentNetworkProxies,
    agentProfiles,
    codex,
    claude,
    opencode,
    antigravity,
    antigravityNativeLogin,
    codexNativeLogin,
    networkProxyAvailability,
  }
}

export async function startProviders(
  app: FastifyInstance,
  providers: { codex: CodexProvider; claude: ClaudeProvider; opencode: OpencodeProvider },
): Promise<void> {
  const { codex, claude, opencode } = providers
  await Promise.allSettled([
    codex
      .start()
      .then(() => app.log.info('codex app-server ready'))
      .catch((err) => {
        app.log.error({ err }, 'codex app-server failed to start — check `codex login status`')
      }),
    claude.start().catch((err) => app.log.error({ err }, 'claude provider failed to start')),
    opencode
      .start()
      .catch((err) => app.log.error({ err }, 'opencode provider failed to start — check `opencode auth login`')),
  ])
  void probeCache.probeAll(registry.list())
}
