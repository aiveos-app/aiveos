import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { AgentEvent, AgentInput } from '@aiveos/protocol'
import Fastify from 'fastify'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { Config } from '../config.js'
import type { AgentProvider } from '../providers/types.js'
import type { MemoryClient } from './client.js'
import { fetchRunnerMemoryPreference, pollRunnerMemoryPreference } from './runnerPreferences.js'
import { createLessonRecall, createMemoryPreference, createMemorySource } from './runtime.js'

const runner = 'runner-test'
const cwd = '/project/test'
const externalCwd = '/project/existing'
const reference = { id: 'memory-test', revision: 1, title: 'Project build', summary: 'Use the regular build command' }
const input: AgentInput[] = [{ type: 'text', text: 'Check the build' }]
const turn = { threadId: 'test-session', turnId: 'first-turn' }

afterEach(() => vi.unstubAllEnvs())

describe('web memory preferences on the Runner', () => {
  test('discovers ordinary sessions and applies per-directory policy to persisted signals and recall', async () => {
    vi.stubEnv('AIVEOS_MEMORY_COLLECT', '0')
    vi.stubEnv('AIVEOS_MEMORY_INJECT_LESSONS', '0')
    const stateDir = await mkdtemp(path.join(os.tmpdir(), 'aiveos-memory-runtime-'))
    const app = Fastify()
    const providers = new Set<(event: AgentEvent) => void>()
    const startTurn = vi.fn(async () => ({ turnId: turn.turnId }))
    const provider = {
      id: 'codex',
      supportsLessonContext: true,
      subscribe(listener: (event: AgentEvent) => void) {
        providers.add(listener)
        return () => providers.delete(listener)
      },
      getSession: async (id: string) => ({ cwd: id === 'external-session' ? externalCwd : cwd }),
      startTurn,
    } as unknown as AgentProvider
    let online = true
    const ingest = vi.fn(async () => (online ? 'accepted' : 'retry'))
    let enabled = true
    const directoryTarget = vi.fn(async () => (online ? { status: 200, target: { enabled } } : { status: 503 }))
    const kickoffLessons = vi.fn(async () => (enabled ? [reference] : []))
    const client = { ingest, kickoffLessons, directoryTarget } as unknown as MemoryClient
    let attached: MemoryClient | undefined
    let operation: AbortController | undefined
    const operationSignal = () => operation?.signal
    const preference = createMemoryPreference(app, () => false)
    const source = createMemorySource(
      app,
      { stateDir } as Config,
      [provider],
      runner,
      () => attached,
      preference,
      operationSignal,
    )
    const recall = createLessonRecall(runner, () => attached, preference, source.discoverDirectory, operationSignal)
    const emitExperience = (turnId: string) => {
      for (const listener of providers) {
        listener({
          ...turn,
          turnId,
          kind: 'item.completed',
          item: { kind: 'message', id: 'correction', role: 'user', text: 'Decision: use the regular test command' },
        })
        listener({ ...turn, turnId, kind: 'turn.completed', status: 'completed' })
      }
    }
    const start = async (id: string) => {
      recall?.register(provider, { id, cwd }, cwd)
      await recall?.startTurn(provider, id, input, {})
    }
    try {
      expect(source.collectionEnabled()).toBe(false)
      expect(source.recallEnabled()).toBe(false)
      emitExperience('before-connection')
      await start('unconfigured-session')
      expect(ingest).not.toHaveBeenCalled()
      expect(kickoffLessons).not.toHaveBeenCalled()

      attached = client
      expect(source.collectionEnabled()).toBe(false)
      expect(source.recallEnabled()).toBe(false)
      emitExperience('master-disabled-turn')
      await start('master-disabled-session')
      expect(directoryTarget).not.toHaveBeenCalled()
      expect(ingest).not.toHaveBeenCalled()
      expect(kickoffLessons).not.toHaveBeenCalled()
      expect(startTurn).toHaveBeenLastCalledWith('master-disabled-session', input, {})

      operation = new AbortController()
      expect(source.collectionEnabled()).toBe(true)
      expect(source.recallEnabled()).toBe(true)
      // Merely creating a session should register the directory even without a query or a signal.
      recall?.register(provider, { id: 'new-session', cwd }, cwd)
      await vi.waitFor(() => expect(directoryTarget).toHaveBeenCalledOnce())
      expect(directoryTarget).toHaveBeenLastCalledWith(runner, 'codex', cwd, expect.any(AbortSignal), false)
      for (const listener of providers) listener({ ...turn, threadId: 'external-session', kind: 'turn.started' })
      await vi.waitFor(() =>
        expect(directoryTarget).toHaveBeenLastCalledWith(runner, 'codex', externalCwd, expect.any(AbortSignal), false),
      )
      emitExperience('enabled-turn')
      await start('enabled-session')
      expect(kickoffLessons).toHaveBeenCalledOnce()
      expect(startTurn).toHaveBeenLastCalledWith(
        'enabled-session',
        input,
        expect.objectContaining({ lessonContext: expect.stringContaining(reference.summary) }),
      )
      await vi.waitFor(() => expect(ingest).toHaveBeenCalledTimes(2))
      expect(ingest).toHaveBeenCalledWith(
        runner,
        expect.objectContaining({ turn: 'enabled-turn' }),
        false,
        expect.any(AbortSignal),
      )

      assert(source.outbox)
      online = false
      emitExperience('offline-turn')
      await vi.waitFor(() => expect(source.outbox?.status().queued).toBe(2))
      online = true
      await vi.waitFor(() => expect(source.outbox?.status().queued).toBe(0), { timeout: 3_000 })
      const callsBeforePause = ingest.mock.calls.length
      enabled = false
      source.invalidateDirectory?.('codex', cwd)
      const checksBeforePause = directoryTarget.mock.calls.length
      const enqueue = vi.spyOn(source.outbox, 'enqueue')
      emitExperience('paused-turn')
      await start('paused-session')
      await vi.waitFor(() => expect(directoryTarget.mock.calls.length).toBeGreaterThan(checksBeforePause))
      expect(ingest).toHaveBeenCalledTimes(callsBeforePause)
      expect(enqueue).not.toHaveBeenCalled()
      expect(kickoffLessons).toHaveBeenCalledTimes(2)
      expect(startTurn).toHaveBeenLastCalledWith('paused-session', input, {})

      let finishLookup!: (items: (typeof reference)[]) => void
      const lookup = new Promise<(typeof reference)[]>((resolve) => {
        finishLookup = resolve
      })
      kickoffLessons.mockImplementationOnce(() => lookup)
      const pendingTurn = start('ending-operation')
      await vi.waitFor(() => expect(kickoffLessons).toHaveBeenCalledTimes(3))
      operation.abort()
      operation = new AbortController()
      finishLookup([reference])
      await pendingTurn
      expect(startTurn).toHaveBeenLastCalledWith('ending-operation', input, {})
    } finally {
      await app.close()
      await rm(stateDir, { recursive: true, force: true })
    }
  })

  test('passes independent collection and recall preferences to the legacy Runtime fallback', async () => {
    vi.stubEnv('AIVEOS_MEMORY_COLLECT', '1')
    vi.stubEnv('AIVEOS_MEMORY_INJECT_LESSONS', '0')
    const app = Fastify()
    const stateDir = await mkdtemp(path.join(os.tmpdir(), 'aiveos-memory-runtime-'))
    let setting: boolean | undefined
    const directoryTarget = vi.fn(async () => ({ status: 200, target: { enabled: false } }))
    const kickoffLessons = vi.fn(async () => [])
    const client = { directoryTarget, kickoffLessons } as unknown as MemoryClient
    const preference = () => setting
    const source = createMemorySource(app, { stateDir } as Config, [], runner, client, preference)
    const recall = createLessonRecall(runner, client, preference, source.discoverDirectory)
    const provider = { id: 'codex', supportsLessonContext: true, startTurn: vi.fn(async () => ({ turnId: 'turn-1' })) }
    const query = expect.objectContaining({ provider: 'codex', cwd })
    try {
      recall?.register(provider, { id: 'first-session', cwd }, cwd)
      await recall?.startTurn(provider, 'first-session', input, {})
      expect(directoryTarget).toHaveBeenCalledWith(runner, 'codex', cwd, expect.any(AbortSignal), true)
      expect(kickoffLessons).toHaveBeenLastCalledWith(runner, query, expect.any(AbortSignal), false)
      setting = false
      source.discoverDirectory?.('codex', '/another-path')
      expect(directoryTarget).toHaveBeenLastCalledWith(runner, 'codex', '/another-path', expect.any(AbortSignal), false)
    } finally {
      await app.close()
      await rm(stateDir, { recursive: true, force: true })
    }
  })

  test('uses the existing Runner credential and distinguishes defaults from temporary failures', async () => {
    const app = Fastify()
    const token = 'runner-test-credential'
    let status = 200
    let enabled: boolean | null = false
    app.get('/runner/memory/preferences', async (request, reply) => {
      if (request.headers.authorization !== `Bearer ${token}` || request.headers['x-runner-id'] !== runner) {
        return reply.code(401).send()
      }
      return reply.code(status).send({ enabled })
    })
    try {
      const address = await app.listen({ host: '127.0.0.1', port: 0 })
      const uplink = { hubUrl: address.replace(/^http:/, 'ws:'), runnerId: runner, token }
      const fetch = () => fetchRunnerMemoryPreference(uplink, AbortSignal.timeout(1_000))
      expect(await fetch()).toBe(false)
      enabled = true
      expect(await fetch()).toBe(true)
      enabled = null
      expect(await fetch()).toBeNull()
      status = 404
      expect(await fetch()).toBeNull()
      status = 503
      expect(await fetch()).toBeUndefined()
      status = 200
      expect(await fetchRunnerMemoryPreference({ ...uplink, token: 'invalid' }, AbortSignal.timeout(1_000))).toBe(false)
    } finally {
      await app.close()
    }
  })

  test('holds collection and recall at Runner startup until the Hub confirms its setting', async () => {
    const hub = Fastify()
    const app = Fastify()
    let respond!: (preference: { enabled: boolean | null }) => void
    const pending = new Promise<{ enabled: boolean | null }>((resolve) => {
      respond = resolve
    })
    const requested = vi.fn()
    hub.get('/runner/memory/preferences', async () => {
      requested()
      return pending
    })
    try {
      const address = await hub.listen({ host: '127.0.0.1', port: 0 })
      const preference = pollRunnerMemoryPreference(app, {
        hubUrl: address.replace(/^http:/, 'ws:'),
        runnerId: runner,
        token: 'runner-test-credential',
      })
      expect(preference()).toBe(false)
      await app.ready()
      await vi.waitFor(() => expect(requested).toHaveBeenCalledOnce())
      expect(preference()).toBe(false)
      respond({ enabled: null })
      await vi.waitFor(() => expect(preference()).toBeUndefined())
    } finally {
      respond({ enabled: false })
      await app.close()
      await hub.close()
    }
  })
})
