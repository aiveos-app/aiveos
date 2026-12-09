import crypto from 'node:crypto'
import { Readable } from 'node:stream'
import type { ReadableStream } from 'node:stream/web'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { MemoryImportRequest } from '@aiveos/protocol'
import type { Config } from '../config.js'
import type { AgentProvider } from '../providers/types.js'
import { MemoryClient } from '../memory/client.js'
import { lessonLookupTimeoutMs, lessonQuery } from '../memory/lessons.js'
import type { MemoryCollector } from '../memory/collector.js'
import type { MemoryOutbox } from '../memory/outbox.js'
import { memoryObjectId, memoryProvider, memoryRunnerId, sourceId, workspacePath } from '../memory/scope.js'
import { MemorySettingsError, type MemorySettings } from '../memory/settings.js'
import { validateSignal } from '../memory/signal.js'
import type { SkillInstallAction, SkillPackage } from '../memory/skillInstall.js'
import { requireAuth } from './guards.js'

type Reply = { status: number; body: unknown }
type ClientSource = MemoryClient | (() => MemoryClient | undefined) | undefined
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
) => Promise<Reply>
type Options = {
  client?: ClientSource
  settings?: MemorySettings
  mcpTokens?: string
  defaultRunner: string
  runnerExists: (runner: string) => boolean
  source: SourceCall
}
const ok = (body: unknown): Reply => ({ status: 200, body })
const unavailable: Reply = { status: 503, body: { error: 'memory_runtime_unavailable' } }
const bodyLimit = 64 * 1024
const valid = (value: unknown, check: RegExp): value is string => typeof value === 'string' && check.test(value)
const failed = (status: number, error: string): Reply => ({ status, body: { error } })
const send = (reply: FastifyReply, result: Reply) =>
  reply.header('cache-control', 'no-store').code(result.status).send(result.body)

function resolveClient(source: ClientSource) {
  return typeof source === 'function' ? source() : source
}

function settingsFailure(error: unknown) {
  if (error instanceof MemorySettingsError) return failed(error.statusCode, error.message)
  return unavailable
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
): Promise<Reply> {
  if (operation === 'status')
    return ok({
      enabled: source.collectionEnabled?.() ?? Boolean(source.collector),
      lessons: source.recallEnabled?.(),
      outbox: source.outbox?.status(),
    })
  if (operation === 'skill') {
    if (!source.skillAction) return failed(503, 'memory_skill_install_unavailable')
    try {
      return ok(source.skillAction(input))
    } catch (error) {
      const code =
        error instanceof Error && /^memory_skill_[a-z_]+$/.test(error.message)
          ? error.message
          : 'memory_skill_filesystem_error'
      return failed(409, code)
    }
  }
  const body = input as Partial<{ provider: string; session: string; cwd: string; pages: number }> | undefined
  if (!valid(body?.provider, memoryProvider) || !valid(body?.session, sourceId))
    return failed(400, 'memory_source_invalid')
  const provider = source.providers.find((provider) => provider.id === body.provider)
  if (!provider) return failed(404, 'memory_session_not_found')
  try {
    if (operation === 'locate') {
      const cwd = workspacePath((await provider.getSession(body.session))?.cwd)
      return cwd ? ok({ cwd }) : failed(404, 'memory_session_not_found')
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
      return failed(409, 'memory_import_unavailable')
    const result = await source.collector.import(provider, body.session, cwd, body.pages)
    return result ? ok(result) : failed(404, 'memory_session_not_found')
  } catch {
    return failed(503, 'memory_source_unavailable')
  }
}

export function registerMemorySource(app: FastifyInstance, source: MemorySource) {
  app.post<{ Params: { operation: 'locate' | 'import' | 'status' | 'skill' } }>(
    '/api/memory-source/:operation',
    { bodyLimit: 512 * 1024 },
    async (req, reply) => {
      if (!['locate', 'import', 'status', 'skill'].includes(req.params.operation))
        return reply.code(404).send({ error: 'memory_source_not_found' })
      return send(reply, await callMemorySource(source, req.params.operation, req.body))
    },
  )
}

export function registerMemoryRoutes(app: FastifyInstance, config: Config, options: Options) {
  const auth = { preHandler: requireAuth(config), bodyLimit }
  const { client: clientSource, settings, runnerExists, defaultRunner, source } = options
  // Standalone mode shares the UI session boundary and enforces same-origin mutations.
  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/memory/') || req.method === 'GET' || !req.headers.origin) return
    const forwarded = process.env.AIVEOS_PUBLIC_ORIGIN?.split(',').map((origin) => origin.trim())
    if (req.headers.origin !== `${req.protocol}://${req.headers.host}` && !forwarded?.includes(req.headers.origin))
      return reply.code(403).send({ error: 'origin_not_allowed' })
  })
  app.get('/api/memory/availability', auth, (_req, reply) => {
    return send(
      reply,
      ok({ enabled: Boolean(resolveClient(clientSource)), defaultRunner, setup: settings?.canConnect }),
    )
  })
  if (settings) {
    app.get('/api/memory/enabled', auth, (_req, reply) => send(reply, ok({ enabled: settings.enabled() })))
    app.patch<{ Body: { enabled?: boolean } }>('/api/memory/enabled', auth, (req, reply) => {
      const enabled = req.body?.enabled
      if (typeof enabled !== 'boolean') return send(reply, failed(400, 'memory_preference_invalid'))
      try {
        settings.setEnabled(enabled)
        return send(reply, ok({ enabled }))
      } catch (error) {
        return send(reply, settingsFailure(error))
      }
    })
    app.post('/api/memory/connect', auth, async (req, reply) => {
      try {
        await settings.connect(req.body)
        return send(reply, ok({ enabled: true }))
      } catch (error) {
        return send(reply, settingsFailure(error))
      }
    })
    app.get<{ Params: { runner: string } }>('/api/memory/preferences/:runner', auth, (req, reply) => {
      const { runner } = req.params
      if (!valid(runner, memoryRunnerId) || !runnerExists(runner)) return send(reply, failed(404, 'runner_not_found'))
      return send(reply, ok({ enabled: settings.preference(runner) ?? null }))
    })
    app.patch<{ Params: { runner: string }; Body: { enabled?: boolean } }>(
      '/api/memory/preferences/:runner',
      auth,
      (req, reply) => {
        const { runner } = req.params
        if (!valid(runner, memoryRunnerId) || !runnerExists(runner)) return send(reply, failed(404, 'runner_not_found'))
        const enabled = req.body?.enabled
        if (typeof enabled !== 'boolean') return send(reply, failed(400, 'memory_preference_invalid'))
        try {
          settings.setPreference(runner, enabled)
          return send(reply, ok({ enabled }))
        } catch (error) {
          return send(reply, settingsFailure(error))
        }
      },
    )
  }
  app.get<{ Params: { runner: string } }>('/api/memory/outbox/:runner', auth, async (req, reply) => {
    if (!runnerExists(req.params.runner)) return send(reply, failed(404, 'runner_not_found'))
    return send(reply, await source(req.params.runner, 'status'))
  })
  app.post<{ Body: Partial<MemoryImportRequest> }>('/api/memory/import', auth, async (req, reply) => {
    const operation = settings?.operationSignal()
    if (settings && !operation) return send(reply, failed(409, 'memory_disabled'))
    const client = resolveClient(clientSource)
    if (!client) return send(reply, unavailable)
    const { runner, provider, session, project, confirm, pages } = req.body ?? {}
    if (
      !valid(runner, memoryRunnerId) ||
      !runnerExists(runner) ||
      !valid(provider, memoryProvider) ||
      !valid(session, sourceId) ||
      !valid(project, memoryObjectId) ||
      confirm !== true ||
      typeof pages !== 'number' ||
      !Number.isInteger(pages) ||
      pages < 1 ||
      pages > 5
    )
      return send(reply, failed(400, 'memory_import_invalid'))
    const location = await source(runner, 'locate', { provider, session })
    if (location.status !== 200) return send(reply, location)
    const cwd = workspacePath((location.body as { cwd?: string }).cwd)
    if (!cwd) return send(reply, failed(404, 'memory_session_not_found'))
    if (operation?.aborted) return send(reply, failed(409, 'memory_disabled'))
    const timeout = AbortSignal.timeout(4_000)
    const directory = await client.directoryTarget(
      runner,
      provider,
      cwd,
      operation ? AbortSignal.any([operation, timeout]) : timeout,
    )
    if (operation?.aborted) return send(reply, failed(409, 'memory_disabled'))
    if (directory.status !== 200) return send(reply, unavailable)
    if (directory.target?.project_id !== project) return send(reply, failed(412, 'memory_project_unbound'))
    if (!directory.target.enabled) return send(reply, failed(409, 'memory_directory_disabled'))
    return send(reply, await source(runner, 'import', { provider, session, cwd, pages }))
  })
  app.post('/api/memory/skill-install', auth, async (req, reply) => {
    const client = resolveClient(clientSource)
    if (!client) return send(reply, unavailable)
    const { runner, provider, cwd, id, version, digest, action, confirm } = (req.body ?? {}) as Record<string, unknown>
    const workspace = workspacePath(cwd)
    if (
      !valid(runner, memoryRunnerId) ||
      !runnerExists(runner) ||
      !valid(provider, memoryProvider) ||
      !workspace ||
      !valid(id, memoryObjectId) ||
      !Number.isSafeInteger(version) ||
      !valid(digest, /^[a-f0-9]{64}$/) ||
      (action !== 'status' && ((action !== 'install' && action !== 'remove') || confirm !== true))
    )
      return send(reply, failed(400, 'memory_skill_install_invalid'))
    const directory = await client.directoryTarget(runner, provider, workspace)
    if (directory.status !== 200) return send(reply, unavailable)
    if (!directory.target) return send(reply, failed(412, 'memory_project_unbound'))
    const project = directory.target.project_id
    const record = await client.call<{
      id: string
      name: string
      published_version: number
      scope: { project_id?: string }
    }>('GET', `/v1/skills/${id}`)
    if (record.status !== 200) return send(reply, record)
    const skill = record.body
    if (!skill.published_version || skill.scope.project_id !== project)
      return send(reply, failed(404, 'memory_skill_not_published'))
    const snapshot = await client.call<{
      version: number
      status: string
      digest: string
      files: SkillPackage['files']
    }>('GET', `/v1/skills/${id}/versions/${skill.published_version}`)
    if (snapshot.status !== 200) return send(reply, snapshot)
    const published = snapshot.body
    if (published.status !== 'published' || published.digest !== digest || published.version !== version)
      return send(reply, failed(409, 'memory_skill_release_changed'))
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
    return send(reply, await source(runner, 'skill', request))
  })
  app.route<{ Params: { '*': string } }>({
    method: ['GET', 'POST', 'PATCH', 'DELETE'],
    url: '/api/memory/*',
    ...auth,
    handler: async (req, reply) => {
      const route = req.params['*']
      if (!adminPaths[req.method]?.test(route)) return send(reply, failed(404, 'memory_endpoint_not_found'))
      const client = resolveClient(clientSource)
      if (!client) return send(reply, unavailable)
      const query = new URLSearchParams()
      for (const [key, value] of Object.entries(req.query as Record<string, unknown>)) {
        if (!queryKeys.has(key) || typeof value !== 'string' || value.length > 1024)
          return send(reply, failed(400, 'memory_query_invalid'))
        query.set(key, value)
      }
      let body = req.body
      if (route === 'project-bindings' && req.method === 'POST') {
        const { runner_id, provider_id, project_id, cwd, confirmed } = (body ?? {}) as Record<string, unknown>
        const normalized = workspacePath(cwd)
        if (
          !valid(runner_id, memoryRunnerId) ||
          !runnerExists(runner_id) ||
          !valid(provider_id, memoryProvider) ||
          !valid(project_id, memoryObjectId) ||
          !normalized ||
          confirmed !== true
        )
          return send(reply, failed(400, 'memory_binding_invalid'))
        body = { runner_id, provider_id, project_id, cwd: normalized, confirmed: true }
      }
      if (route === 'project-directories') {
        const runner = query.get('runner_id') ?? defaultRunner
        if (!valid(runner, memoryRunnerId) || !runnerExists(runner)) return send(reply, failed(404, 'runner_not_found'))
        query.set('runner_id', runner)
      }
      if (route.startsWith('project-directories/')) {
        const enabled = (body as { enabled?: unknown } | undefined)?.enabled
        if (typeof enabled !== 'boolean') return send(reply, failed(400, 'memory_directory_invalid'))
        body = { enabled }
      }
      const result = await client.call(req.method, `/v1/${route}${query.size ? `?${query}` : ''}`, body)
      if (route === 'project-directories' && result.status === 404)
        return send(reply, failed(426, 'memory_directory_upgrade_required'))
      return send(reply, result)
    },
  })
  const tokens = options.mcpTokens ?? process.env.AIVEOS_MEMORY_MCP_TOKENS
  registerMemoryMcp(app, clientSource, tokens)
  registerMemoryAgentProxy(app, clientSource, tokens)
}

export function runnerMemoryAuth(req: FastifyRequest, credentialHash: (runner: string) => string | undefined) {
  const runner = req.headers['x-runner-id']
  const header = req.headers.authorization
  if (!valid(runner, memoryRunnerId) || !header?.startsWith('Bearer ') || header.length < 39 || header.length > 520)
    return
  const expected = credentialHash(runner)
  if (!expected) return
  const supplied = crypto.createHash('sha256').update(header.slice(7)).digest()
  if (crypto.timingSafeEqual(supplied, Buffer.from(expected, 'hex'))) return runner
}

export function registerRunnerMemory(
  app: FastifyInstance,
  clientSource: ClientSource,
  credentialHash: (runner: string) => string | undefined,
  canRecallLessons?: (runner: string) => boolean,
  options?: { settings: MemorySettings; canUseWorkbench?: (runner: string) => boolean },
) {
  const settings = options?.settings
  if (settings) {
    app.get('/runner/memory/preferences', (req, reply) => {
      const runner = runnerMemoryAuth(req, credentialHash)
      if (!runner) return send(reply, failed(401, 'invalid_runner_credentials'))
      return send(reply, ok({ enabled: settings.enabled() ? (settings.preference(runner) ?? null) : false }))
    })
  }
  app.post('/runner/memory/directories', { bodyLimit: 4_096 }, async (req, reply) => {
    const runner = runnerMemoryAuth(req, credentialHash)
    if (!runner || options?.canUseWorkbench?.(runner) === false)
      return send(reply, failed(401, 'invalid_runner_credentials'))
    const operation = settings?.operationSignal()
    if (settings && !operation) return send(reply, failed(409, 'memory_disabled'))
    const body = req.body as { provider?: unknown; cwd?: unknown } | undefined
    const provider = body?.provider
    const cwd = workspacePath(body?.cwd)
    if (!valid(provider, memoryProvider) || !cwd) return send(reply, failed(400, 'memory_directory_invalid'))
    const client = resolveClient(clientSource)
    if (!client) return send(reply, unavailable)
    const timeout = AbortSignal.timeout(4_000)
    const result = await client.directoryTarget(
      runner,
      provider,
      cwd,
      operation ? AbortSignal.any([operation, timeout]) : timeout,
      settings?.preference(runner) !== false,
    )
    if (operation?.aborted) return send(reply, failed(409, 'memory_disabled'))
    if (result.status !== 200 && result.status !== 404) return send(reply, unavailable)
    return send(reply, ok({ enabled: result.target?.enabled === true }))
  })
  app.post('/runner/memory', { bodyLimit: 4_096 }, async (req, reply) => {
    const runner = runnerMemoryAuth(req, credentialHash)
    if (!runner) return send(reply, failed(401, 'invalid_runner_credentials'))
    const operation = settings?.operationSignal()
    if (settings && !operation) return send(reply, failed(503, 'memory_disabled'))
    const client = resolveClient(clientSource)
    if (!client) return send(reply, unavailable)
    const signal = validateSignal(req.body)
    if (!signal) return send(reply, failed(400, 'memory_signal_invalid'))
    const result = operation
      ? await client.ingest(
          runner,
          signal,
          settings?.preference(runner) !== false,
          AbortSignal.any([operation, AbortSignal.timeout(8_000)]),
        )
      : await client.ingest(runner, signal)
    if (result === 'accepted') return send(reply, ok({ accepted: true }))
    if (result === 'unbound') return send(reply, failed(412, 'memory_project_unbound'))
    if (result === 'rejected') return send(reply, failed(422, 'memory_signal_rejected'))
    return send(reply, unavailable)
  })
  app.post('/runner/memory/lessons', { bodyLimit: 4_096 }, async (req, reply) => {
    const runner = runnerMemoryAuth(req, credentialHash)
    if (!runner || options?.canUseWorkbench?.(runner) === false)
      return send(reply, failed(401, 'invalid_runner_credentials'))
    const operation = settings?.operationSignal()
    if (settings && !operation) return send(reply, ok({ items: [] }))
    const client = resolveClient(clientSource)
    if (!client) return send(reply, unavailable)
    const query = lessonQuery(req.body)
    if (!query) return send(reply, failed(400, 'memory_lesson_query_invalid'))
    const preference = settings?.preference(runner)
    const legacyEnabled = preference ?? canRecallLessons?.(runner) ?? false
    const timeout = AbortSignal.timeout(lessonLookupTimeoutMs)
    const requestSignal = operation ? AbortSignal.any([operation, timeout]) : timeout
    const items = legacyEnabled
      ? await client.kickoffLessons(runner, query, requestSignal)
      : await client.kickoffLessons(runner, query, requestSignal, false)
    if (operation?.aborted) return send(reply, ok({ items: [] }))
    if (items === undefined) return send(reply, failed(404, 'memory_endpoint_not_found'))
    return send(reply, ok({ items }))
  })
}

function registerMemoryAgentProxy(app: FastifyInstance, clientSource: ClientSource, tokens?: string) {
  if (!clientSource || !tokens) return
  app.route<{ Params: { '*': string } }>({
    method: ['GET', 'POST'],
    url: '/memory/agent/v1/*',
    bodyLimit,
    handler: async (req, reply) => {
      const client = resolveClient(clientSource)
      if (!client) return send(reply, unavailable)
      const authorization = req.headers.authorization
      if (!authorization || !client.agentCredentialAllowed(authorization, tokens))
        return send(reply, failed(401, 'memory_agent_unauthorized'))
      const route = req.params['*']
      if (
        req.url.includes('?') ||
        !(req.method === 'GET'
          ? /^(?:profile|memories\/[a-zA-Z0-9_:.@-]{1,160})$/.test(route)
          : /^(?:search|context|memories|feedback|jobs|skills\/candidates)$/.test(route))
      )
        return send(reply, failed(404, 'memory_endpoint_not_found'))
      if (route === 'jobs' && (req.body as { type?: unknown } | undefined)?.type !== 'reflect')
        return send(reply, failed(403, 'memory_job_not_allowed'))
      let body = req.body
      if (req.method === 'POST' && body && typeof body === 'object' && !Array.isArray(body)) {
        if (route === 'memories') body = { ...body, activate: false }
        if (route === 'skills/candidates') {
          const { files: _files, ...proposal } = body as Record<string, unknown>
          body = proposal
        }
      }
      try {
        const response = await client.raw(`/v1/${route}`, {
          method: req.method,
          headers: {
            authorization,
            accept: 'application/json',
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(12_000),
        })
        reply.header('cache-control', 'no-store').type('application/json').code(response.status)
        return response.body ? reply.send(Readable.fromWeb(response.body as ReadableStream)) : reply.send()
      } catch {
        return send(reply, unavailable)
      }
    },
  })
}

function registerMemoryMcp(app: FastifyInstance, clientSource: ClientSource, tokens?: string) {
  if (!clientSource || !tokens) return
  app.route({
    method: ['GET', 'POST', 'DELETE'],
    url: '/memory/mcp',
    bodyLimit,
    handler: async (req, reply) => {
      const client = resolveClient(clientSource)
      if (!client) return send(reply, unavailable)
      if (!client.agentCredentialAllowed(req.headers.authorization, tokens))
        return send(reply, failed(401, 'memory_agent_unauthorized'))
      const controller = new AbortController()
      const abort = () => controller.abort()
      reply.raw.once('close', abort)
      try {
        const headers: Record<string, string> = {}
        for (const name of [
          'authorization',
          'accept',
          'content-type',
          'mcp-session-id',
          'mcp-protocol-version',
          'last-event-id',
        ]) {
          const value = req.headers[name]
          if (typeof value === 'string') headers[name] = value
        }
        const response = await client.raw('/mcp', {
          method: req.method,
          headers,
          body: req.body === undefined ? undefined : JSON.stringify(req.body),
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
        })
        for (const name of ['content-type', 'mcp-session-id', 'mcp-protocol-version', 'www-authenticate']) {
          const value = response.headers.get(name)
          if (value) reply.header(name, value)
        }
        reply.header('cache-control', 'no-store').code(response.status)
        return response.body ? reply.send(Readable.fromWeb(response.body as ReadableStream)) : reply.send()
      } catch {
        return send(reply, unavailable)
      }
    },
  })
}
