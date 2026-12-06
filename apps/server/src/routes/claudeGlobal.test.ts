import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import cookie from '@fastify/cookie'
import Fastify from 'fastify'
import { expect, it, vi } from 'vitest'
import type { AgentGlobalCatalog, CodexHooksSettings, CodexMcpSettings } from '@aiveos/protocol'
import { ClaudeGlobalStore } from '../agents/codexGlobal.js'
import { ClaudeExtensions } from '../claude/extensions.js'
import type { Config } from '../config.js'
import { allowedPath } from '../distributed/wire.js'
import { registerAgentGlobalRoutes } from './codexGlobal.js'

const base = '/api/claude/global'

async function fixture(authDisabled = true) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-claude-settings-'))
  const configDir = path.join(directory, 'user')
  const roots = [path.join(directory, 'one'), path.join(directory, 'two')]
  for (const dir of [configDir, ...roots]) fs.mkdirSync(dir)
  const write = (file: string, text: string) => {
    const target = path.join(configDir, file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, text)
  }
  const snapshots = {
    mcpServers: { docs: { type: 'http', url: 'https://docs.example.test/mcp', headers: { Authorization: 'fixture' } } },
    oauthAccount: { secret: 'private' },
  }
  write('.claude.json', JSON.stringify(snapshots))
  const run = vi.fn(async (args: string[], _cwd?: string) => {
    if (args[0] === 'mcp') return '  Status: √ Connected\n'
    if (args.includes('--available')) {
      return JSON.stringify({
        available: [{ pluginId: 'sample@local', name: 'Sample', marketplaceName: 'local' }],
        installed: [],
      })
    }
    return '[]'
  })
  const app = Fastify()
  await app.register(cookie)
  registerAgentGlobalRoutes(
    app,
    { authDisabled, secret: 'test' } as Config,
    'claude',
    new ClaudeGlobalStore({ home: directory, env: { CLAUDE_CONFIG_DIR: configDir } }),
    new ClaudeExtensions({ configDir, workspaceRoots: roots, run }),
  )
  return {
    app,
    configDir,
    roots,
    run,
    write,
    snapshots,
    close: async () => {
      await app.close()
      fs.rmSync(directory, { recursive: true, force: true })
    },
  }
}

it('exposes authenticated runner routes for Claude global settings', async () => {
  const { app, close, run } = await fixture(false)
  try {
    for (const suffix of ['', '/document', '/skills', '/mcp', '/mcp-document', '/mcp-status', '/plugins', '/hooks']) {
      expect(allowedPath(base + suffix)).toBe(true)
      const method = suffix === '/skills' ? 'POST' : 'GET'
      const response = await app.inject({ method, url: base + suffix })
      expect(response.statusCode).toBe(401)
      expect(response.headers['cache-control']).toBe('no-store')
    }
    expect(allowedPath(base + '/.claude.json')).toBe(false)
    expect(run).not.toHaveBeenCalled()
  } finally {
    await close()
  }
})

it('edits user CLAUDE.md, Skills and project memory without exposing session data', async () => {
  const { app, close, write, configDir } = await fixture()
  try {
    write('rules/style.md', 'User style')
    write('projects/project-one/memory/MEMORY.md', 'Only the project memory')
    write('projects/project-one/thread.jsonl', 'Conversation content')
    const catalog = (await app.inject(base)).json<AgentGlobalCatalog>()
    expect(catalog.configDir).toBe(configDir)
    expect(catalog.entries.map(({ title }) => title)).toEqual(['CLAUDE.md', 'style.md', 'MEMORY.md'])
    const rules = catalog.entries[0]
    const { revision } = (await app.inject(base + '/document?id=' + rules.id)).json()
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: base + '/document',
          payload: { id: rules.id, revision, text: 'Native rules' },
        })
      ).statusCode,
    ).toBe(200)
    expect(fs.readFileSync(path.join(configDir, 'CLAUDE.md'), 'utf8')).toBe('Native rules')
    expect(
      (
        await app.inject({
          method: 'POST',
          url: base + '/skills',
          payload: { name: 'new-skill', text: 'Instructions without frontmatter' },
        })
      ).statusCode,
    ).toBe(201)
  } finally {
    await close()
  }
})

it('keeps global MCP definitions and project enablement separate', async () => {
  const { app, close, configDir, snapshots, run } = await fixture()
  try {
    const result = await app.inject(base + '/mcp')
    const settings = result.json<CodexMcpSettings>()
    expect(settings.projects).toHaveLength(2)
    expect(result.body).not.toContain('Authorization')
    expect(result.body).not.toContain('oauthAccount')
    const reply = await app.inject({
      method: 'PUT',
      url: base + '/mcp',
      payload: {
        name: 'docs',
        action: 'toggle',
        enabled: false,
        revision: settings.revision,
        project: settings.project,
      },
    })
    expect(reply.statusCode).toBe(200)
    expect((await app.inject(base + '/mcp')).json<CodexMcpSettings>().servers[0].enabled).toBe(false)
    const sibling = '?project=' + encodeURIComponent(settings.projects![1])
    expect((await app.inject(base + '/mcp' + sibling)).json<CodexMcpSettings>().servers[0].enabled).toBe(true)
    expect((await app.inject(base + '/mcp-status' + sibling + '&name=docs')).json()).toMatchObject({ connected: true })
    expect(run).toHaveBeenCalledWith(['mcp', 'get', 'docs'], settings.projects?.[1])
    const persisted = JSON.parse(fs.readFileSync(path.join(configDir, '.claude.json'), 'utf8'))
    expect(persisted).toMatchObject(snapshots)
    expect(persisted.projects[settings.project!].disabledMcpServers).toEqual(['docs'])
  } finally {
    await close()
  }
})

it('uses Claude native plugin IDs and preserves other user settings when editing Hooks', async () => {
  const { app, close, run, configDir, write } = await fixture()
  try {
    write('settings.json', JSON.stringify({ model: 'sonnet', disableAllHooks: true }))
    expect((await app.inject(base + '/plugins?catalog=true')).json().plugins[0].id).toBe('sample@local')
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: base + '/plugins',
          payload: { action: 'install', id: 'sample@local' },
        })
      ).statusCode,
    ).toBe(200)
    expect(run).toHaveBeenCalledWith(['plugin', 'install', '--scope', 'user', '--', 'sample@local'], expect.any(String))
    const hooks = (await app.inject(base + '/hooks')).json<CodexHooksSettings>()
    expect(hooks.enabled).toBe(false)
    const configuration = { Stop: [{ hooks: [{ type: 'command', command: 'echo fixture' }] }] }
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: base + '/hooks',
          payload: {
            action: 'saveInline',
            revision: hooks.revision,
            text: JSON.stringify(configuration),
          },
        })
      ).statusCode,
    ).toBe(200)
    expect(JSON.parse(fs.readFileSync(path.join(configDir, 'settings.json'), 'utf8'))).toEqual({
      model: 'sonnet',
      disableAllHooks: true,
      hooks: configuration,
    })
  } finally {
    await close()
  }
})
