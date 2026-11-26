import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import cookie from '@fastify/cookie'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentProfilesResponse } from '@aiveos/protocol'
import type { Config } from '../config.js'
import { AgentProfileStore } from '../agents/profiles.js'
import { registerAgentProfileRoutes } from './agentProfiles.js'
import { NativeAgentConfigStore } from '../agents/nativeConfig.js'

const dirs: string[] = []
const apps: FastifyInstance[] = []

async function build(authDisabled = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-profile-route-'))
  dirs.push(dir)
  const app = Fastify()
  apps.push(app)
  await app.register(cookie)
  registerAgentProfileRoutes(
    app,
    { authDisabled, secret: 'test' } as Config,
    new AgentProfileStore(dir),
    undefined,
    new NativeAgentConfigStore(dir, { home: dir, env: {} }),
  )
  return app
}

afterEach(async () => {
  vi.unstubAllGlobals()
  await Promise.all(apps.splice(0).map((app) => app.close()))
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('runner profile API', () => {
  it('reads and edits existing native settings through the authenticated API', async () => {
    const app = await build()
    const dir = dirs.at(-1) ?? ''
    fs.mkdirSync(path.join(dir, '.claude'))
    fs.writeFileSync(
      path.join(dir, '.claude/settings.json'),
      '{"env":{"ANTHROPIC_AUTH_TOKEN":"native-secret","ANTHROPIC_BASE_URL":"https://current.example.test"},"theme":"dark"}',
    )
    const read = await app.inject('/api/agent-profiles')
    const native = read.json<AgentProfilesResponse>().native?.claude
    expect(native).toMatchObject({ baseUrl: 'https://current.example.test', hasApiKey: true, active: true })
    expect(read.body).not.toContain('native-secret')
    const updated = await app.inject({
      method: 'PATCH',
      url: '/api/agent-profiles/claude/native',
      payload: { revision: native?.revision, name: '阿里云', baseUrl: 'https://updated.example.test' },
    })
    expect(updated.statusCode).toBe(200)
    expect(updated.json<AgentProfilesResponse>().native?.claude).toMatchObject({
      name: '阿里云',
      baseUrl: 'https://updated.example.test',
    })
    expect(updated.body).not.toContain('native-secret')
    expect(JSON.parse(fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8'))).toMatchObject({
      theme: 'dark',
      env: { ANTHROPIC_AUTH_TOKEN: 'native-secret' },
    })
  })

  it('requires authentication for reads and writes', async () => {
    const app = await build(false)
    for (const method of ['GET', 'POST', 'PATCH', 'DELETE'] as const) {
      const url = method === 'GET' ? '/api/agent-profiles' : '/api/agent-profiles/codex/profile-0123456789abcdef'
      const res = await app.inject({ method, url: method === 'POST' ? '/api/agent-profiles/codex' : url })
      expect(res.statusCode).toBe(401)
      expect(res.headers['cache-control']).toBe('no-store')
    }
  })

  it('creates, edits, enables, restores and deletes without returning the secret', async () => {
    const app = await build()
    const created = await app.inject({
      method: 'POST',
      url: '/api/agent-profiles/claude',
      payload: { name: 'Gateway', apiKey: 'private-key', model: 'custom-model' },
    })
    expect(created.statusCode).toBe(201)
    expect(created.body).not.toContain('private-key')
    const id = created.json<AgentProfilesResponse>().data.claude[0]?.id
    expect(id).toBeDefined()
    const url = `/api/agent-profiles/claude/${id}`
    const edit = await app.inject({ method: 'PATCH', url, payload: { name: 'Updated' } })
    expect(edit.json<AgentProfilesResponse>().data.claude[0]).toMatchObject({ name: 'Updated', hasApiKey: true })
    const enabled = await app.inject({ method: 'POST', url: `${url}/activate` })
    expect(enabled.json<AgentProfilesResponse>().active.claude).toBe(id)
    expect((await app.inject({ method: 'DELETE', url })).statusCode).toBe(409)
    const restored = await app.inject({ method: 'POST', url: '/api/agent-profiles/claude/native/activate' })
    expect(restored.json<AgentProfilesResponse>().active.claude).toBeNull()
    const deleted = await app.inject({ method: 'DELETE', url })
    expect(deleted.json<AgentProfilesResponse>().data.claude).toEqual([])
  })

  it('returns stable validation and missing-resource errors', async () => {
    const app = await build()
    const invalid = await app.inject({ method: 'POST', url: '/api/agent-profiles/codex', payload: { name: '' } })
    expect(invalid.statusCode).toBe(400)
    expect(invalid.json()).toEqual({ error: 'invalid_agent_profile_name' })
    expect(
      (await app.inject({ method: 'POST', url: '/api/agent-profiles/unknown', payload: { name: 'x' } })).statusCode,
    ).toBe(404)
    const missing = await app.inject({ method: 'POST', url: '/api/agent-profiles/codex/missing/activate' })
    expect(missing.statusCode).toBe(404)
    expect(missing.json()).toEqual({ error: 'agent_profile_not_found' })
  })

  it('fetches and normalizes models for a saved profile without exposing its key', async () => {
    const app = await build()
    const created = await app.inject({
      method: 'POST',
      url: '/api/agent-profiles/codex',
      payload: { name: 'Gateway', baseUrl: 'https://gateway.example.test/v1', apiKey: 'private-key' },
    })
    const id = created.json<AgentProfilesResponse>().data.codex[0]?.id
    expect(id).toBeDefined()
    const fetchMock = vi.fn().mockImplementation(
      () =>
        new Response(
          JSON.stringify({
            data: [{ id: 'model-a', name: 'Model A', context_length: 200000 }, { model: 'model-b' }, { id: 'model-a' }],
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        ),
    )
    vi.stubGlobal('fetch', fetchMock)
    const result = await app.inject({ method: 'GET', url: `/api/agent-profiles/codex/${id}/models` })
    expect(result.statusCode).toBe(200)
    expect(result.json()).toEqual({
      data: [
        { id: 'model-a', displayName: 'Model A', contextWindow: 200000 },
        { id: 'model-b', displayName: 'model-b' },
      ],
    })
    expect(fetchMock).toHaveBeenCalledWith(
      'https://gateway.example.test/v1/models',
      expect.objectContaining({ headers: expect.objectContaining({ authorization: 'Bearer private-key' }) }),
    )
    expect(result.body).not.toContain('private-key')
    const unsaved = await app.inject({
      method: 'POST',
      url: '/api/agent-profiles/claude/models',
      payload: { baseUrl: 'https://gateway.example.test', apiKey: 'temporary-key' },
    })
    expect(unsaved.statusCode).toBe(200)
    expect(unsaved.json()).toEqual({
      data: [
        { id: 'model-a', displayName: 'Model A', contextWindow: 200000 },
        { id: 'model-b', displayName: 'model-b' },
      ],
    })
    expect(unsaved.body).not.toContain('temporary-key')
  })

  it('lists and paginates Gemini models from a saved Antigravity supplier', async () => {
    const app = await build()
    const created = await app.inject({
      method: 'POST',
      url: '/api/agent-profiles/antigravity',
      payload: { name: 'Gemini', baseUrl: 'https://gateway.example.test/antigravity', apiKey: 'saved-key' },
    })
    const id = created.json<AgentProfilesResponse>().data.antigravity[0]?.id
    expect(id).toBeDefined()
    const url = `/api/agent-profiles/antigravity/${id}/models`
    const firstPage = {
      models: [
        {
          name: 'models/gemini-4-neon-low',
          displayName: 'Gemini 4 Neon Low',
          inputTokenLimit: 1000000,
          supportedGenerationMethods: ['generateContent'],
        },
        { name: 'models/embedding-only', supportedGenerationMethods: ['embedContent'] },
      ],
      nextPageToken: 'page two',
    }
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json(firstPage))
      .mockResolvedValueOnce(
        Response.json({
          models: [
            { name: 'models/gemini-4-neon-low' },
            { name: 'models/gemini-4-neon-high', supportedGenerationMethods: ['streamGenerateContent'] },
          ],
        }),
      )
    vi.stubGlobal('fetch', fetchMock)
    const listed = await app.inject(url)
    expect(listed.statusCode).toBe(200)
    expect(listed.json()).toEqual({
      data: [
        { id: 'gemini-4-neon-low', displayName: 'Gemini 4 Neon Low', contextWindow: 1000000 },
        { id: 'gemini-4-neon-high', displayName: 'gemini-4-neon-high' },
      ],
    })
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'https://gateway.example.test/antigravity/v1beta/models',
      expect.objectContaining({ headers: { accept: 'application/json', 'x-goog-api-key': 'saved-key' } }),
    )
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'https://gateway.example.test/antigravity/v1beta/models?pageToken=page+two',
      expect.objectContaining({ headers: { accept: 'application/json', 'x-goog-api-key': 'saved-key' } }),
    )
    expect(listed.body).not.toContain('saved-key')
    expect(listed.headers['cache-control']).toBe('no-store')

    // Editing the connection uses the draft URL and retains an omitted saved key.
    fetchMock.mockResolvedValueOnce(Response.json({ models: [] }))
    const draft = await app.inject({ method: 'POST', url, payload: { baseUrl: 'https://other.example.test/v1beta/' } })
    expect(draft.json()).toEqual({ data: [] })
    expect(fetchMock).toHaveBeenLastCalledWith(
      'https://other.example.test/v1beta/models',
      expect.objectContaining({ headers: { accept: 'application/json', 'x-goog-api-key': 'saved-key' } }),
    )
    const stored = (await app.inject('/api/agent-profiles')).json<AgentProfilesResponse>().data.antigravity[0]
    expect(stored.baseUrl).toBe('https://gateway.example.test/antigravity')
    expect(stored.models).toEqual([])
  })

  it('fetches unsaved Antigravity models from Google when the address is empty', async () => {
    const app = await build()
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ models: [{ name: 'models/gemini-3.8-flash' }] }))
    vi.stubGlobal('fetch', fetchMock)
    const url = '/api/agent-profiles/antigravity/models'
    const listed = await app.inject({ method: 'POST', url, payload: { baseUrl: '', apiKey: 'new-key' } })
    expect(listed.json()).toEqual({ data: [{ id: 'gemini-3.8-flash', displayName: 'gemini-3.8-flash' }] })
    expect(fetchMock).toHaveBeenCalledWith(
      'https://generativelanguage.googleapis.com/v1beta/models',
      expect.objectContaining({ headers: { accept: 'application/json', 'x-goog-api-key': 'new-key' } }),
    )
    const invalid = await app.inject({ method: 'POST', url, payload: { baseUrl: 'https://example.test?key=secret' } })
    expect(invalid.json()).toEqual({ error: 'invalid_agent_profile_url' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
