import crypto from 'node:crypto'
import { Readable } from 'node:stream'
import type { ReadableStream } from 'node:stream/web'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { MemoryClient } from '../memory/client.js'
import { lessonLookupTimeoutMs, lessonQuery } from '../memory/lessons.js'
import { memoryProvider, memoryRunnerId, workspacePath } from '../memory/scope.js'
import { MemorySettingsError, type MemorySettings } from '../memory/settings.js'
import { validateSignal } from '../memory/signal.js'

export type MemoryRouteReply = { status: number; body: unknown }
export type MemoryClientSource = MemoryClient | (() => MemoryClient | undefined) | undefined

export const MEMORY_BODY_LIMIT = 64 * 1024
export const memoryOk = (body: unknown): MemoryRouteReply => ({ status: 200, body })
export const memoryUnavailable: MemoryRouteReply = { status: 503, body: { error: 'memory_runtime_unavailable' } }
export const memoryValid = (value: unknown, check: RegExp): value is string =>
  typeof value === 'string' && check.test(value)
export const memoryFailed = (status: number, error: string): MemoryRouteReply => ({ status, body: { error } })
export const memorySend = (reply: FastifyReply, result: MemoryRouteReply) =>
  reply.header('cache-control', 'no-store').code(result.status).send(result.body)

export function resolveMemoryClient(source: MemoryClientSource) {
  return typeof source === 'function' ? source() : source
}

export function memorySettingsFailure(error: unknown) {
  if (error instanceof MemorySettingsError) return memoryFailed(error.statusCode, error.message)
  return memoryUnavailable
}

export function runnerMemoryAuth(req: FastifyRequest, credentialHash: (runner: string) => string | undefined) {
  const runner = req.headers['x-runner-id']
  const header = req.headers.authorization
  if (
    !memoryValid(runner, memoryRunnerId) ||
    !header?.startsWith('Bearer ') ||
    header.length < 39 ||
    header.length > 520
  )
    return
  const expected = credentialHash(runner)
  if (!expected) return
  const supplied = crypto.createHash('sha256').update(header.slice(7)).digest()
  if (crypto.timingSafeEqual(supplied, Buffer.from(expected, 'hex'))) return runner
}

export function registerRunnerMemory(
  app: FastifyInstance,
  clientSource: MemoryClientSource,
  credentialHash: (runner: string) => string | undefined,
  canRecallLessons?: (runner: string) => boolean,
  options?: { settings: MemorySettings; canUseWorkbench?: (runner: string) => boolean },
) {
  const settings = options?.settings
  if (settings) {
    app.get('/runner/memory/preferences', (req, reply) => {
      const runner = runnerMemoryAuth(req, credentialHash)
      if (!runner) return memorySend(reply, memoryFailed(401, 'invalid_runner_credentials'))
      return memorySend(
        reply,
        memoryOk({ enabled: settings.enabled() ? (settings.preference(runner) ?? null) : false }),
      )
    })
  }
  app.post('/runner/memory/directories', { bodyLimit: 4_096 }, async (req, reply) => {
    const runner = runnerMemoryAuth(req, credentialHash)
    if (!runner || options?.canUseWorkbench?.(runner) === false)
      return memorySend(reply, memoryFailed(401, 'invalid_runner_credentials'))
    const operation = settings?.operationSignal()
    if (settings && !operation) return memorySend(reply, memoryFailed(409, 'memory_disabled'))
    const body = req.body as { provider?: unknown; cwd?: unknown } | undefined
    const provider = body?.provider
    const cwd = workspacePath(body?.cwd)
    if (!memoryValid(provider, memoryProvider) || !cwd)
      return memorySend(reply, memoryFailed(400, 'memory_directory_invalid'))
    const client = resolveMemoryClient(clientSource)
    if (!client) return memorySend(reply, memoryUnavailable)
    const timeout = AbortSignal.timeout(4_000)
    const result = await client.directoryTarget(
      runner,
      provider,
      cwd,
      operation ? AbortSignal.any([operation, timeout]) : timeout,
      settings?.preference(runner) !== false,
    )
    if (operation?.aborted) return memorySend(reply, memoryFailed(409, 'memory_disabled'))
    if (result.status !== 200 && result.status !== 404) return memorySend(reply, memoryUnavailable)
    return memorySend(reply, memoryOk({ enabled: result.target?.enabled === true }))
  })
  app.post('/runner/memory', { bodyLimit: 4_096 }, async (req, reply) => {
    const runner = runnerMemoryAuth(req, credentialHash)
    if (!runner) return memorySend(reply, memoryFailed(401, 'invalid_runner_credentials'))
    const operation = settings?.operationSignal()
    if (settings && !operation) return memorySend(reply, memoryFailed(503, 'memory_disabled'))
    const client = resolveMemoryClient(clientSource)
    if (!client) return memorySend(reply, memoryUnavailable)
    const signal = validateSignal(req.body)
    if (!signal) return memorySend(reply, memoryFailed(400, 'memory_signal_invalid'))
    const result = operation
      ? await client.ingest(
          runner,
          signal,
          settings?.preference(runner) !== false,
          AbortSignal.any([operation, AbortSignal.timeout(8_000)]),
        )
      : await client.ingest(runner, signal)
    if (result === 'accepted') return memorySend(reply, memoryOk({ accepted: true }))
    if (result === 'unbound') return memorySend(reply, memoryFailed(412, 'memory_project_unbound'))
    if (result === 'rejected') return memorySend(reply, memoryFailed(422, 'memory_signal_rejected'))
    return memorySend(reply, memoryUnavailable)
  })
  app.post('/runner/memory/lessons', { bodyLimit: 4_096 }, async (req, reply) => {
    const runner = runnerMemoryAuth(req, credentialHash)
    if (!runner || options?.canUseWorkbench?.(runner) === false)
      return memorySend(reply, memoryFailed(401, 'invalid_runner_credentials'))
    const operation = settings?.operationSignal()
    if (settings && !operation) return memorySend(reply, memoryOk({ items: [] }))
    const client = resolveMemoryClient(clientSource)
    if (!client) return memorySend(reply, memoryUnavailable)
    const query = lessonQuery(req.body)
    if (!query) return memorySend(reply, memoryFailed(400, 'memory_lesson_query_invalid'))
    const preference = settings?.preference(runner)
    const legacyEnabled = preference ?? canRecallLessons?.(runner) ?? false
    const timeout = AbortSignal.timeout(lessonLookupTimeoutMs)
    const requestSignal = operation ? AbortSignal.any([operation, timeout]) : timeout
    const items = legacyEnabled
      ? await client.kickoffLessons(runner, query, requestSignal)
      : await client.kickoffLessons(runner, query, requestSignal, false)
    if (operation?.aborted) return memorySend(reply, memoryOk({ items: [] }))
    if (items === undefined) return memorySend(reply, memoryFailed(404, 'memory_endpoint_not_found'))
    return memorySend(reply, memoryOk({ items }))
  })
}

export function registerMemoryAgentProxy(app: FastifyInstance, clientSource: MemoryClientSource, tokens?: string) {
  if (!clientSource || !tokens) return
  app.route<{ Params: { '*': string } }>({
    method: ['GET', 'POST'],
    url: '/memory/agent/v1/*',
    bodyLimit: MEMORY_BODY_LIMIT,
    handler: async (req, reply) => {
      const client = resolveMemoryClient(clientSource)
      if (!client) return memorySend(reply, memoryUnavailable)
      const authorization = req.headers.authorization
      if (!authorization || !client.agentCredentialAllowed(authorization, tokens))
        return memorySend(reply, memoryFailed(401, 'memory_agent_unauthorized'))
      const route = req.params['*']
      if (
        req.url.includes('?') ||
        !(req.method === 'GET'
          ? /^(?:profile|memories\/[a-zA-Z0-9_:.@-]{1,160})$/.test(route)
          : /^(?:search|context|memories|feedback|jobs|skills\/candidates)$/.test(route))
      )
        return memorySend(reply, memoryFailed(404, 'memory_endpoint_not_found'))
      if (route === 'jobs' && (req.body as { type?: unknown } | undefined)?.type !== 'reflect')
        return memorySend(reply, memoryFailed(403, 'memory_job_not_allowed'))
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
        return memorySend(reply, memoryUnavailable)
      }
    },
  })
}

export function registerMemoryMcp(app: FastifyInstance, clientSource: MemoryClientSource, tokens?: string) {
  if (!clientSource || !tokens) return
  app.route({
    method: ['GET', 'POST', 'DELETE'],
    url: '/memory/mcp',
    bodyLimit: MEMORY_BODY_LIMIT,
    handler: async (req, reply) => {
      const client = resolveMemoryClient(clientSource)
      if (!client) return memorySend(reply, memoryUnavailable)
      if (!client.agentCredentialAllowed(req.headers.authorization, tokens))
        return memorySend(reply, memoryFailed(401, 'memory_agent_unauthorized'))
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
        return memorySend(reply, memoryUnavailable)
      }
    },
  })
}
