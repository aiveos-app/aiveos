import crypto from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import type { MemoryBinding, MemoryDirectory, MemorySignal } from '@aiveos/protocol'
import { parseHubUrl } from '../distributed/bridge.js'
import { lessonExcerpts, type LessonLookup, type LessonQuery } from './lessons.js'
import { signalKey, signalTitle } from './signal.js'

type ApiResult<T> = { status: number; body: T }
type Identity = { provider: string; runner: string; session: string }
const maxResponseBytes = 1024 * 1024

export class MemoryClient {
  private endpoint: URL

  constructor(
    endpoint: string,
    private token: string,
  ) {
    this.endpoint = new URL(endpoint)
    if (
      !['http:', 'https:'].includes(this.endpoint.protocol) ||
      this.endpoint.pathname !== '/' ||
      this.endpoint.username ||
      this.endpoint.password ||
      this.endpoint.search ||
      this.endpoint.hash ||
      token.length < 32
    )
      throw new Error('memory_configuration_invalid')
  }

  static fromEnv(env = process.env): MemoryClient | undefined {
    if (!env.AIVEOS_MEMORY_URL && !env.AIVEOS_MEMORY_TOKEN) return
    const client = new MemoryClient(env.AIVEOS_MEMORY_URL ?? 'http://127.0.0.1:24810', env.AIVEOS_MEMORY_TOKEN ?? '')
    // A managed Runtime Pack listens on the Hub host.
    if (env.AIVEOS_MEMORY_BIN?.trim() && !['127.0.0.1', '[::1]', 'localhost'].includes(client.endpoint.hostname))
      throw new Error('memory_configuration_invalid')
    return client
  }

  async raw(path: string, options: RequestInit) {
    return fetch(new URL(path, this.endpoint), { ...options, redirect: 'error' })
  }

  async call<T>(
    method: string,
    route: string,
    body?: unknown,
    identity?: Identity,
    signal = AbortSignal.timeout(4_000),
  ): Promise<ApiResult<T>> {
    const headers: Record<string, string> = { authorization: `Bearer ${this.token}` }
    if (body !== undefined) headers['content-type'] = 'application/json'
    if (identity) {
      headers['x-aivememory-runner'] = identity.runner
      headers['x-aivememory-provider'] = identity.provider
      headers['x-aivememory-session'] = identity.session
    }
    try {
      const result = await this.raw(route, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
      })
      const reader = result.body?.getReader()
      const chunks: Buffer[] = []
      let total = 0
      if (reader) {
        while (true) {
          const part = await reader.read()
          if (part.done) break
          total += part.value.byteLength
          if (total > maxResponseBytes) {
            void reader.cancel().catch(() => undefined)
            throw new Error('memory_response_limit')
          }
          chunks.push(Buffer.from(part.value))
        }
      }
      return {
        status: result.status,
        body: total ? (JSON.parse(Buffer.concat(chunks, total).toString('utf8')) as T) : (null as T),
      }
    } catch {
      return { status: 503, body: { error: 'memory_runtime_unavailable' } as T }
    }
  }

  async binding(runner: string, provider: string, cwd: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ runner_id: runner, provider_id: provider, cwd })
    const result = await this.call<{ items?: MemoryBinding[] }>(
      'GET',
      `/v1/project-bindings?${query.toString()}`,
      undefined,
      undefined,
      signal,
    )
    return {
      status: result.status,
      value: result.body?.items?.find(
        (item) => item.confirmed && item.cwd === cwd && item.runner_id === runner && item.provider_id === provider,
      ),
    }
  }

  discoverDirectory(runner: string, provider: string, cwd: string, signal?: AbortSignal) {
    return this.call<MemoryDirectory>(
      'POST',
      '/v1/project-directories/discover',
      { runner_id: runner, provider_id: provider, cwd },
      undefined,
      signal,
    )
  }

  async directoryTarget(runner: string, provider: string, cwd: string, signal?: AbortSignal, legacyEnabled = true) {
    const result = await this.discoverDirectory(runner, provider, cwd, signal)
    if (result.status === 404) {
      if (!legacyEnabled) return { status: 404 }
      const { status, value } = await this.binding(runner, provider, cwd, signal)
      return {
        status,
        target: value ? { project_id: value.project_id, enabled: true, directory_id: undefined } : undefined,
      }
    }
    const directory = result.status === 200 ? result.body : undefined
    return {
      status: result.status,
      target: directory && { project_id: directory.project_id, enabled: directory.enabled, directory_id: directory.id },
    }
  }

  async kickoffLessons(
    runner: string,
    { provider, cwd, query, applicability }: LessonQuery,
    signal: AbortSignal,
    legacyEnabled = true,
  ) {
    const { status, target } = await this.directoryTarget(runner, provider, cwd, signal, legacyEnabled)
    if (status === 404 && !legacyEnabled) return undefined
    if (status !== 200 || !target?.enabled) return []
    const result = await this.call(
      'POST',
      '/v1/lessons/context',
      {
        project_id: target.project_id,
        query,
        ...(applicability ? { applicability } : {}),
        ...(target.directory_id ? { directory_id: target.directory_id, runner_id: runner, provider_id: provider } : {}),
      },
      undefined,
      signal,
    )
    return result.status === 200 ? lessonExcerpts(result.body) : []
  }

  async ingest(runner: string, signal: MemorySignal, legacyEnabled = true, operation?: AbortSignal) {
    const { status, target } = await this.directoryTarget(runner, signal.provider, signal.cwd, operation, legacyEnabled)
    if (status !== 200 || operation?.aborted) return 'retry' as const
    if (!target) return 'unbound' as const
    if (!target.enabled) return 'rejected' as const
    const key = signalKey(signal, runner)
    const source = `aiveos://runner/${[runner, signal.provider, signal.session].map(encodeURIComponent).join('/')}`
    const direct = `${source}/${[signal.turn, signal.item].map(encodeURIComponent).join('/')}`
    const event = {
      scope: { kind: 'project', project_id: target.project_id },
      ...(target.directory_id ? { directory_id: target.directory_id } : {}),
      key,
      turn_id: signal.turn,
      item_id: signal.item,
      kind: signal.kind,
      title: signalTitle(signal.kind),
      summary: signal.summary,
      ...(signal.environment ? { environment: signal.environment } : {}),
      reference: direct.length <= 512 ? direct : `${source}#${key}`,
      ...(signal.exitCode === undefined ? {} : { exit_code: signal.exitCode }),
    }
    const identity = { runner, provider: signal.provider, session: signal.session }
    const result = await this.call<{ error?: { message?: string } }>(
      'POST',
      '/v1/events',
      {
        ...event,
        ...(signal.occurredAt === undefined ? {} : { occurred_at: new Date(signal.occurredAt).toISOString() }),
        ...(signal.historical ? { historical: true } : {}),
        ...(signal.operation ? { operation: signal.operation } : {}),
        ...(signal.exactTestCommand ? { exact_test_command: signal.exactTestCommand } : {}),
        ...(signal.lessonReferences
          ? {
              lesson_references: signal.lessonReferences.map(({ memoryId, version }) => ({
                memory_id: memoryId,
                version,
              })),
            }
          : {}),
      },
      identity,
      operation,
    )
    // Older AiveMemory instances use strict JSON decoding. Keep ordinary capture working during rolling upgrades.
    if (
      result.status === 400 &&
      result.body?.error?.message?.includes('malformed JSON body') &&
      signal.kind !== 'lesson_recall' &&
      (signal.occurredAt !== undefined || signal.historical || signal.exactTestCommand || signal.operation)
    ) {
      const legacy = await this.call('POST', '/v1/events', event, identity, operation)
      if (target.directory_id && legacy.status === 404) return 'rejected' as const
      return outcome(legacy.status)
    }
    // A directory policy can change between discovery and the event transaction.
    if (target.directory_id && result.status === 404) return 'rejected' as const
    return outcome(result.status)
  }

  agentCredentialAllowed(value: string | undefined, configured: string | undefined) {
    if (!value?.startsWith('Bearer ') || !configured) return false
    const token = value.slice(7)
    if (token.length < 32 || token.length > 512) return false
    const hash = (value: string) => crypto.createHash('sha256').update(value).digest()
    const supplied = hash(token)
    if (crypto.timingSafeEqual(supplied, hash(this.token))) return false
    return configured.split(',').some((candidate) => crypto.timingSafeEqual(supplied, hash(candidate.trim())))
  }
}

function outcome(status: number) {
  if (status >= 200 && status < 300) return 'accepted' as const
  if (status === 412) return 'unbound' as const
  if ([400, 403, 409, 413, 422].includes(status)) return 'rejected' as const
  return 'retry' as const
}

export function hubDelivery(address: string, runner: string, token: string, ca?: Buffer) {
  const url = runnerMemoryUrl(address, '/runner/memory')
  const transport = url.protocol === 'https:' ? https : http
  return (signal: MemorySignal) =>
    new Promise<ReturnType<typeof outcome>>((resolve) => {
      const body = JSON.stringify(signal)
      const req = transport.request(
        url,
        {
          method: 'POST',
          ca,
          headers: {
            authorization: `Bearer ${token}`,
            'x-runner-id': runner,
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(body),
          },
          signal: AbortSignal.timeout(8_500),
        },
        (response) => {
          response.resume()
          resolve(outcome(response.statusCode ?? 503))
        },
      )
      req.on('error', () => resolve('retry'))
      req.end(body)
    })
}

function runnerMemoryUrl(address: string, path: string) {
  const url = parseHubUrl(address)
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:'
  url.pathname = path
  url.search = ''
  url.hash = ''
  return url
}

export function hubDirectoryDiscovery(address: string, runner: string, token: string, ca?: Buffer) {
  const url = runnerMemoryUrl(address, '/runner/memory/directories')
  const transport = url.protocol === 'https:' ? https : http
  return (provider: string, cwd: string, signal: AbortSignal) =>
    new Promise<boolean | undefined>((resolve) => {
      const body = JSON.stringify({ provider, cwd })
      const request = transport.request(
        url,
        {
          method: 'POST',
          ca,
          signal,
          headers: {
            authorization: `Bearer ${token}`,
            'x-runner-id': runner,
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(body),
          },
        },
        (response) => {
          if (response.statusCode !== 200) {
            response.destroy()
            resolve([401, 403, 409].includes(response.statusCode ?? 0) ? false : undefined)
            return
          }
          response.setEncoding('utf8')
          let payload = ''
          response.on('data', (part: string) => {
            payload += part
            if (payload.length > 1024) {
              resolve(undefined)
              response.destroy()
            }
          })
          response.on('end', () => {
            try {
              const result = JSON.parse(payload) as { enabled?: unknown }
              resolve(typeof result?.enabled === 'boolean' ? result.enabled : undefined)
            } catch {
              resolve(undefined)
            }
          })
          response.on('error', () => resolve(undefined))
          response.on('close', () => resolve(undefined))
        },
      )
      request.on('error', () => resolve(undefined))
      request.end(body)
    })
}

export function hubLessonLookup(address: string, runner: string, token: string, ca?: Buffer): LessonLookup {
  const url = runnerMemoryUrl(address, '/runner/memory/lessons')
  const transport = url.protocol === 'https:' ? https : http
  return (query, signal) =>
    new Promise((resolve) => {
      const body = JSON.stringify(query)
      const request = transport.request(
        url,
        {
          method: 'POST',
          ca,
          signal,
          headers: {
            authorization: `Bearer ${token}`,
            'x-runner-id': runner,
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(body),
          },
        },
        (response) => {
          if (response.statusCode !== 200) {
            response.destroy()
            resolve([])
            return
          }
          const chunks: Buffer[] = []
          let length = 0
          response.on('data', (part: Buffer) => {
            length += part.byteLength
            if (length > 4_096) {
              response.destroy()
              resolve([])
            } else chunks.push(part)
          })
          response.on('end', () => {
            try {
              resolve(lessonExcerpts(JSON.parse(Buffer.concat(chunks, length).toString('utf8'))))
            } catch {
              resolve([])
            }
          })
          response.on('error', () => resolve([]))
          response.on('close', () => resolve([]))
        },
      )
      request.on('error', () => resolve([]))
      request.end(body)
    })
}
