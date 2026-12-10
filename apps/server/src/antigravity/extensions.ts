import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import type {
  CodexHooksChange,
  CodexHooksSettings,
  CodexMcpSettings,
  CodexPluginChange,
  CodexPlugins,
} from '@aiveos/protocol'
import { antigravityHooks, type AntigravityGlobalStore, CodexGlobalError } from '../agents/codexGlobal.js'
import { FileMcpSettings, httpMcpUrl, serverMap } from '../agents/fileMcpSettings.js'
import { jsonObject, readGlobalJson } from '../agents/globalJson.js'
import { resolveInside } from '../files/workspace.js'

const execute = promisify(execFile)
const PLUGIN_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

function transport(value: unknown): CodexMcpSettings['servers'][number]['transport'] {
  if (!jsonObject(value)) return null
  if (
    typeof value.command === 'string' &&
    value.command.trim() &&
    value.serverUrl === undefined &&
    value.url === undefined
  )
    return 'stdio'
  if (value.command === undefined && httpMcpUrl(value.serverUrl ?? value.url)) return 'http'
  return null
}

export class AntigravityExtensions extends FileMcpSettings {
  readonly #run: (args: string[]) => Promise<string>
  #pluginChange = Promise.resolve()

  constructor(
    private readonly store: AntigravityGlobalStore,
    options: {
      bin?: string | (() => string | undefined)
      proxyEnv?: () => NodeJS.ProcessEnv | undefined
      run?: (args: string[]) => Promise<string>
    } = {},
  ) {
    super((source) => {
      if (source !== undefined) throw new CodexGlobalError('codex_global_invalid_source')
      const directory = store.directory
      resolveInside([path.dirname(directory)], directory)
      const doc = readGlobalJson(directory, 'mcp_config.json', true)
      return {
        doc,
        parent: ['mcpServers'],
        entries: new Map(
          Object.entries(serverMap(doc.data.mcpServers)).map(([name, value]) => [
            name,
            { key: ['mcpServers', name], value, switch: 'disabled' },
          ]),
        ),
      }
    }, transport)
    this.#run =
      options.run ??
      (async (args) => {
        const bin = typeof options.bin === 'function' ? options.bin() : options.bin
        if (!bin) throw new CodexGlobalError('antigravity_global_offline', 503)
        try {
          const { stdout } = await execute(bin, args, {
            cwd: path.dirname(path.dirname(store.directory)),
            env: { ...process.env, ...options.proxyEnv?.(), NO_COLOR: '1' },
            timeout: 50_000,
            maxBuffer: 4 * 1024 * 1024,
            windowsHide: true,
          })
          return stdout
        } catch {
          throw new CodexGlobalError('antigravity_global_cli_failed', 502)
        }
      })
  }

  async plugins(): Promise<CodexPlugins> {
    const raw = await this.#run(['plugin', 'list', '--json'])
    const plugins: CodexPlugins['plugins'] = []
    try {
      const result: unknown = JSON.parse(raw)
      if (!Array.isArray(result)) throw new Error('expected a plugin array')
      for (const item of result) {
        if (!jsonObject(item) || typeof item.name !== 'string' || !PLUGIN_NAME.test(item.name)) continue
        plugins.push({
          id: item.name,
          name: typeof item.displayName === 'string' ? item.displayName : item.name,
          marketplace: typeof item.source === 'string' && /^[a-z0-9-]+$/i.test(item.source) ? item.source : '',
          version: typeof item.version === 'string' ? item.version : undefined,
          description: typeof item.description === 'string' ? item.description : undefined,
          installed: true,
          enabled: item.enabled !== false,
          available: true,
        })
      }
    } catch {
      throw new CodexGlobalError('antigravity_global_cli_failed', 502)
    }
    return { plugins, loadErrors: 0 }
  }

  async changePlugin(change: CodexPluginChange) {
    let args: string[]
    if (change?.action === 'installFromSource') {
      const source = typeof change.source === 'string' ? change.source.trim() : ''
      if (!source || source.startsWith('-') || /[\0\r\n]/.test(source) || source.length > 4096)
        throw new CodexGlobalError('codex_global_invalid_marketplace')
      args = ['plugin', 'install', source]
    } else if (
      (change?.action === 'uninstall' || (change?.action === 'toggle' && typeof change.enabled === 'boolean')) &&
      typeof change.id === 'string' &&
      PLUGIN_NAME.test(change.id)
    ) {
      const action = change.action === 'toggle' ? (change.enabled ? 'enable' : 'disable') : 'uninstall'
      args = ['plugin', action, change.id]
    } else {
      throw new CodexGlobalError('codex_global_invalid_action')
    }
    const write = this.#pluginChange.then(() => this.#run(args))
    this.#pluginChange = write.then(
      () => undefined,
      () => undefined,
    )
    await write
    return { ok: true }
  }

  async hooks(): Promise<CodexHooksSettings> {
    const file = this.store.hookDocument()
    const state: CodexHooksSettings = {
      enabled: false,
      revision: file.revision,
      file,
      inline: '',
      hooks: [],
      warnings: [],
    }
    if (!file.entry.exists) return state
    try {
      state.hooks = antigravityHooks(file.text).hooks.map((hook, index) => ({
        ...hook,
        key: String(index),
        hash: file.revision,
        source: 'user',
        path: file.entry.path,
        managed: false,
        trust: null,
      }))
      state.enabled = state.hooks.some((hook) => hook.enabled)
    } catch {
      state.warnings.push('无法解析 hooks.json，请检查 Hook 名称和事件配置。')
    }
    return state
  }

  async changeHooks(change: CodexHooksChange) {
    const file = this.store.hookDocument()
    if (change?.action === 'saveFile') {
      this.store.save(file.entry.id, change.text, change.revision)
    } else if (change?.action === 'toggleHook' && typeof change.enabled === 'boolean') {
      if (file.revision !== change.hash) throw new CodexGlobalError('codex_global_changed', 409)
      const { definitions, hooks } = antigravityHooks(file.text)
      const hook = hooks.find((_, index) => String(index) === change.key)
      if (!hook) throw new CodexGlobalError('codex_global_not_found', 404)
      const definition = definitions[hook.group]
      if (!jsonObject(definition)) throw new CodexGlobalError('codex_global_invalid_hooks')
      definition.enabled = change.enabled
      this.store.save(file.entry.id, JSON.stringify(definitions, null, 2) + '\n', change.hash)
    } else {
      throw new CodexGlobalError('codex_global_invalid_action')
    }
    return { ok: true }
  }
}
