import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import cookie from '@fastify/cookie'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CodexGlobalCatalog, CodexGlobalDocument } from '@aiveos/protocol'
import type { Config } from '../config.js'
import { CodexGlobalStore } from '../agents/codexGlobal.js'
import type { AppServerRequest } from '../codex/AppServerClient.js'
import { CodexExtensions } from '../codex/extensions.js'
import { allowedPath } from '../distributed/wire.js'
import { registerCodexGlobalRoutes } from './codexGlobal.js'

let directory: string
let app: FastifyInstance
async function build(authDisabled = true, request?: AppServerRequest) {
  app = Fastify()
  await app.register(cookie)
  const store = new CodexGlobalStore({ home: directory, env: {} })
  registerCodexGlobalRoutes(
    app,
    { authDisabled, secret: 'test' } as Config,
    store,
    request && new CodexExtensions(request, [directory], store),
  )
  await app.ready()
}
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-global-route-'))
})
afterEach(async () => {
  await app.close()
  fs.rmSync(directory, { recursive: true, force: true })
})

it('requires authentication for browsing, reading, saving and creating', async () => {
  const request = vi.fn()
  await build(false, request)
  for (const [method, url] of [
    ['GET', '/api/codex/global'],
    ['GET', '/api/codex/global/document?id=x'],
    ['PUT', '/api/codex/global/document'],
    ['POST', '/api/codex/global/skills'],
    ['GET', '/api/codex/global/mcp'],
    ['PUT', '/api/codex/global/mcp'],
    ['GET', '/api/codex/global/mcp-document?name=demo'],
    ['GET', '/api/codex/global/mcp-status?name=demo'],
    ['POST', '/api/codex/global/mcp-login'],
    ['GET', '/api/codex/global/plugins?catalog=true'],
    ['PUT', '/api/codex/global/plugins'],
    ['GET', '/api/codex/global/hooks'],
    ['PUT', '/api/codex/global/hooks'],
  ] as const) {
    expect(allowedPath(url)).toBe(true)
    const response = await app.inject({ method, url })
    expect(response.statusCode).toBe(401)
    expect(response.headers['cache-control']).toBe('no-store')
  }
  expect(request).not.toHaveBeenCalled()
})

it('reads and edits the runner user global rules while returning a conflict for stale drafts', async () => {
  await build()
  const catalog = await app.inject('/api/codex/global')
  expect(catalog.headers['cache-control']).toBe('no-store')
  const id = catalog.json<CodexGlobalCatalog>().entries[0].id
  const document = (await app.inject(`/api/codex/global/document?id=${id}`)).json<CodexGlobalDocument>()
  const saved = await app.inject({
    method: 'PUT',
    url: '/api/codex/global/document',
    payload: { id, text: 'Global rules', revision: document.revision },
  })
  expect(saved.statusCode).toBe(200)
  expect(saved.json<CodexGlobalDocument>().text).toBe('Global rules')
  expect(fs.readFileSync(path.join(directory, '.codex/AGENTS.md'), 'utf8')).toBe('Global rules')
  const conflict = await app.inject({
    method: 'PUT',
    url: '/api/codex/global/document',
    payload: { id, text: 'stale', revision: document.revision },
  })
  expect(conflict.statusCode).toBe(409)
  expect(conflict.json()).toEqual({ error: 'codex_global_changed' })
  expect(conflict.headers['cache-control']).toBe('no-store')
})

it('creates a skill and makes it available for subsequent browsing and editing', async () => {
  await build()
  const created = await app.inject({
    method: 'POST',
    url: '/api/codex/global/skills',
    payload: {
      name: 'release-check',
      text: '---\nname: release-check\ndescription: Run release checks.\n---\n\nCheck versions.',
    },
  })
  expect(created.statusCode).toBe(201)
  const document = created.json<CodexGlobalDocument>()
  expect((await app.inject('/api/codex/global')).json<CodexGlobalCatalog>().entries).toContainEqual(document.entry)
  expect(
    (await app.inject(`/api/codex/global/document?id=${document.entry.id}`)).json<CodexGlobalDocument>().text,
  ).toContain('Check versions.')
  const invalid = await app.inject({
    method: 'PUT',
    url: '/api/codex/global/document',
    payload: {
      id: document.entry.id,
      text: 'invalid',
      revision: document.revision,
    },
  })
  expect(invalid.statusCode).toBe(400)
  expect(invalid.json()).toEqual({ error: 'codex_global_invalid_skill' })
})

it('rejects forged ids, unexpected files and oversized or malformed content', async () => {
  await build()
  const forged = Buffer.from(JSON.stringify(['rules', 'auth.json'])).toString('base64url')
  const forbidden = await app.inject(`/api/codex/global/document?id=${forged}`)
  expect(forbidden.statusCode).toBe(403)
  expect(forbidden.json()).toEqual({ error: 'codex_global_invalid_path' })
  const id = (await app.inject('/api/codex/global')).json<CodexGlobalCatalog>().entries[0].id
  for (const text of [undefined, null, {}, 10]) {
    const response = await app.inject({ method: 'PUT', url: '/api/codex/global/document', payload: { id, text } })
    expect(response.statusCode).toBe(400)
  }
  const large = await app.inject({
    method: 'PUT',
    url: '/api/codex/global/document',
    payload: { id, text: 'x'.repeat(512 * 1024 + 1) },
  })
  expect(large.statusCode).toBe(413)
})

it('lists MCP metadata without credentials and applies only versioned edits to the user layer', async () => {
  const user = { mcp_servers: { demo: { command: 'fixture', env: { TOKEN: 'private-fixture-value' } } } }
  const rpc = vi.fn(async (method: string) => {
    if (method === 'config/read')
      return {
        config: { mcp_servers: { ...user.mcp_servers, managed: { url: 'https://mcp.example.test' } } },
        layers: [{ name: { type: 'user' }, version: 'v1', config: user }],
      }
    if (method === 'config/batchWrite') return { status: 'ok' }
    return {}
  })
  await build(true, rpc as AppServerRequest)
  const base = '/api/codex/global/mcp'
  const list = await app.inject(base)
  expect(list.json().servers).toEqual([
    { name: 'demo', transport: 'stdio', enabled: true, editable: true },
    { name: 'managed', transport: 'http', enabled: true, editable: false },
  ])
  expect(list.body).not.toContain('private-fixture-value')
  const doc = await app.inject(base + '-document?name=demo')
  expect(doc.headers['cache-control']).toBe('no-store')
  expect(JSON.parse(doc.json().text)).toEqual(user.mcp_servers.demo)
  expect(
    (
      await app.inject({
        method: 'PUT',
        url: base,
        payload: {
          action: 'remove',
          name: 'demo',
          revision: 'stale',
        },
      })
    ).statusCode,
  ).toBe(409)
  expect(
    (
      await app.inject({
        method: 'PUT',
        url: base,
        payload: {
          action: 'remove',
          name: 'managed',
          revision: 'v1',
        },
      })
    ).statusCode,
  ).toBe(404)
  expect(rpc.mock.calls.some(([method]) => method === 'config/batchWrite')).toBe(false)
  expect(
    (
      await app.inject({
        method: 'PUT',
        url: base,
        payload: {
          action: 'toggle',
          name: 'demo',
          revision: 'v1',
          enabled: false,
        },
      })
    ).statusCode,
  ).toBe(200)
  expect(rpc).toHaveBeenCalledWith('config/batchWrite', {
    edits: [{ keyPath: 'mcp_servers."demo".enabled', value: false, mergeStrategy: 'replace' }],
    expectedVersion: 'v1',
    reloadUserConfig: true,
  })
  expect(rpc).toHaveBeenCalledWith('config/mcpServer/reload', {})
})

it('installs plugins using the marketplace reported by Codex', async () => {
  const market = path.join(directory, '.agents', 'plugins', 'marketplace.json')
  const request = vi.fn(async () => ({
    marketplaces: [
      {
        name: 'demo',
        path: market,
        plugins: [{ id: 'fixture@demo', name: 'fixture', installed: false, enabled: false }],
      },
    ],
  }))
  await build(true, request as AppServerRequest)
  const response = await app.inject({
    method: 'PUT',
    url: '/api/codex/global/plugins',
    payload: {
      action: 'install',
      id: 'fixture@demo',
      marketplacePath: 'untrusted-input',
    },
  })
  expect(response.statusCode).toBe(200)
  expect(request).toHaveBeenCalledWith('plugin/install', { pluginName: 'fixture', marketplacePath: market })
})

it('validates hook files and checks the current content hash before trusting a user hook', async () => {
  const hookFile = path.join(directory, '.codex', 'hooks.json')
  const hook = {
    key: hookFile + ':stop:0:0',
    currentHash: 'sha256:fixture',
    eventName: 'stop',
    source: 'user',
    sourcePath: hookFile,
    command: 'echo fixture',
    isManaged: false,
    enabled: true,
    trustStatus: 'untrusted',
  }
  const request = vi.fn(async (method: string) => {
    if (method === 'hooks/list') return { data: [{ hooks: [hook] }] }
    if (method === 'config/read') return { config: {}, layers: [] }
    return { status: 'ok' }
  })
  await build(true, request as AppServerRequest)
  const url = '/api/codex/global/hooks'
  const { revision } = (await app.inject(url)).json().file
  expect(
    (
      await app.inject({
        method: 'PUT',
        url,
        payload: {
          action: 'saveFile',
          revision,
          text: '{"hooks":{"Stop":[{"hooks":[{}]}]}}',
        },
      })
    ).statusCode,
  ).toBe(400)
  expect(fs.existsSync(hookFile)).toBe(false)
  const text = '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"echo fixture"}]}]}}'
  expect(
    (
      await app.inject({
        method: 'PUT',
        url,
        payload: {
          action: 'saveFile',
          revision,
          text,
        },
      })
    ).statusCode,
  ).toBe(200)
  expect(fs.readFileSync(hookFile, 'utf8')).toBe(text)
  expect(
    (
      await app.inject({
        method: 'PUT',
        url,
        payload: {
          action: 'trust',
          key: hook.key,
          hash: 'stale',
        },
      })
    ).statusCode,
  ).toBe(409)
  expect(request.mock.calls.some(([method]) => method === 'config/batchWrite')).toBe(false)
  expect(
    (
      await app.inject({
        method: 'PUT',
        url,
        payload: {
          action: 'trust',
          key: hook.key,
          hash: hook.currentHash,
        },
      })
    ).statusCode,
  ).toBe(200)
  expect(request).toHaveBeenCalledWith(
    'config/batchWrite',
    expect.objectContaining({
      edits: [
        {
          keyPath: 'hooks.state.' + JSON.stringify(hook.key) + '.trusted_hash',
          value: hook.currentHash,
          mergeStrategy: 'replace',
        },
      ],
    }),
  )
})
