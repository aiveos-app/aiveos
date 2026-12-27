import type { FastifyInstance } from 'fastify'
import type { MemoryImportRequest } from '@aiveos/protocol'
import type { Config } from '../config.js'
import type { AgentProvider } from '../providers/types.js'
import { MemoryClient } from '../memory/client.js'
import type { MemoryCollector } from '../memory/collector.js'
import type { MemoryOutbox } from '../memory/outbox.js'
import { memoryObjectId, memoryProvider, memoryRunnerId, sourceId, workspacePath } from '../memory/scope.js'
import type { MemorySettings } from '../memory/settings.js'
import type { SkillInstallAction, SkillPackage } from '../memory/skillInstall.js'
import { requireAuth } from './guards.js'
import {
  MEMORY_BODY_LIMIT,
  memoryFailed,
  memoryOk,
  memorySend,
  memorySettingsFailure,
  memoryUnavailable,
  memoryValid,
  registerMemoryAgentProxy,
  registerMemoryMcp,
  registerRunnerMemory,
  resolveMemoryClient,
  runnerMemoryAuth,
  type MemoryClientSource,
  type MemoryRouteReply,
} from './memoryProxy.js'

export { registerRunnerMemory, runnerMemoryAuth }

export type MemorySource = {
  providers: AgentProvider[]
  collector?: MemoryCollector
  outbox?: MemoryOutbox
  skillAction?: (input: unknown) => unknown
  collectionEnabled?: () => boolean
  recallEnabled?: () => boolean
}
type SourceCall = (
  runner: string,
  operation: 'locate' | 'import' | 'status' | 'skill',
  input?: unknown,
) => Promise<MemoryRouteReply>
type Options = {
  client?: MemoryClientSource
  settings?: MemorySettings
  mcpTokens?: string
  defaultRunner: string
  runnerExists: (runner: string) => boolean
  source: SourceCall
}

const adminPaths: Record<string, RegExp> = {
  GET: /^(?:status|projects|project-bindings|project-directories|observations|memories(?:\/[a-zA-Z0-9_-]{1,128}(?:\/revisions)?)?|jobs(?:\/[a-zA-Z0-9_-]{1,128})?|skills(?:\/[a-zA-Z0-9_-]{1,128}\/versions\/[1-9]\d{0,8})?|audit)$/,
  POST: /^(?:projects|project-bindings|search|context|feedback|memories|memories\/[a-zA-Z0-9_-]{1,128}\/review|jobs(?:\/[a-zA-Z0-9_-]{1,128}\/cancel)?|skills\/(?:candidates|[a-zA-Z0-9_-]{1,128}\/(?:publish|rollback|versions\/[1-9]\d{0,8}\/(?:review|evaluation))))$/,
  PATCH: /^(?:memories|project-directories)\/[a-zA-Z0-9_-]{1,128}$/,
  DELETE: /^(?:observations|memories)\/[a-zA-Z0-9_-]{1,128}$/,
}
const queryKeys = new Set([
  'kind',
  'project_id',
  'runner_id',
  'provider_id',
  'session_id',
  'cwd',
  'limit',
  'offset',
  'cursor',
  'status',
  'type',
  'version',
  'query',
])

export function memoryClient(app: FastifyInstance) {
  try {
    return MemoryClient.fromEnv()
  } catch {
    app.log.warn('memory_configuration_invalid')
    return undefined
  }
}

export async function callMemorySource(
  source: MemorySource,
  operation: 'locate' | 'import' | 'status' | 'skill',
  input?: unknown,
): Promise<MemoryRouteReply> {
  if (operation === 'status')
    return memoryOk({
      enabled: source.collectionEnabled?.() ?? Boolean(source.collector),
      lessons: source.recallEnabled?.(),
      outbox: source.outbox?.status(),
    })
  if (operation === 'skill') {
    if (!source.skillAction) return memoryFailed(503, 'memory_skill_install_unavailable')
    try {
      return memoryOk(source.skillAction(input))
    } catch (error) {
      const code =
        error instanceof Error && /^memory_skill_[a-z_]+$/.test(error.message)
          ? error.message
          : 'memory_skill_filesystem_error'
      return memoryFailed(409, code)
    }
  }
  const body = input as Partial<{ provider: string; session: string; cwd: string; pages: number }> | undefined
  if (!memoryValid(body?.provider, memoryProvider) || !memoryValid(body?.session, sourceId))
    return memoryFailed(400, 'memory_source_invalid')
  const provider = source.providers.find((provider) => provider.id === body.provider)
  if (!provider) return memoryFailed(404, 'memory_session_not_found')
  try {
    if (operation === 'locate') {
      const cwd = workspacePath((await provider.getSession(body.session))?.cwd)
      return cwd ? memoryOk({ cwd }) : memoryFailed(404, 'memory_session_not_found')
    }
    const cwd = workspacePath(body.cwd)
    if (
      !source.collector ||
      source.collectionEnabled?.() === false ||
      !cwd ||
      typeof body.pages !== 'number' ||
      !Number.isInteger(body.pages) ||
      body.pages < 1 ||
      body.pages > 5
    )
      return memoryFailed(409, 'memory_import_unavailable')
    const result = await source.collector.import(provider, body.session, cwd, body.pages)
    return result ? memoryOk(result) : memoryFailed(404, 'memory_session_not_found')
  } catch {
    return memoryFailed(503, 'memory_source_unavailable')
  }
}

export function registerMemorySource(app: FastifyInstance, source: MemorySource) {
  app.post<{ Params: { operation: 'locate' | 'import' | 'status' | 'skill' } }>(
    '/api/memory-source/:operation',
    { bodyLimit: 512 * 1024 },
    async (req, reply) => {
      if (!['locate', 'import', 'status', 'skill'].includes(req.params.operation))
        return reply.code(404).send({ error: 'memory_source_not_found' })
      return memorySend(reply, await callMemorySource(source, req.params.operation, req.body))
    },
  )
}

export function registerMemoryRoutes(app: FastifyInstance, config: Config, options: Options) {
  const auth = { preHandler: requireAuth(config), bodyLimit: MEMORY_BODY_LIMIT }
  const { client: clientSource, settings, runnerExists, defaultRunner, source } = options
  // Standalone mode shares the UI session boundary and enforces same-origin mutations.
  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/memory/') || req.method === 'GET' || !req.headers.origin) return
    const forwarded = process.env.AIVEOS_PUBLIC_ORIGIN?.split(',').map((origin) => origin.trim())
    if (req.headers.origin !== `${req.protocol}://${req.headers.host}` && !forwarded?.includes(req.headers.origin))
      return reply.code(403).send({ error: 'origin_not_allowed' })
  })
  app.get('/api/memory/availability', auth, (_req, reply) => {
    return memorySend(
      reply,
      memoryOk({ enabled: Boolean(resolveMemoryClient(clientSource)), defaultRunner, setup: settings?.canConnect }),
    )
  })
  if (settings) {
    app.get('/api/memory/enabled', auth, (_req, reply) => memorySend(reply, memoryOk({ enabled: settings.enabled() })))
    app.patch<{ Body: { enabled?: boolean } }>('/api/memory/enabled', auth, (req, reply) => {
      const enabled = req.body?.enabled
      if (typeof enabled !== 'boolean') return memorySend(reply, memoryFailed(400, 'memory_preference_invalid'))
      try {
        settings.setEnabled(enabled)
        return memorySend(reply, memoryOk({ enabled }))
      } catch (error) {
        return memorySend(reply, memorySettingsFailure(error))
      }
    })
    app.post('/api/memory/connect', auth, async (req, reply) => {
      try {
        await settings.connect(req.body)
        return memorySend(reply, memoryOk({ enabled: true }))
      } catch (error) {
        return memorySend(reply, memorySettingsFailure(error))
      }
    })
    app.get<{ Params: { runner: string } }>('/api/memory/preferences/:runner', auth, (req, reply) => {
      const { runner } = req.params
      if (!memoryValid(runner, memoryRunnerId) || !runnerExists(runner))
        return memorySend(reply, memoryFailed(404, 'runner_not_found'))
      return memorySend(reply, memoryOk({ enabled: settings.preference(runner) ?? null }))
    })
    app.patch<{ Params: { runner: string }; Body: { enabled?: boolean } }>(
      '/api/memory/preferences/:runner',
      auth,
      (req, reply) => {
        const { runner } = req.params
        if (!memoryValid(runner, memoryRunnerId) || !runnerExists(runner))
          return memorySend(reply, memoryFailed(404, 'runner_not_found'))
        const enabled = req.body?.enabled
        if (typeof enabled !== 'boolean') return memorySend(reply, memoryFailed(400, 'memory_preference_invalid'))
        try {
          settings.setPreference(runner, enabled)
          return memorySend(reply, memoryOk({ enabled }))
        } catch (error) {
          return memorySend(reply, memorySettingsFailure(error))
        }
      },
    )
  }
  app.get<{ Params: { runner: string } }>('/api/memory/outbox/:runner', auth, async (req, reply) => {
    if (!runnerExists(req.params.runner)) return memorySend(reply, memoryFailed(404, 'runner_not_found'))
    return memorySend(reply, await source(req.params.runner, 'status'))
  })
  app.post<{ Body: Partial<MemoryImportRequest> }>('/api/memory/import', auth, async (req, reply) => {
    const operation = settings?.operationSignal()
    if (settings && !operation) return memorySend(reply, memoryFailed(409, 'memory_disabled'))
    const client = resolveMemoryClient(clientSource)
    if (!client) return memorySend(reply, memoryUnavailable)
    const { runner, provider, session, project, confirm, pages } = req.body ?? {}
    if (
      !memoryValid(runner, memoryRunnerId) ||
      !runnerExists(runner) ||
      !memoryValid(provider, memoryProvider) ||
      !memoryValid(session, sourceId) ||
      !memoryValid(project, memoryObjectId) ||
      confirm !== true ||
      typeof pages !== 'number' ||
      !Number.isInteger(pages) ||
      pages < 1 ||
      pages > 5
    )
      return memorySend(reply, memoryFailed(400, 'memory_import_invalid'))
    const location = await source(runner, 'locate', { provider, session })
    if (location.status !== 200) return memorySend(reply, location)
    const cwd = workspacePath((location.body as { cwd?: string }).cwd)
    if (!cwd) return memorySend(reply, memoryFailed(404, 'memory_session_not_found'))
    if (operation?.aborted) return memorySend(reply, memoryFailed(409, 'memory_disabled'))
    const timeout = AbortSignal.timeout(4_000)
    const directory = await client.directoryTarget(
      runner,
      provider,
      cwd,
      operation ? AbortSignal.any([operation, timeout]) : timeout,
    )
    if (operation?.aborted) return memorySend(reply, memoryFailed(409, 'memory_disabled'))
    if (directory.status !== 200) return memorySend(reply, memoryUnavailable)
    if (directory.target?.project_id !== project) return memorySend(reply, memoryFailed(412, 'memory_project_unbound'))
    if (!directory.target.enabled) return memorySend(reply, memoryFailed(409, 'memory_directory_disabled'))
    return memorySend(reply, await source(runner, 'import', { provider, session, cwd, pages }))
  })
  app.post('/api/memory/skill-install', auth, async (req, reply) => {
    const client = resolveMemoryClient(clientSource)
    if (!client) return memorySend(reply, memoryUnavailable)
    const { runner, provider, cwd, id, version, digest, action, confirm } = (req.body ?? {}) as Record<string, unknown>
    const workspace = workspacePath(cwd)
    if (
      !memoryValid(runner, memoryRunnerId) ||
      !runnerExists(runner) ||
      !memoryValid(provider, memoryProvider) ||
      !workspace ||
      !memoryValid(id, memoryObjectId) ||
      !Number.isSafeInteger(version) ||
      !memoryValid(digest, /^[a-f0-9]{64}$/) ||
      (action !== 'status' && ((action !== 'install' && action !== 'remove') || confirm !== true))
    )
      return memorySend(reply, memoryFailed(400, 'memory_skill_install_invalid'))
    const directory = await client.directoryTarget(runner, provider, workspace)
    if (directory.status !== 200) return memorySend(reply, memoryUnavailable)
    if (!directory.target) return memorySend(reply, memoryFailed(412, 'memory_project_unbound'))
    const project = directory.target.project_id
    const record = await client.call<{
      id: string
      name: string
      published_version: number
      scope: { project_id?: string }
    }>('GET', `/v1/skills/${id}`)
    if (record.status !== 200) return memorySend(reply, record)
    const skill = record.body
    if (!skill.published_version || skill.scope.project_id !== project)
      return memorySend(reply, memoryFailed(404, 'memory_skill_not_published'))
    const snapshot = await client.call<{
      version: number
      status: string
      digest: string
      files: SkillPackage['files']
    }>('GET', `/v1/skills/${id}/versions/${skill.published_version}`)
    if (snapshot.status !== 200) return memorySend(reply, snapshot)
    const published = snapshot.body
    if (published.status !== 'published' || published.digest !== digest || published.version !== version)
      return memorySend(reply, memoryFailed(409, 'memory_skill_release_changed'))
    const request: SkillInstallAction = {
      action,
      provider,
      cwd: workspace,
      skill: {
        id,
        name: skill.name,
        version: published.version,
        digest,
        files: action === 'install' ? published.files : {},
      },
    }
    return memorySend(reply, await source(runner, 'skill', request))
  })
  app.route<{ Params: { '*': string } }>({
    method: ['GET', 'POST', 'PATCH', 'DELETE'],
    url: '/api/memory/*',
    ...auth,
    handler: async (req, reply) => {
      const route = req.params['*']
      if (!adminPaths[req.method]?.test(route)) return memorySend(reply, memoryFailed(404, 'memory_endpoint_not_found'))
      const client = resolveMemoryClient(clientSource)
      if (!client) return memorySend(reply, memoryUnavailable)
      const query = new URLSearchParams()
      for (const [key, value] of Object.entries(req.query as Record<string, unknown>)) {
        if (!queryKeys.has(key) || typeof value !== 'string' || value.length > 1024)
          return memorySend(reply, memoryFailed(400, 'memory_query_invalid'))
        query.set(key, value)
      }
      let body = req.body
      if (route === 'project-bindings' && req.method === 'POST') {
        const { runner_id, provider_id, project_id, cwd, confirmed } = (body ?? {}) as Record<string, unknown>
        const normalized = workspacePath(cwd)
        if (
          !memoryValid(runner_id, memoryRunnerId) ||
          !runnerExists(runner_id) ||
          !memoryValid(provider_id, memoryProvider) ||
          !memoryValid(project_id, memoryObjectId) ||
          !normalized ||
          confirmed !== true
        )
          return memorySend(reply, memoryFailed(400, 'memory_binding_invalid'))
        body = { runner_id, provider_id, project_id, cwd: normalized, confirmed: true }
      }
      if (route === 'project-directories') {
        const runner = query.get('runner_id') ?? defaultRunner
        if (!memoryValid(runner, memoryRunnerId) || !runnerExists(runner))
          return memorySend(reply, memoryFailed(404, 'runner_not_found'))
        query.set('runner_id', runner)
      }
      if (route.startsWith('project-directories/')) {
        const enabled = (body as { enabled?: unknown } | undefined)?.enabled
        if (typeof enabled !== 'boolean') return memorySend(reply, memoryFailed(400, 'memory_directory_invalid'))
        body = { enabled }
      }
      const result = await client.call(req.method, `/v1/${route}${query.size ? `?${query}` : ''}`, body)
      if (route === 'project-directories' && result.status === 404)
        return memorySend(reply, memoryFailed(426, 'memory_directory_upgrade_required'))
      return memorySend(reply, result)
    },
  })
  const tokens = options.mcpTokens ?? process.env.AIVEOS_MEMORY_MCP_TOKENS
  registerMemoryMcp(app, clientSource, tokens)
  registerMemoryAgentProxy(app, clientSource, tokens)
}
