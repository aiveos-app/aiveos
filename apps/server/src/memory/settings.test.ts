import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import cookie from '@fastify/cookie'
import Fastify from 'fastify'
import { describe, expect, test, vi } from 'vitest'
import { COOKIE_NAME, signSession } from '../auth/jwt.js'
import type { Config } from '../config.js'
import { registerMemoryRoutes, registerRunnerMemory } from '../routes/memory.js'
import { MemoryClient } from './client.js'
import { MemorySettings } from './settings.js'

const config = {
  authDisabled: false,
  secret: 'a'.repeat(64),
  sessionVersion: 1,
  sessionTtlMs: 60_000,
} as Config
const browser = { cookie: `${COOKIE_NAME}=${signSession(config).token}` }

async function createApp(settings: MemorySettings) {
  const app = Fastify()
  await app.register(cookie)
  registerMemoryRoutes(app, config, {
    client: settings.client,
    settings,
    runnerExists: (runner) => ['runner-a', 'runner-b'].includes(runner),
    defaultRunner: 'runner-a',
    source: async () => ({ status: 200, body: {} }),
  })
  return app
}

describe('memory web settings', () => {
  test('connects a local runtime with an admin credential, persists it, and does not return the credential', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'aiveos-memory-settings-'))
    const stub = Fastify()
    const settings = new MemorySettings(dir)
    const app = await createApp(settings)
    const adminToken = 'a'.repeat(48)
    const agentToken = 'b'.repeat(48)
    const profile = vi.fn((authorization?: string) => authorization === `Bearer ${adminToken}`)
    const status = vi.fn(() => ({ status: 'ready', database: 'ok' }))
    stub.get('/v1/profile', (req, reply) => {
      if (![adminToken, agentToken].some((token) => req.headers.authorization === `Bearer ${token}`))
        return reply.code(401).send({})
      return { admin: profile(req.headers.authorization) }
    })
    stub.get('/v1/status', status)
    try {
      const url = await stub.listen({ host: '127.0.0.1', port: 0 })
      const connect = { method: 'POST', url: '/api/memory/connect', payload: { url, token: adminToken } } as const
      expect((await app.inject('/api/memory/availability')).statusCode).toBe(401)
      expect((await app.inject({ url: '/api/memory/availability', headers: browser })).json()).toMatchObject({
        enabled: false,
        setup: true,
      })
      expect((await app.inject(connect)).statusCode).toBe(401)
      expect(
        (await app.inject({ ...connect, headers: { ...browser, origin: 'https://elsewhere.example' } })).statusCode,
      ).toBe(403)
      expect(profile).not.toHaveBeenCalled()
      expect(
        (
          await app.inject({
            ...connect,
            headers: browser,
            payload: { url: 'https://example.com/v1', token: adminToken },
          })
        ).statusCode,
      ).toBe(400)
      expect((await app.inject({ ...connect, headers: browser, payload: { url, token: agentToken } })).statusCode).toBe(
        403,
      )
      expect(status).not.toHaveBeenCalled()

      const response = await app.inject({ ...connect, headers: browser })
      expect(response.statusCode).toBe(200)
      expect(response.json()).toEqual({ enabled: true })
      expect(response.body).not.toContain(adminToken)
      expect((await app.inject({ url: '/api/memory/availability', headers: browser })).json()).toMatchObject({
        enabled: true,
        setup: false,
      })
      expect(await new MemorySettings(dir).client()?.call('GET', '/v1/status')).toMatchObject({ status: 200 })
      const master = { url: '/api/memory/enabled', headers: browser } as const
      const enable = { ...master, method: 'PATCH', payload: { enabled: true } } as const
      expect((await app.inject('/api/memory/enabled')).statusCode).toBe(401)
      expect((await app.inject(master)).json()).toEqual({ enabled: false })
      expect(
        (await app.inject({ ...enable, headers: { ...browser, origin: 'https://elsewhere.example' } })).statusCode,
      ).toBe(403)
      expect((await app.inject({ ...enable, payload: { enabled: 'true' } })).statusCode).toBe(400)
      expect((await app.inject(enable)).json()).toEqual({ enabled: true })
      expect(new MemorySettings(dir).enabled()).toBe(true)
      const operation = settings.operationSignal()
      expect(operation?.aborted).toBe(false)
      expect((await app.inject({ ...enable, payload: { enabled: false } })).json()).toEqual({ enabled: false })
      expect(operation?.aborted).toBe(true)
      expect(new MemorySettings(dir).enabled()).toBe(false)
      expect((await app.inject({ ...connect, headers: browser })).statusCode).toBe(409)
      const startupClient = {} as MemoryClient
      const restarted = new MemorySettings(dir, startupClient)
      expect(restarted.client()).toBe(startupClient)
      expect(restarted.canConnect).toBe(false)
    } finally {
      await app.close()
      await stub.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test.each(['http://aivememory:24810', 'https://memory.example.com:24810'])(
    'connects and reloads an external runtime at %s from the community setup',
    async (url) => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'aiveos-memory-settings-'))
      const app = await createApp(new MemorySettings(dir))
      const token = 'a'.repeat(48)
      const profile = { admin: true }
      const status = { status: 'ready', database: 'ok' }
      const fetchRuntime = vi.fn((target: URL) =>
        Promise.resolve(Response.json(target.pathname === '/v1/profile' ? profile : status)),
      )
      vi.stubGlobal('fetch', fetchRuntime)
      try {
        const response = await app.inject({
          method: 'POST',
          url: '/api/memory/connect',
          headers: browser,
          payload: { url, token },
        })
        expect(response.statusCode).toBe(200)
        expect(response.json()).toEqual({ enabled: true })
        expect(fetchRuntime).toHaveBeenNthCalledWith(
          1,
          new URL('/v1/profile', url),
          expect.objectContaining({ headers: { authorization: `Bearer ${token}` }, redirect: 'error' }),
        )
        expect(await new MemorySettings(dir).client()?.call('GET', '/v1/status')).toEqual({ status: 200, body: status })
      } finally {
        vi.unstubAllGlobals()
        await app.close()
        rmSync(dir, { recursive: true, force: true })
      }
    },
  )

  test('allows an external runtime from the environment while keeping managed packs local', () => {
    const env = { AIVEOS_MEMORY_URL: 'http://memory.internal:24810', AIVEOS_MEMORY_TOKEN: 'a'.repeat(48) }
    expect(MemoryClient.fromEnv(env)).toBeInstanceOf(MemoryClient)
    expect(() => MemoryClient.fromEnv({ ...env, AIVEOS_MEMORY_BIN: process.execPath })).toThrow(
      'memory_configuration_invalid',
    )
  })

  test('passes runner-specific preferences to legacy runtime ingestion and recall', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'aiveos-memory-settings-'))
    const ingest = vi.fn(async (_runner: string, _signal: unknown, legacyEnabled = true) =>
      legacyEnabled ? 'accepted' : 'retry',
    )
    const kickoffLessons = vi.fn(
      async (_runner: string, _query: unknown, _signal: AbortSignal, legacyEnabled = true) =>
        legacyEnabled ? [] : undefined,
    )
    const client = { ingest, kickoffLessons } as unknown as MemoryClient
    const settings = new MemorySettings(dir, client)
    const app = await createApp(settings)
    const tokens = { 'runner-a': 'a'.repeat(48), 'runner-b': 'b'.repeat(48) }
    const hash = (runner: string) => {
      const token = tokens[runner as keyof typeof tokens]
      return token && createHash('sha256').update(token).digest('hex')
    }
    registerRunnerMemory(app, settings.client, hash, undefined, {
      settings,
      canUseWorkbench: (runner) => runner === 'runner-a',
    })
    const signed = (runner: keyof typeof tokens) => ({
      'x-runner-id': runner,
      authorization: `Bearer ${tokens[runner]}`,
    })
    const toggle = (enabled: unknown, runner = 'runner-a') =>
      app.inject({
        method: 'PATCH',
        url: `/api/memory/preferences/${runner}`,
        headers: browser,
        payload: { enabled },
      })
    const send = (headers = signed('runner-a')) =>
      app.inject({
        method: 'POST',
        url: '/runner/memory',
        headers,
        payload: {
          provider: 'codex',
          session: 'session-a',
          turn: 'turn-a',
          item: 'item-a',
          cwd: '/project/a',
          kind: 'decision',
          summary: 'Build artifacts live under dist.',
        },
      })
    const recall = (headers = signed('runner-a')) =>
      app.inject({
        method: 'POST',
        url: '/runner/memory/lessons',
        headers,
        payload: { provider: 'codex', cwd: '/project/a', query: 'build artifacts' },
      })
    try {
      expect((await app.inject('/api/memory/preferences/runner-a')).statusCode).toBe(401)
      expect((await app.inject('/runner/memory/preferences')).statusCode).toBe(401)
      expect((await recall()).json()).toEqual({ items: [] })
      expect((await send()).statusCode).toBe(503)
      expect(ingest).not.toHaveBeenCalled()
      expect(kickoffLessons).not.toHaveBeenCalled()
      settings.setEnabled(true)
      expect((await app.inject({ url: '/runner/memory/preferences', headers: signed('runner-a') })).json()).toEqual({
        enabled: null,
      })
      expect((await toggle(true, 'unknown')).statusCode).toBe(404)
      expect((await toggle('true')).statusCode).toBe(400)
      expect((await recall()).statusCode).toBe(404)
      expect((await send()).statusCode).toBe(200)

      expect((await toggle(true)).json()).toEqual({ enabled: true })
      expect((await app.inject({ url: '/runner/memory/preferences', headers: signed('runner-b') })).json()).toEqual({
        enabled: null,
      })
      expect((await recall()).statusCode).toBe(200)
      expect(kickoffLessons).toHaveBeenLastCalledWith(
        'runner-a',
        { provider: 'codex', cwd: '/project/a', query: 'build artifacts' },
        expect.any(AbortSignal),
      )
      expect((await toggle(true, 'runner-b')).statusCode).toBe(200)
      expect((await recall(signed('runner-b'))).statusCode).toBe(401)

      expect((await toggle(false)).json()).toEqual({ enabled: false })
      expect((await send()).statusCode).toBe(503)
      expect((await recall()).statusCode).toBe(404)
      expect(ingest).toHaveBeenLastCalledWith('runner-a', expect.anything(), false, expect.any(AbortSignal))
      expect(new MemorySettings(dir, client).preference('runner-a')).toBe(false)
      expect(new MemorySettings(dir, client).preference('runner-b')).toBe(true)
    } finally {
      await app.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
