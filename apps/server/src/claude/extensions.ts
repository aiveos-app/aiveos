import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { HOOK_EVENTS } from '@anthropic-ai/claude-agent-sdk'
import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser'
import type {
  CodexHook,
  CodexHooksChange,
  CodexHooksSettings,
  CodexMcpChange,
  CodexMcpDocument,
  CodexMcpSettings,
  CodexMcpStatus,
  CodexPluginChange,
  CodexPlugins,
} from '@aiveos/protocol'
import {
  CodexGlobalError,
  parseCodexSettingsJson,
  writeGlobalFile,
  type GlobalSkillLocation,
} from '../agents/codexGlobal.js'
import { resolveClaudeSettingsBin } from '../agents/runtime.js'
import { resolveInside } from '../files/workspace.js'

const execute = promisify(execFile)
const HOOK_TYPES = new Map([
  ['command', 'command'],
  ['http', 'url'],
  ['prompt', 'prompt'],
  ['agent', 'prompt'],
  ['mcp_tool', 'tool'],
])
const EVENTS = new Set<string>(HOOK_EVENTS)
type JsonObject = Record<string, unknown>
const object = (value: unknown): JsonObject =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : {}
const versionOf = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const isServerName = (name: unknown): name is string => typeof name === 'string' && /^[A-Za-z0-9_-]+$/.test(name)

interface JsonFile {
  directory: string
  file: string
  raw: string | null
  data: JsonObject
}

function readJsonFile(directory: string, name: string): JsonFile {
  const file = resolveInside([directory], path.join(directory, name))
  try {
    const info = fs.statSync(file)
    if (!info.isFile() || info.size > 32 * 1024 * 1024) throw new CodexGlobalError('claude_global_config_invalid')
    const raw = fs.readFileSync(file, 'utf8')
    const errors: ParseError[] = []
    const data: unknown = parse(raw.replace(/^\uFEFF/, ''), errors, { allowTrailingComma: true })
    if (errors.length || !data || typeof data !== 'object' || Array.isArray(data))
      throw new CodexGlobalError('claude_global_config_invalid')
    return { directory, file, raw, data: object(data) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { directory, file, raw: null, data: {} }
    throw error
  }
}

function updateJsonFile(doc: JsonFile, edits: [string[], unknown][]): void {
  const raw = doc.raw ?? '{}\n'
  const eol = raw.includes('\r\n') ? '\r\n' : '\n'
  const options = { formattingOptions: { insertSpaces: true, tabSize: 2, eol } }
  let text = raw.replace(/^\uFEFF/, '')
  for (const [keys, value] of edits) text = applyEdits(text, modify(text, keys, value, options))
  if (raw.startsWith('\uFEFF')) text = '\uFEFF' + text
  if (readJsonFile(doc.directory, path.basename(doc.file)).raw !== doc.raw)
    throw new CodexGlobalError('codex_global_changed', 409)
  if (text !== doc.raw) writeGlobalFile(doc.directory, doc.file, Buffer.from(text, 'utf8'))
}

function transport(value: unknown): CodexMcpSettings['servers'][number]['transport'] {
  const config = object(value)
  if (config.type === undefined || config.type === 'stdio')
    return typeof config.command === 'string' && config.command.trim() ? 'stdio' : null
  if (config.type !== 'http' && config.type !== 'sse' && config.type !== 'ws') return null
  if (typeof config.url !== 'string' || !config.url.trim()) return null
  // Claude expands variables in user MCP URLs, headers, and command arguments.
  if (/\$\{[a-zA-Z_][\w]*(?::-[^}]+)?\}/.test(config.url)) return config.type
  try {
    const protocol = new URL(config.url).protocol
    return (config.type === 'ws' ? ['ws:', 'wss:'] : ['http:', 'https:']).includes(protocol) ? config.type : null
  } catch {
    return null
  }
}

type NativePlugin = {
  id?: string
  pluginId?: string
  scope?: string
  name?: string
  displayName?: string
  summary?: string
  description?: string
  version?: string
  enabled?: boolean
  marketplaceName?: string
  installPath?: string
}
type RunClaude = (args: string[], cwd?: string) => Promise<string>

export class ClaudeExtensions {
  readonly #configDir: string
  readonly #stateDir: string
  readonly #roots: string[]
  readonly #bin: () => string | null
  readonly #run: RunClaude

  constructor(options: {
    workspaceRoots: string[]
    configDir?: string
    home?: string
    agentsDir?: string
    run?: RunClaude
  }) {
    const home = options.home ?? os.homedir()
    const configDir = options.configDir ?? process.env.CLAUDE_CONFIG_DIR
    this.#configDir = path.resolve(configDir || path.join(home, '.claude'))
    this.#stateDir = configDir ? this.#configDir : path.resolve(home)
    this.#roots = options.workspaceRoots
    this.#bin = () => resolveClaudeSettingsBin(options.agentsDir)
    this.#run =
      options.run ??
      (async (args, cwd) => {
        const binary = this.#bin()
        if (!binary) throw new CodexGlobalError('claude_global_offline', 503)
        try {
          const result = await execute(binary, args, {
            cwd,
            env: { ...process.env, ...(configDir ? { CLAUDE_CONFIG_DIR: this.#configDir } : {}), NO_COLOR: '1' },
            timeout: 50_000,
            maxBuffer: 4 * 1024 * 1024,
            windowsHide: true,
          })
          return result.stdout
        } catch {
          // CLI errors can include the expanded MCP URL or marketplace credentials.
          throw new CodexGlobalError('claude_global_cli_failed', 502)
        }
      })
  }

  #projectPaths(projects: JsonObject): string[] {
    const paths = new Map<string, string>()
    for (const candidate of [...this.#roots, ...Object.keys(projects)]) {
      try {
        if (!path.isAbsolute(candidate)) continue
        const resolved = resolveInside(this.#roots, candidate)
        if (!fs.statSync(resolved).isDirectory()) continue
        const normalized = resolved.replace(/\\/g, '/')
        const id = process.platform === 'win32' ? normalized.toLowerCase() : normalized
        paths.set(id, candidate.replace(/\\/g, '/'))
      } catch {
        // Old Claude projects can be outside this runner's workspaces or removed.
      }
    }
    return [...paths.values()]
  }

  #mcp(project: string | undefined) {
    const doc = readJsonFile(this.#stateDir, '.claude.json')
    const servers = object(doc.data.mcpServers)
    const projectData = object(doc.data.projects)
    const projects = this.#projectPaths(projectData)
    if (project !== undefined && !projects.includes(project))
      throw new CodexGlobalError('claude_global_invalid_project')
    const selected = project ?? projects[0]
    const settings = selected === undefined ? {} : object(projectData[selected])
    const disabled = Array.isArray(settings.disabledMcpServers)
      ? settings.disabledMcpServers.filter((value): value is string => typeof value === 'string')
      : []
    const revision = versionOf([servers, selected, disabled])
    return { doc, servers, projects, project: selected, disabled, revision }
  }

  async mcp(project?: string): Promise<CodexMcpSettings> {
    const data = this.#mcp(project)
    return {
      project: data.project,
      projects: data.projects,
      revision: data.revision,
      servers: Object.keys(data.servers)
        .sort()
        .map((name) => ({
          name,
          transport: transport(data.servers[name]),
          enabled: !data.disabled.includes(name),
          editable: true,
        })),
    }
  }

  async mcpDocument(name: string, project?: string): Promise<CodexMcpDocument> {
    const data = this.#mcp(project)
    if (!Object.hasOwn(data.servers, name)) throw new CodexGlobalError('codex_global_not_found', 404)
    return { text: JSON.stringify(data.servers[name], null, 2), revision: data.revision }
  }

  async changeMcp(change: CodexMcpChange) {
    if (!isServerName(change?.name)) throw new CodexGlobalError('codex_global_invalid_mcp_name')
    const { name, action } = change
    const data = this.#mcp(change.project)
    if (change.revision !== data.revision) throw new CodexGlobalError('codex_global_changed', 409)
    const exists = Object.hasOwn(data.servers, name)
    if (action === 'save' && change.create) {
      if (exists) throw new CodexGlobalError('codex_global_mcp_exists', 409)
    } else if (!exists) {
      throw new CodexGlobalError('codex_global_not_found', 404)
    }
    if (action === 'save') {
      const value = parseCodexSettingsJson(change.text)
      if (!transport(value)) throw new CodexGlobalError('codex_global_invalid_mcp')
      updateJsonFile(data.doc, [[['mcpServers', name], value]])
    } else if (action === 'remove') {
      updateJsonFile(data.doc, [[['mcpServers', name], undefined]])
    } else if (action === 'toggle' && typeof change.enabled === 'boolean' && data.project) {
      const disabled = data.disabled.filter((value) => value !== name)
      if (!change.enabled) disabled.push(name)
      updateJsonFile(data.doc, [[['projects', data.project, 'disabledMcpServers'], disabled]])
    } else {
      throw new CodexGlobalError('codex_global_invalid_action')
    }
    return { ok: true }
  }

  async mcpStatus(name: string, project?: string): Promise<CodexMcpStatus> {
    const data = this.#mcp(project)
    if (!isServerName(name) || !Object.hasOwn(data.servers, name))
      throw new CodexGlobalError('codex_global_not_found', 404)
    const result = await this.#run(['mcp', 'get', name], data.project)
    const status = /^\s*Status:\s*(.*)$/m.exec(result)?.[1] ?? ''
    return {
      connected:
        status
          .trim()
          .replace(/^[^\w]+/, '')
          .toLowerCase() === 'connected',
      auth: /needs authentication|requires authentication|auth required/i.test(status)
        ? 'notLoggedIn'
        : transport(data.servers[name]) === 'stdio'
          ? 'unsupported'
          : 'unknown',
      tools: [],
    }
  }

  async #pluginList(catalog: boolean): Promise<{ installed: NativePlugin[]; available: NativePlugin[] }> {
    const output = await this.#run(
      ['plugin', 'list', '--json', ...(catalog ? ['--available'] : [])],
      this.#projectPaths({})[0],
    )
    try {
      const result = JSON.parse(output)
      if (Array.isArray(result)) return { installed: result, available: [] }
      if (Array.isArray(result.installed) && Array.isArray(result.available)) return result
    } catch {
      // A CLI that cannot provide a catalog still reports a recoverable error in settings.
    }
    throw new CodexGlobalError('claude_global_cli_failed', 502)
  }

  async listGlobalSkills(): Promise<GlobalSkillLocation[]> {
    const { installed } = await this.#pluginList(false)
    const root = path.join(this.#configDir, 'plugins', 'cache')
    const skills: GlobalSkillLocation[] = []
    for (const plugin of installed) {
      if (!plugin.enabled || plugin.scope !== 'user' || !plugin.installPath) continue
      try {
        const directory = resolveInside([root], path.join(plugin.installPath, 'skills'))
        for (const skill of fs.readdirSync(directory, { withFileTypes: true })) {
          if (!skill.isDirectory()) continue
          const file = resolveInside([root], path.join(directory, skill.name, 'SKILL.md'))
          if (fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
            skills.push({ path: file, name: skill.name, scope: 'user' })
          }
        }
      } catch {
        // A plugin can be removed between the CLI listing and the directory scan.
      }
    }
    return skills
  }

  async plugins(catalog: boolean): Promise<CodexPlugins> {
    const { installed, available } = await this.#pluginList(catalog)
    const plugins = new Map<string, CodexPlugins['plugins'][number]>()
    for (const [items, isInstalled] of [
      [available, false],
      [installed, true],
    ] as const) {
      for (const plugin of items) {
        const id = isInstalled ? plugin?.id : (plugin?.pluginId ?? plugin?.id)
        if (typeof id !== 'string' || (isInstalled && plugin.scope && plugin.scope !== 'user')) continue
        const [name, marketplace] = id.split('@')
        plugins.set(id, {
          id,
          name: plugin.displayName || plugin.name || name,
          description: plugin.summary ?? plugin.description,
          marketplace: plugin.marketplaceName ?? marketplace ?? '',
          version: plugin.version !== 'unknown' ? plugin.version : undefined,
          installed: isInstalled,
          enabled: isInstalled && plugin.enabled === true,
          available: true,
          removable: marketplace !== 'builtin',
        })
      }
    }
    return { plugins: [...plugins.values()], loadErrors: 0 }
  }

  async changePlugin(change: CodexPluginChange) {
    const project = this.#projectPaths({})[0]
    if (change?.action === 'addMarketplace') {
      if (typeof change.source !== 'string' || !change.source.trim() || change.source.length > 4096)
        throw new CodexGlobalError('codex_global_invalid_marketplace')
      await this.#run(['plugin', 'marketplace', 'add', '--scope', 'user', '--', change.source.trim()], project)
      return { ok: true }
    }
    if (
      !change ||
      typeof change !== 'object' ||
      !('id' in change) ||
      typeof change.id !== 'string' ||
      !change.id ||
      change.id.startsWith('-')
    )
      throw new CodexGlobalError('codex_global_invalid_action')
    const { action } = change
    const { plugins } = await this.plugins(action === 'install')
    const plugin = plugins.find(({ id }) => id === change.id)
    if (!plugin) throw new CodexGlobalError('codex_global_not_found', 404)
    if (action === 'install' && !plugin.installed) {
      await this.#run(['plugin', 'install', '--scope', 'user', '--', plugin.id], project)
    } else if (action === 'uninstall' && plugin.installed && plugin.removable) {
      await this.#run(['plugin', 'uninstall', '--scope', 'user', '--', plugin.id], project)
    } else if (action === 'toggle' && plugin.installed && typeof change.enabled === 'boolean') {
      await this.#run(['plugin', change.enabled ? 'enable' : 'disable', '--scope', 'user', '--', plugin.id], project)
    } else if (action !== 'install' || !plugin.installed) {
      throw new CodexGlobalError('codex_global_invalid_action')
    }
    return { ok: true }
  }

  async hooks(): Promise<CodexHooksSettings> {
    const doc = readJsonFile(this.#configDir, 'settings.json')
    const definitions = object(doc.data.hooks)
    const enabled = doc.data.disableAllHooks !== true
    const hooks: CodexHook[] = []
    for (const [event, groups] of Object.entries(definitions)) {
      if (!Array.isArray(groups)) continue
      for (const group of groups) {
        if (!Array.isArray(group?.hooks)) continue
        for (const value of group.hooks) {
          const handler = object(value)
          const type = typeof handler.type === 'string' ? handler.type : ''
          const command = handler[HOOK_TYPES.get(type) ?? '']
          hooks.push({
            key: event + ':' + hooks.length,
            hash: '',
            event,
            source: 'user',
            path: doc.file,
            command: typeof command === 'string' ? command : type,
            matcher: typeof group.matcher === 'string' ? group.matcher : null,
            enabled,
            managed: false,
            trust: null,
          })
        }
      }
    }
    return {
      enabled,
      revision: versionOf([doc.data.hooks, doc.data.disableAllHooks]),
      file: null,
      inline: JSON.stringify(definitions, null, 2),
      hooks,
      warnings: [],
    }
  }

  async changeHooks(change: CodexHooksChange) {
    const doc = readJsonFile(this.#configDir, 'settings.json')
    if (change?.action !== 'toggle' && change?.action !== 'saveInline')
      throw new CodexGlobalError('codex_global_invalid_action')
    if (change.revision !== versionOf([doc.data.hooks, doc.data.disableAllHooks]))
      throw new CodexGlobalError('codex_global_changed', 409)
    if (change.action === 'toggle') {
      if (typeof change.enabled !== 'boolean') throw new CodexGlobalError('codex_global_invalid_action')
      updateJsonFile(doc, [[['disableAllHooks'], !change.enabled]])
    } else {
      const definitions = parseCodexSettingsJson(change.text)
      for (const [event, groups] of Object.entries(definitions)) {
        const valid =
          EVENTS.has(event) &&
          Array.isArray(groups) &&
          groups.every(
            (group) =>
              Array.isArray(group?.hooks) &&
              (group.matcher == null || typeof group.matcher === 'string') &&
              group.hooks.every((value: unknown) => {
                const handler = object(value)
                const field = typeof handler.type === 'string' ? HOOK_TYPES.get(handler.type) : undefined
                return field && typeof handler[field] === 'string' && handler[field].trim()
              }),
          )
        if (!valid) throw new CodexGlobalError('codex_global_invalid_hooks')
      }
      updateJsonFile(doc, [[['hooks'], definitions]])
    }
    return { ok: true }
  }
}
