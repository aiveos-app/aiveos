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
  type CodexGlobalStore,
  parseCodexSettingsJson,
  validateCodexHooks,
} from '../agents/codexGlobal.js'
import type { AppServerRequest } from './AppServerClient.js'

type SettingsObject = Record<string, unknown>
type ConfigLayer = {
  name: { type: string; profile?: string | null }
  version: string
  config: SettingsObject
}
type Plugin = {
  id: string
  name: string
  installed: boolean
  enabled: boolean
  availability?: string
  installPolicy?: string
  version?: string
  localVersion?: string
  interface?: { displayName?: string; shortDescription?: string }
}
type Marketplace = { name: string; path: string | null; plugins: Plugin[] }
type NativeHook = {
  key: string
  currentHash: string
  eventName: string
  source: string
  sourcePath: string
  command?: string
  server?: string
  tool?: string
  handlerType: string
  matcher: string | null
  enabled: boolean
  isManaged: boolean
  trustStatus: CodexHook['trust']
}

function object(value: unknown): SettingsObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as SettingsObject) : {}
}

function httpUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.href
  } catch {
    // Codex reports invalid endpoint definitions in its own config diagnostics.
  }
}

function mcpTransport(config: SettingsObject): 'stdio' | 'http' | null {
  if (typeof config.command === 'string' && config.command.trim()) return 'stdio'
  if (httpUrl(config.url)) return 'http'
  return null
}

export class CodexExtensions {
  constructor(
    private readonly request: AppServerRequest,
    private readonly roots: string[],
    private readonly documents?: CodexGlobalStore,
  ) {}

  async #rpc<T>(method: string, params: unknown): Promise<T> {
    try {
      return await this.request<T>(method, params)
    } catch (error) {
      if (error instanceof CodexGlobalError) throw error
      const { code, message } = error as { code?: number; message?: string }
      if (code === -32601) throw new CodexGlobalError('codex_global_unsupported', 501)
      if (message && /version.*(?:conflict|mismatch|changed)|(?:conflict|mismatch).*version/i.test(message))
        throw new CodexGlobalError('codex_global_changed', 409)
      throw new CodexGlobalError('codex_global_rpc_failed', 502)
    }
  }

  async #config() {
    const result = await this.#rpc<{ config: SettingsObject; layers?: ConfigLayer[] }>('config/read', {
      includeLayers: true,
    })
    const userLayer = result.layers?.find((layer) => layer.name.type === 'user' && layer.name.profile == null)
    return { effective: result.config, user: userLayer?.config ?? {}, revision: userLayer?.version ?? '' }
  }

  #checkRevision(expected: string, current: string) {
    if (expected !== current) throw new CodexGlobalError('codex_global_changed', 409)
  }

  async #write(keyPath: string, value: unknown, revision: string) {
    const result = await this.#rpc<{ status: string }>('config/batchWrite', {
      edits: [{ keyPath, value, mergeStrategy: 'replace' }],
      expectedVersion: revision || undefined,
      reloadUserConfig: true,
    })
    if (result.status === 'okOverridden') throw new CodexGlobalError('codex_global_overridden', 409)
  }

  async mcp(): Promise<CodexMcpSettings> {
    const { user, effective, revision } = await this.#config()
    const owned = object(user.mcp_servers)
    const active = object(effective.mcp_servers)
    return {
      revision,
      servers: Object.keys({ ...owned, ...active })
        .sort()
        .map((name) => {
          const config = object(active[name] ?? owned[name])
          return {
            name,
            transport: mcpTransport(config),
            enabled: config.enabled !== false,
            editable: Object.hasOwn(owned, name),
          }
        }),
    }
  }

  async mcpDocument(name: string): Promise<CodexMcpDocument> {
    const { user, revision } = await this.#config()
    const entries = object(user.mcp_servers)
    if (!Object.hasOwn(entries, name)) throw new CodexGlobalError('codex_global_not_found', 404)
    return { text: JSON.stringify(entries[name], null, 2), revision }
  }

  async changeMcp(change: CodexMcpChange) {
    if (!change || typeof change.name !== 'string' || !change.name.trim() || change.name.length > 256)
      throw new CodexGlobalError('codex_global_invalid_mcp_name')
    const { name, action } = change
    const { user, effective, revision } = await this.#config()
    this.#checkRevision(change.revision, revision)
    const owned = object(user.mcp_servers)
    const exists = Object.hasOwn(owned, name)
    const keyPath = 'mcp_servers.' + JSON.stringify(name)
    if (action === 'save' && change.create === true) {
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name)) throw new CodexGlobalError('codex_global_invalid_mcp_name')
      if (exists || Object.hasOwn(object(effective.mcp_servers), name))
        throw new CodexGlobalError('codex_global_mcp_exists', 409)
    } else if (!exists) {
      throw new CodexGlobalError('codex_global_not_found', 404)
    }
    if (action === 'save') {
      const config = parseCodexSettingsJson(change.text)
      const transport = mcpTransport(config)
      if (!transport || (config.command !== undefined && config.url !== undefined))
        throw new CodexGlobalError('codex_global_invalid_mcp')
      await this.#write(keyPath, config, revision)
    } else if (action === 'remove') {
      await this.#write(keyPath, null, revision)
    } else if (action === 'toggle' && typeof change.enabled === 'boolean') {
      await this.#write(keyPath + '.enabled', change.enabled, revision)
    } else {
      throw new CodexGlobalError('codex_global_invalid_action')
    }
    try {
      await this.#rpc('config/mcpServer/reload', {})
    } catch {
      throw new CodexGlobalError('codex_global_reload_failed', 502)
    }
    return { ok: true }
  }

  async mcpStatus(name: string): Promise<CodexMcpStatus> {
    if (!name) throw new CodexGlobalError('codex_global_invalid_mcp_name')
    const { data } = await this.#rpc<{
      data: {
        name: string
        serverCapabilities?: object | null
        runtimeStatus?: string | null
        authStatus: CodexMcpStatus['auth']
        tools?: SettingsObject
        toolsError?: string | null
      }[]
    }>('mcpServerStatus/list', { serverName: name, detail: 'toolsAndAuthOnly' })
    const server = data.find((entry) => entry.name === name)
    if (!server) throw new CodexGlobalError('codex_global_not_found', 404)
    return {
      connected: server.runtimeStatus === 'connected' || Boolean(server.serverCapabilities && !server.toolsError),
      auth: server.authStatus,
      tools: Object.keys(server.tools ?? {}).sort(),
    }
  }

  async mcpLogin(name: string) {
    if (typeof name !== 'string' || !name.trim()) throw new CodexGlobalError('codex_global_invalid_mcp_name')
    const { authorizationUrl } = await this.#rpc<{ authorizationUrl: string }>('mcpServer/oauth/login', { name })
    const url = httpUrl(authorizationUrl)
    if (!url) throw new CodexGlobalError('codex_global_rpc_failed', 502)
    return { authorizationUrl: url }
  }

  #marketplaces(catalog: boolean) {
    return this.#rpc<{ marketplaces: Marketplace[]; marketplaceLoadErrors?: unknown[] }>(
      catalog ? 'plugin/list' : 'plugin/installed',
      {},
    )
  }

  async plugins(catalog: boolean): Promise<CodexPlugins> {
    const { marketplaces, marketplaceLoadErrors } = await this.#marketplaces(catalog)
    return {
      plugins: marketplaces.flatMap(({ name, plugins }) =>
        plugins.map((plugin) => ({
          id: plugin.id,
          name: plugin.interface?.displayName || plugin.name,
          description: plugin.interface?.shortDescription ?? undefined,
          version: (plugin.installed ? plugin.localVersion : plugin.version) ?? plugin.version ?? undefined,
          marketplace: name,
          installed: plugin.installed,
          enabled: plugin.enabled,
          available: plugin.availability !== 'DISABLED_BY_ADMIN' && plugin.installPolicy !== 'NOT_AVAILABLE',
        })),
      ),
      loadErrors: marketplaceLoadErrors?.length ?? 0,
    }
  }

  async changePlugin(change: CodexPluginChange) {
    if (change?.action === 'addMarketplace') {
      if (typeof change.source !== 'string' || !change.source.trim() || change.source.length > 4096)
        throw new CodexGlobalError('codex_global_invalid_marketplace')
      await this.#rpc('marketplace/add', { source: change.source.trim() })
      return { ok: true }
    }
    if (!change || typeof change !== 'object' || !('id' in change) || typeof change.id !== 'string' || !change.id)
      throw new CodexGlobalError('codex_global_invalid_action')
    const { marketplaces } = await this.#marketplaces(change.action === 'install')
    const marketplace = marketplaces.find(({ plugins }) => plugins.some((plugin) => plugin.id === change.id))
    const plugin = marketplace?.plugins.find(({ id }) => id === change.id)
    if (!marketplace || !plugin) throw new CodexGlobalError('codex_global_not_found', 404)
    if (change.action === 'install') {
      if (!plugin.installed)
        await this.#rpc('plugin/install', {
          pluginName: plugin.name,
          ...(marketplace.path ? { marketplacePath: marketplace.path } : { remoteMarketplaceName: marketplace.name }),
        })
    } else if (change.action === 'uninstall' && plugin.installed) {
      await this.#rpc('plugin/uninstall', { pluginId: plugin.id })
    } else if (change.action === 'toggle' && plugin.installed && typeof change.enabled === 'boolean') {
      const { revision } = await this.#config()
      await this.#write('plugins.' + JSON.stringify(plugin.id) + '.enabled', change.enabled, revision)
    } else {
      throw new CodexGlobalError('codex_global_invalid_action')
    }
    return { ok: true }
  }

  async #hooks() {
    const { data } = await this.#rpc<{
      data: { hooks: NativeHook[]; warnings?: string[]; errors?: { message: string }[] }[]
    }>('hooks/list', { cwds: this.roots.slice(0, 1) })
    return {
      hooks: data.flatMap(({ hooks }) => hooks.filter((hook) => hook.source !== 'project')),
      warnings: data.flatMap(({ warnings, errors }) => [...(warnings ?? []), ...(errors ?? []).map((e) => e.message)]),
    }
  }

  async hooks(): Promise<CodexHooksSettings> {
    const [{ user, effective, revision }, inventory] = await Promise.all([this.#config(), this.#hooks()])
    const { state: _state, ...inline } = object(user.hooks)
    return {
      revision,
      enabled: object(effective.features).hooks !== false,
      inline: JSON.stringify(inline, null, 2),
      file: this.documents?.hookDocument() ?? null,
      hooks: inventory.hooks.map((hook) => ({
        key: hook.key,
        hash: hook.currentHash,
        event: hook.eventName,
        source: hook.source,
        path: hook.sourcePath,
        command: hook.command ?? (hook.server && hook.tool ? hook.server + ' / ' + hook.tool : hook.handlerType),
        matcher: hook.matcher,
        enabled: hook.enabled,
        managed: hook.isManaged,
        trust: hook.trustStatus,
      })),
      warnings: inventory.warnings,
    }
  }

  async changeHooks(change: CodexHooksChange) {
    switch (change?.action) {
      case 'saveFile': {
        if (!this.documents) throw new CodexGlobalError('codex_global_unsupported', 501)
        const doc = this.documents.hookDocument()
        this.documents.save(doc.entry.id, change.text, change.revision)
        break
      }
      case 'saveInline': {
        const { user, revision } = await this.#config()
        this.#checkRevision(change.revision, revision)
        const definitions = parseCodexSettingsJson(change.text)
        validateCodexHooks(definitions)
        const { state } = object(user.hooks)
        await this.#write('hooks', state ? { ...definitions, state } : definitions, revision)
        break
      }
      case 'toggle': {
        if (typeof change.enabled !== 'boolean') throw new CodexGlobalError('codex_global_invalid_action')
        const { revision } = await this.#config()
        this.#checkRevision(change.revision, revision)
        await this.#write('features.hooks', change.enabled, revision)
        break
      }
      case 'trust':
      case 'toggleHook': {
        const [{ hooks }, { revision }] = await Promise.all([this.#hooks(), this.#config()])
        const hook = hooks.find(({ key }) => key === change.key)
        if (!hook || hook.currentHash !== change.hash) throw new CodexGlobalError('codex_global_changed', 409)
        if (hook.isManaged || hook.source !== 'user') throw new CodexGlobalError('codex_global_read_only', 403)
        const keyPath = 'hooks.state.' + JSON.stringify(hook.key)
        if (change.action === 'trust') await this.#write(keyPath + '.trusted_hash', hook.currentHash, revision)
        else if (typeof change.enabled === 'boolean') await this.#write(keyPath + '.enabled', change.enabled, revision)
        else throw new CodexGlobalError('codex_global_invalid_action')
        break
      }
      default:
        throw new CodexGlobalError('codex_global_invalid_action')
    }
    return { ok: true }
  }
}
