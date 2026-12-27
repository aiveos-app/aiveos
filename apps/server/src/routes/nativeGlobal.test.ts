import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import cookie from '@fastify/cookie'
import Fastify from 'fastify'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentGlobalCatalog, CodexHooksSettings, CodexMcpSettings, CodexPlugins } from '@aiveos/protocol'
import { AntigravityGlobalStore, OpencodeGlobalStore } from '../agents/codexGlobal.js'
import { AntigravityExtensions } from '../antigravity/extensions.js'
import type { Config } from '../config.js'
import { allowedPath } from '../distributed/wire.js'
import { OpencodeExtensions } from '../opencode/extensions.js'
import { registerAgentGlobalRoutes } from './codexGlobal.js'

const opencode = '/api/opencode/global'
const antigravity = '/api/antigravity/global'
let home: string
let app: ReturnType<typeof Fastify> | undefined

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-native-settings-'))
})

afterEach(async () => {
  await app?.close()
  app = undefined
  fs.rmSync(home, { recursive: true, force: true })
})

function write(file: string, content: unknown) {
  const filename = path.join(home, file)
  fs.mkdirSync(path.dirname(filename), { recursive: true })
  fs.writeFileSync(filename, typeof content === 'string' ? content : JSON.stringify(content))
  return filename
}

async function server(authDisabled = true) {
  const instance = Fastify()
  app = instance
  await instance.register(cookie)
  const config = { authDisabled, secret: 'test' } as Config
  const env = {
    XDG_CONFIG_HOME: path.join(home, 'xdg'),
    OPENCODE_CONFIG: path.join(home, 'custom', 'opencode.jsonc'),
  }
  const run = vi.fn(async (args: string[]) =>
    args[1] === 'list'
      ? JSON.stringify([
          { name: 'demo-plugin', enabled: true, version: '1.2.3', source: 'antigravity-plugins-official' },
        ])
      : '',
  )
  const agyStore = new AntigravityGlobalStore({ home, env: {} })
  registerAgentGlobalRoutes(
    instance,
    config,
    'opencode',
    new OpencodeGlobalStore({ home, env }),
    new OpencodeExtensions({ home, env }),
  )
  registerAgentGlobalRoutes(instance, config, 'antigravity', agyStore, new AntigravityExtensions(agyStore, { run }))
  return { instance, run, explicit: env.OPENCODE_CONFIG }
}

it('routes the two namespaces through the authenticated runner API', async () => {
  const { instance, run } = await server(false)
  for (const base of [opencode, antigravity]) {
    for (const suffix of ['', '/document', '/mcp', '/mcp-document', '/plugins']) {
      const route = base + suffix
      expect(allowedPath(route)).toBe(true)
      const response = await instance.inject(route)
      expect(response.statusCode).toBe(401)
      expect(response.headers['cache-control']).toBe('no-store')
    }
    expect(allowedPath(base + '/settings.json')).toBe(false)
  }
  expect(run).not.toHaveBeenCalled()
})

it('limits discovery to native OpenCode and Antigravity rule and skill locations', async () => {
  const { instance } = await server()
  write('xdg/opencode/skills/one/SKILL.md', 'Directory skill')
  write('.agents/skills/flat.md', 'Flat skill')
  write('xdg/opencode/plugins/local/index.ts', 'export default {}')
  write('xdg/opencode/plugins/local/private.json', '{"token":"secret"}')
  write('.gemini/config/rules/learned.md', '---\ntrigger: always_on\n---\nUse UTF-8')
  write('.gemini/config/rules/nested/ignored.md', 'Undiscovered rule')
  write('.gemini/config/skills/group/nested/SKILL.md', 'Undiscovered skill')
  write('.gemini/antigravity-cli/skills/cli/SKILL.md', 'CLI skill')
  write('.gemini/antigravity-cli/conversations/history.db', 'Private conversation data')
  const open = (await instance.inject(opencode)).json<AgentGlobalCatalog>()
  expect(open.entries.map((item) => item.relativePath)).toEqual(
    expect.arrayContaining(['AGENTS.md', 'one/SKILL.md', 'flat.md', 'local/index.ts', 'aiveos-hooks.js']),
  )
  const flat = open.entries.find((item) => item.relativePath === 'flat.md')!
  expect((await instance.inject(opencode + '/document?id=' + flat.id)).json()).toMatchObject({ text: 'Flat skill' })
  const rejectedId = Buffer.from(JSON.stringify(['plugin-hooks', 'local/private.json'])).toString('base64url')
  expect((await instance.inject(opencode + '/document?id=' + rejectedId)).statusCode).toBe(403)
  const agy = (await instance.inject(antigravity)).json<AgentGlobalCatalog>()
  expect(agy.entries.map((item) => item.relativePath).sort()).toEqual([
    'AGENTS.md',
    'GEMINI.md',
    'cli/SKILL.md',
    'learned.md',
  ])
  write('.gemini/config/AGENTS.md', 'Config rule')
  const agyWithConfigRule = (await instance.inject(antigravity)).json<AgentGlobalCatalog>()
  const configRule = agyWithConfigRule.entries.find(
    (item) => item.path === path.join(home, '.gemini', 'config', 'AGENTS.md'),
  )
  expect(configRule).toMatchObject({ title: 'AGENTS.md', exists: true })
  expect((await instance.inject(`${antigravity}/document?id=${configRule?.id ?? ''}`)).json()).toMatchObject({
    text: 'Config rule',
  })
  const response = await instance.inject({
    method: 'POST',
    url: antigravity + '/skills',
    payload: { name: 'new-skill', text: '---\nname: new-skill\ndescription: Prepare a status report\n---\nExample' },
  })
  expect(response.statusCode).toBe(201)
  expect(response.json().entry.path).toBe(path.join(home, '.gemini', 'config', 'skills', 'new-skill', 'SKILL.md'))
})

it('edits the selected OpenCode JSONC source and preserves the native settings in other files', async () => {
  const lower = write('xdg/opencode/opencode.json', { mcp: { old: { type: 'local', command: ['node'] } } })
  const comment = '// provider settings'
  const original = '{\r\n  ' + comment + '\r\n  "providers": {"sample": {"apiKey": "fixture"}},\r\n}\r\n'
  const explicit = write('custom/opencode.jsonc', original)
  const { instance } = await server()
  const mcp = (await instance.inject(opencode + '/mcp')).json<CodexMcpSettings>()
  expect(mcp.source).toBe(explicit)
  expect(mcp.sources).toEqual([lower, explicit])
  const config = { type: 'remote', url: 'https://docs.example.test/mcp' }
  const change = { action: 'save', name: 'docs', create: true, text: JSON.stringify(config) }
  const save = (source: string) =>
    instance.inject({
      method: 'PUT',
      url: opencode + '/mcp',
      payload: { ...change, source, revision: mcp.revision },
    })
  expect((await save(lower)).statusCode).toBe(409)
  expect((await save(explicit)).statusCode).toBe(200)
  expect((await save(explicit)).statusCode).toBe(409)
  const raw = fs.readFileSync(explicit, 'utf8')
  expect(raw).toContain(comment + '\r\n')
  expect(raw).toContain('"apiKey": "fixture"')
  expect(raw).not.toContain('\r\r\n')
  expect(raw).toContain('"servers"')
  expect(JSON.parse(fs.readFileSync(lower, 'utf8')).mcp.old).toEqual({ type: 'local', command: ['node'] })

  const entry = (await instance.inject(opencode + '/plugins')).json<CodexPlugins>().configurations!.at(-1)!
  const response = await instance.inject({
    method: 'PUT',
    url: opencode + '/plugins',
    payload: { action: 'saveConfig', ...entry, text: JSON.stringify({ plugins: ['./local', '-aiveos.hooks'] }) },
  })
  expect(response.statusCode).toBe(200)
  expect(fs.readFileSync(explicit, 'utf8')).toContain('"-aiveos.hooks"')
  expect((await instance.inject(opencode + '/mcp')).json<CodexMcpSettings>().servers[0].name).toBe('docs')
})

it('uses Antigravity native MCP switches, named Hooks, and plugin arguments', async () => {
  const file = write('.gemini/config/mcp_config.json', {
    mcpServers: { docs: { serverUrl: 'https://docs.example.test/mcp' } },
  })
  const { instance, run } = await server()
  const { revision } = (await instance.inject(antigravity + '/mcp')).json<CodexMcpSettings>()
  expect(
    (
      await instance.inject({
        method: 'PUT',
        url: antigravity + '/mcp',
        payload: { action: 'toggle', name: 'docs', enabled: false, revision },
      })
    ).statusCode,
  ).toBe(200)
  expect(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.docs.disabled).toBe(true)

  const hooks = (await instance.inject(antigravity + '/hooks')).json<CodexHooksSettings>()
  const definitions = {
    checks: {
      SessionStart: [{ command: './init' }],
      PostToolUse: [{ matcher: 'write_file', hooks: [{ command: './check', timeout: 10 }] }],
    },
  }
  const save = () =>
    instance.inject({
      method: 'PUT',
      url: antigravity + '/hooks',
      payload: { action: 'saveFile', text: JSON.stringify(definitions), revision: hooks.revision },
    })
  expect((await save()).statusCode).toBe(200)
  expect((await save()).statusCode).toBe(409)
  const active = (await instance.inject(antigravity + '/hooks')).json<CodexHooksSettings>()
  expect(active.hooks.map((hook) => [hook.group, hook.event, hook.enabled])).toEqual([
    ['checks', 'SessionStart', true],
    ['checks', 'PostToolUse', true],
  ])
  const { key, hash } = active.hooks[0]
  expect(
    (
      await instance.inject({
        method: 'PUT',
        url: antigravity + '/hooks',
        payload: { action: 'toggleHook', key, hash, enabled: false },
      })
    ).statusCode,
  ).toBe(200)
  expect(
    (await instance.inject(antigravity + '/hooks')).json<CodexHooksSettings>().hooks.every((hook) => !hook.enabled),
  ).toBe(true)

  const plugins = (await instance.inject(antigravity + '/plugins')).json<CodexPlugins>()
  expect(plugins.plugins[0]).toMatchObject({ id: 'demo-plugin', installed: true })
  const source = 'https://github.com/example/tools'
  for (const payload of [
    { action: 'installFromSource', source },
    { action: 'toggle', id: 'demo-plugin', enabled: false },
    { action: 'uninstall', id: 'demo-plugin' },
  ]) {
    expect((await instance.inject({ method: 'PUT', url: antigravity + '/plugins', payload })).statusCode).toBe(200)
  }
  expect(run.mock.calls).toEqual([
    [['plugin', 'list', '--json']],
    [['plugin', 'install', source]],
    [['plugin', 'disable', 'demo-plugin']],
    [['plugin', 'uninstall', 'demo-plugin']],
  ])
})
