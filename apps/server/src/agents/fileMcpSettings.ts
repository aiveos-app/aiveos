import type { CodexMcpChange, CodexMcpDocument, CodexMcpSettings } from '@aiveos/protocol'
import { CodexGlobalError, parseCodexSettingsJson } from './codexGlobal.js'
import { editGlobalJson, type GlobalJsonFile, globalRevision, type JsonObject, jsonObject } from './globalJson.js'

export type FileMcpEntry = { key: string[]; value: unknown; switch: 'enabled' | 'disabled'; fallbackKey?: string[] }
type Files = {
  doc: GlobalJsonFile
  entries: Map<string, FileMcpEntry>
  parent: string[]
  sources?: string[]
}

export class FileMcpSettings {
  constructor(
    private readonly read: (source?: string) => Files,
    private readonly transport: (value: unknown) => CodexMcpSettings['servers'][number]['transport'],
  ) {}

  async mcp(source?: string): Promise<CodexMcpSettings> {
    const { doc, entries, sources } = this.read(source)
    return {
      revision: globalRevision([doc.file, doc.raw]),
      source: sources ? doc.file : undefined,
      sources,
      servers: [...entries.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, entry]) => ({
          name,
          transport: this.transport(entry.value),
          enabled: !jsonObject(entry.value) || entry.value[entry.switch] !== (entry.switch === 'disabled'),
          editable: true,
        })),
    }
  }

  async mcpDocument(name: string, source?: string): Promise<CodexMcpDocument> {
    const { doc, entries } = this.read(source)
    const entry = entries.get(name)
    if (!entry) throw new CodexGlobalError('codex_global_not_found', 404)
    return { text: JSON.stringify(entry.value, null, 2), revision: globalRevision([doc.file, doc.raw]) }
  }

  async changeMcp(change: CodexMcpChange) {
    if (typeof change?.name !== 'string' || !/^[A-Za-z0-9_-]+$/.test(change.name))
      throw new CodexGlobalError('codex_global_invalid_mcp_name')
    const { name, action } = change
    const { doc, entries, parent } = this.read(change.source)
    if (globalRevision([doc.file, doc.raw]) !== change.revision) throw new CodexGlobalError('codex_global_changed', 409)
    const entry = entries.get(name)
    if (action === 'save' && change.create) {
      if (entry) throw new CodexGlobalError('codex_global_mcp_exists', 409)
    } else if (!entry) {
      throw new CodexGlobalError('codex_global_not_found', 404)
    }
    let edits: [string[], unknown][]
    if (action === 'save') {
      const value = parseCodexSettingsJson(change.text)
      if (!this.transport(value)) throw new CodexGlobalError('codex_global_invalid_mcp')
      edits = [[entry?.key ?? [...parent, name], value]]
    } else if (action === 'remove' && entry) {
      edits = [[entry.key, undefined]]
      if (entry.fallbackKey) edits.push([entry.fallbackKey, undefined])
    } else if (action === 'toggle' && entry && typeof change.enabled === 'boolean' && jsonObject(entry.value)) {
      edits = [[[...entry.key, entry.switch], entry.switch === 'enabled' ? change.enabled : !change.enabled]]
    } else {
      throw new CodexGlobalError('codex_global_invalid_action')
    }
    editGlobalJson(doc, edits, change.revision)
    return { ok: true }
  }
}

export function serverMap(value: unknown): JsonObject {
  if (value === undefined) return {}
  if (!jsonObject(value)) throw new CodexGlobalError('codex_global_config_invalid')
  return value
}

export function httpMcpUrl(value: unknown): boolean {
  if (typeof value !== 'string' || !value.trim()) return false
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol)
  } catch {
    return false
  }
}
