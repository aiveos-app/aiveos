import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import type { CodexMcpSettings, CodexMcpStatus, CodexPluginChange, CodexPlugins } from '@aiveos/protocol'
import { CodexGlobalError, parseCodexSettingsJson } from '../agents/codexGlobal.js'
import { type FileMcpEntry, FileMcpSettings, httpMcpUrl, serverMap } from '../agents/fileMcpSettings.js'
import { editGlobalJson, globalRevision, jsonObject, readGlobalJson } from '../agents/globalJson.js'
import { opencodeConfigPaths } from './configPaths.js'

function transport(value: unknown): CodexMcpSettings['servers'][number]['transport'] {
  if (!jsonObject(value)) return null
  if (
    value.type === 'local' &&
    Array.isArray(value.command) &&
    value.command.every((arg) => typeof arg === 'string') &&
    value.command[0]?.trim()
  )
    return 'stdio'
  if (
    value.type === 'remote' &&
    typeof value.url === 'string' &&
    (httpMcpUrl(value.url) || /^\{(?:env|file):[^}]+\}$/.test(value.url))
  )
    return 'http'
  return null
}

function validPluginEntry(value: unknown, legacy: boolean) {
  const nonempty = (item: unknown): item is string => typeof item === 'string' && Boolean(item.trim())
  if (nonempty(value)) return true
  if (legacy) return Array.isArray(value) && value.length === 2 && nonempty(value[0]) && jsonObject(value[1])
  return jsonObject(value) && nonempty(value.package) && (value.options === undefined || jsonObject(value.options))
}

export class OpencodeExtensions extends FileMcpSettings {
  readonly #files: () => string[]

  constructor(
    options: {
      home?: string
      env?: NodeJS.ProcessEnv
      status?: (name: string) => Promise<CodexMcpStatus>
    } = {},
  ) {
    const { defaults, explicit } = opencodeConfigPaths(options.home ?? os.homedir(), options.env ?? process.env)
    const candidates = [...new Set([...defaults.slice(1), ...(explicit ? [explicit] : [])])]
    const files = () => {
      const existing = candidates.filter((file) => file === explicit || fs.existsSync(file))
      return existing.length ? existing : [defaults[1]]
    }
    super((source) => {
      const sources = files()
      const file = source ?? sources.at(-1)!
      if (!sources.includes(file)) throw new CodexGlobalError('codex_global_invalid_source')
      const doc = readGlobalJson(path.dirname(file), path.basename(file))
      const mcp = serverMap(doc.data.mcp)
      const legacy = Object.entries(mcp).filter(
        ([key, value]) =>
          !['servers', 'timeout'].includes(key) &&
          jsonObject(value) &&
          (transport(value) || typeof value.enabled === 'boolean'),
      )
      const entries = new Map<string, FileMcpEntry>(
        legacy.map(([name, value]) => [name, { key: ['mcp', name], value, switch: 'enabled' }]),
      )
      for (const [name, value] of Object.entries(serverMap(mcp.servers))) {
        entries.set(name, {
          key: ['mcp', 'servers', name],
          value,
          switch: 'disabled',
          fallbackKey: entries.get(name)?.key,
        })
      }
      return {
        doc,
        entries,
        parent: ['mcp', 'servers'],
        sources,
      }
    }, transport)
    this.#files = files
    this.status = options.status
  }

  private readonly status?: (name: string) => Promise<CodexMcpStatus>

  async mcpStatus(name: string, source?: string): Promise<CodexMcpStatus> {
    await this.mcpDocument(name, source)
    if (!this.status) throw new CodexGlobalError('codex_global_status_unavailable', 503)
    return this.status(name)
  }

  async plugins(): Promise<CodexPlugins> {
    return {
      plugins: [],
      loadErrors: 0,
      configurations: this.#files().map((file) => {
        const doc = readGlobalJson(path.dirname(file), path.basename(file))
        const definition =
          doc.data.plugins === undefined && doc.data.plugin !== undefined
            ? { plugin: doc.data.plugin }
            : {
                plugins: doc.data.plugins ?? [],
                ...(doc.data.plugin === undefined ? {} : { plugin: doc.data.plugin }),
              }
        return { path: file, text: JSON.stringify(definition, null, 2), revision: globalRevision([doc.file, doc.raw]) }
      }),
    }
  }

  async changePlugin(change: CodexPluginChange) {
    if (change?.action !== 'saveConfig') throw new CodexGlobalError('codex_global_invalid_action')
    if (!this.#files().includes(change.path)) throw new CodexGlobalError('codex_global_invalid_source')
    const config = parseCodexSettingsJson(change.text)
    if (
      Object.keys(config).some((key) => key !== 'plugins' && key !== 'plugin') ||
      (config.plugins !== undefined &&
        (!Array.isArray(config.plugins) || !config.plugins.every((value) => validPluginEntry(value, false)))) ||
      (config.plugin !== undefined &&
        (!Array.isArray(config.plugin) || !config.plugin.every((value) => validPluginEntry(value, true))))
    )
      throw new CodexGlobalError('codex_global_invalid_plugins')
    const doc = readGlobalJson(path.dirname(change.path), path.basename(change.path))
    const edits = ['plugins', 'plugin']
      .filter((key) => JSON.stringify(doc.data[key]) !== JSON.stringify(config[key]))
      .map((key): [string[], unknown] => [[key], config[key]])
    editGlobalJson(doc, edits, change.revision)
    return { ok: true }
  }
}
