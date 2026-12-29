import type { FastifyInstance, preHandlerHookHandler } from 'fastify'
import type { Config } from '../config.js'
import type { ConversationService } from '../conversations/service.js'
import { registry } from '../providers/registry.js'
import { probeCache } from '../providers/probeCache.js'
import { readProviderModels } from '../providers/modelCache.js'
import type { AgentProfileStore } from '../agents/profiles.js'
import { isAgentRuntimeId } from '../agents/manifest.js'
import { OPENCODE_PROFILE_PROVIDER, opencodeProfileModelId } from '../agents/profileRuntime.js'
import { isAnyBotWorkspacePath } from '../bots/workspace.js'
import { ProjectNameStore, projectNameKey } from '../providers/projectNames.js'

type ProviderModelsRequest = { Params: { provider: string }; Querystring: { model?: string; refresh?: string } }

export function registerProviderAndProjectRoutes(
  app: FastifyInstance,
  config: Config,
  auth: { preHandler: preHandlerHookHandler },
  profiles?: AgentProfileStore,
  conversations?: ConversationService,
): void {
  // ------------------------------------------------------------ providers

  app.get<{ Querystring: { refresh?: string } }>('/api/providers', auth, async (req, reply) => {
    // Through the cache, because probing is not a status read: Claude's spawns
    // a ~230 MB native CLI binary, and Codex's can wait out the app-server's
    // 30 s readiness timeout. Un-cached, both were paid again on every visit to
    // the session list and the settings screen.
    reply.header('cache-control', 'no-store')
    const statuses = await Promise.all(
      registry
        .list()
        .map((provider) =>
          probeCache.probe(provider, { force: req.query.refresh === 'antigravity' && provider.id === 'antigravity' }),
        ),
    )
    return {
      data: statuses.map((status) =>
        conversations?.supports(status.id)
          ? { ...status, conversationSwitch: true, conversationReceipts: true }
          : status,
      ),
      default: registry.default?.id ?? null,
    }
  })

  app.get<{ Params: { provider: string }; Querystring: { refresh?: string } }>(
    '/api/providers/:provider/quota',
    auth,
    async (req, reply) => {
      reply.header('Cache-Control', 'no-store')
      const provider = registry.require(req.params.provider)
      return { data: (await provider.accountQuota?.(req.query.refresh === '1')) ?? null }
    },
  )

  app.get<ProviderModelsRequest>('/api/providers/:provider/models', auth, async (req, reply) => {
    const provider = registry.require(req.params.provider)
    const model = req.query.model
    if (model !== undefined && (typeof model !== 'string' || model.length > 256))
      return reply.code(400).send({ error: 'Invalid model' })
    reply.header('cache-control', 'no-store')
    const { data: detected, ...cache } = await readProviderModels(provider, model, req.query.refresh === '1')
    const profile = isAgentRuntimeId(provider.id) ? profiles?.current(provider.id) : undefined
    const saved = profile?.models ?? []
    const configured = profile?.model ?? ''
    const savedContextWindows = profile?.modelContextWindows ?? {}
    const canonical = (id: string) =>
      provider.id === 'opencode' ? `${OPENCODE_PROFILE_PROVIDER}/${opencodeProfileModelId(id) ?? id}` : id
    const profileKey = (id: string) =>
      provider.id === 'opencode' && id.startsWith(`${OPENCODE_PROFILE_PROVIDER}/`)
        ? (opencodeProfileModelId(id) ?? id)
        : id
    const savedIds = saved.map(canonical)
    const configuredId = configured ? canonical(configured) : ''
    // OpenCode's native catalogue can include other providers. Keep the
    // route defensive as well as the provider: an explicit profile list is
    // the complete model picker for that profile.
    const allowed = provider.id === 'opencode' && savedIds.length ? new Set([...savedIds, configuredId]) : null
    const visible = allowed ? detected.filter((model) => allowed.has(model.id)) : detected
    const known = new Set(visible.map((model) => model.id))
    const manual = savedIds
      .filter((id) => !known.has(id))
      .map((id) => ({
        id,
        displayName: id,
        ...(savedContextWindows[profileKey(id)] ? { contextWindow: savedContextWindows[profileKey(id)] } : {}),
      }))
    if (configuredId && !known.has(configuredId) && !savedIds.includes(configuredId))
      manual.unshift({
        id: configuredId,
        displayName: configuredId,
        ...(savedContextWindows[profileKey(configuredId)]
          ? { contextWindow: savedContextWindows[profileKey(configuredId)] }
          : {}),
      })
    const enriched = visible.map((model) =>
      model.contextWindow || !savedContextWindows[profileKey(model.id)]
        ? model
        : { ...model, contextWindow: savedContextWindows[profileKey(model.id)] },
    )
    return { data: [...manual, ...enriched], ...cache }
  })

  // ------------------------------------------------------------- projects

  const projectNames = new ProjectNameStore(config.stateDir)

  app.get('/api/projects', auth, async (req) => {
    const provider = registry.default
    const projects = (provider ? await provider.listProjects() : []).filter(
      (project) => !isAnyBotWorkspacePath(config.stateDir, project.path),
    )
    const names = (() => {
      try {
        return projectNames.list()
      } catch (err) {
        req.log.warn({ err }, 'could not read project names')
        return []
      }
    })()
    const byPath = new Map(names.map((item) => [projectNameKey(item.path), item.name]))
    req.log.debug({ count: projects.length }, 'listed projects')
    return {
      data: projects.map((project) => ({ ...project, name: byPath.get(projectNameKey(project.path)) ?? project.name })),
      names,
      defaultCwd: config.workspaceDefaultCwd ?? config.workspaceRoots[0],
      mountedAccess: Boolean(config.workspaceMountedAccess),
    }
  })

  app.patch<{ Body: { path?: unknown; name?: unknown } }>('/api/projects', auth, async (req, reply) => {
    const { path, name } = req.body ?? {}
    const renamed = projectNames.rename(path, name)
    if (!renamed) return reply.code(400).send({ error: '项目路径或名称无效' })
    return renamed
  })
}
