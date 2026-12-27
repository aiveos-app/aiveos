import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { isMap, parseDocument } from 'yaml'
import type { CodexGlobalCategory, GlobalSettingsAgent } from '@aiveos/protocol'
import { resolveInside, WorkspaceError } from '../files/workspace.js'

export const MAX_BYTES = 512 * 1024
export const MAX_ENTRIES = 1000
export const TEXT_FILE = /\.(?:md|markdown|txt|json|ya?ml|toml|py|sh|ps1|[cm]?js|tsx?|css|html|csv)$/i
export const SKIP = new Set(['.git', 'node_modules', '__pycache__'])
export const AGY_RULES = ['AGENTS.md', 'GEMINI.md']
export const OPENCODE_HOOKS_FILE = 'aiveos-hooks.js'
export const OPENCODE_PLUGIN_SOURCE = /^(?:[^/]+\.(?:js|ts)|[^/]+\/(?:server|index)\.(?:js|tsx?))$/

export interface GlobalRoot {
  key: string
  directory: string
  category: CodexGlobalCategory
  label: string
  within?: string
  names?: readonly string[]
  scanDepth?: number
  /** Secondary compatible locations: only list and open when the file already exists. */
  existingOnly?: boolean
}

export interface GlobalSkillLocation {
  path: string
  name: string
  scope: string
}

export type GlobalStoreOptions = {
  home?: string
  env?: NodeJS.ProcessEnv
  skills?: () => Promise<GlobalSkillLocation[]>
}

export const revision = (bytes: Buffer | null) =>
  crypto
    .createHash('sha256')
    .update(bytes === null ? 'missing:' : 'file:')
    .update(bytes ?? '')
    .digest('hex')

export class CodexGlobalError extends Error {
  constructor(
    readonly code: string,
    readonly status = 400,
  ) {
    super(code)
  }
}

export function validateSkill(text: string, agent: GlobalSettingsAgent): void {
  const header = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)
  const optional = agent === 'claude' || agent === 'opencode'
  if (optional && !header && !/^\uFEFF?---\r?\n/.test(text)) return
  const document = header ? parseDocument(header[1]) : null
  if (!document || document.errors.length || !isMap(document.contents))
    throw new CodexGlobalError('codex_global_invalid_skill')
  for (const key of ['name', 'description']) {
    const value: unknown = document.get(key)
    if (optional && value === undefined) continue
    if (typeof value !== 'string' || !value.trim()) throw new CodexGlobalError('codex_global_invalid_skill')
  }
}

const HOOK_EVENTS = new Set([
  'PreModelRequest',
  'PostModelRequest',
  'PreToolUse',
  'PermissionRequest',
  'PostToolUse',
  'PreCompact',
  'PostCompact',
  'SessionStart',
  'SessionEnd',
  'UserPromptSubmit',
  'SubagentStart',
  'SubagentStop',
  'Stop',
  'Interrupt',
])

export function parseCodexSettingsJson(text: unknown): Record<string, unknown> {
  if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_BYTES)
    throw new CodexGlobalError('codex_global_invalid_text')
  try {
    const result: unknown = JSON.parse(text.replace(/^\uFEFF/, ''))
    if (result && typeof result === 'object' && !Array.isArray(result)) return result as Record<string, unknown>
  } catch {
    // The editor keeps the draft on invalid JSON.
  }
  throw new CodexGlobalError('codex_global_invalid_json')
}

export function validateCodexHooks(definitions: unknown): void {
  if (!definitions || typeof definitions !== 'object' || Array.isArray(definitions))
    throw new CodexGlobalError('codex_global_invalid_hooks')
  for (const [event, groups] of Object.entries(definitions)) {
    if (!HOOK_EVENTS.has(event) || !Array.isArray(groups)) throw new CodexGlobalError('codex_global_invalid_hooks')
    for (const group of groups) {
      if (!group || !Array.isArray(group.hooks) || (group.matcher != null && typeof group.matcher !== 'string'))
        throw new CodexGlobalError('codex_global_invalid_hooks')
      for (const hook of group.hooks) {
        if (
          (hook?.type === 'command' && typeof hook.command === 'string' && hook.command.trim()) ||
          (hook?.type === 'mcp_tool' && typeof hook.server === 'string' && typeof hook.tool === 'string') ||
          hook?.type === 'agent' ||
          hook?.type === 'prompt'
        )
          continue
        throw new CodexGlobalError('codex_global_invalid_hooks')
      }
    }
  }
}

const AGY_TOOL_EVENTS = new Set(['PreToolUse', 'PostToolUse'])
const AGY_EVENTS = new Set(['SessionStart', 'PreInvocation', 'PostInvocation', 'Stop', ...AGY_TOOL_EVENTS])

export function antigravityHooks(text: string) {
  const definitions = parseCodexSettingsJson(text)
  const hooks: { group: string; event: string; command: string; matcher: string | null; enabled: boolean }[] = []
  const invalid = () => new CodexGlobalError('codex_global_invalid_hooks')
  for (const [group, value] of Object.entries(definitions)) {
    if (group === '$schema' && typeof value === 'string') continue
    if (!group.trim() || !value || typeof value !== 'object' || Array.isArray(value)) throw invalid()
    const definition = value as Record<string, unknown>
    if (definition.enabled !== undefined && typeof definition.enabled !== 'boolean') throw invalid()
    for (const [event, entries] of Object.entries(definition)) {
      if (event === 'enabled') continue
      if (!AGY_EVENTS.has(event) || !Array.isArray(entries)) throw invalid()
      const groups = AGY_TOOL_EVENTS.has(event) ? entries : [{ hooks: entries }]
      for (const match of groups) {
        if (!Array.isArray(match?.hooks) || (match.matcher !== undefined && typeof match.matcher !== 'string'))
          throw invalid()
        for (const handler of match.hooks) {
          if (
            (handler?.type !== undefined && handler.type !== 'command') ||
            typeof handler?.command !== 'string' ||
            !handler.command.trim() ||
            (handler.timeout !== undefined && (!Number.isInteger(handler.timeout) || handler.timeout < 1))
          )
            throw invalid()
          hooks.push({
            group,
            event,
            command: handler.command,
            matcher: match.matcher ?? null,
            enabled: definition.enabled !== false,
          })
        }
      }
    }
  }
  return { definitions, hooks }
}

export function writeGlobalFile(directory: string, file: string, bytes: Buffer): void {
  resolveInside([directory], file)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  resolveInside([directory], file)
  const temporary = path.join(path.dirname(file), `.aiveos-${crypto.randomBytes(12).toString('hex')}.tmp`)
  try {
    const mode = fs.existsSync(file) ? fs.statSync(file).mode : 0o600
    fs.writeFileSync(temporary, bytes, { flag: 'wx', mode })
    fs.renameSync(temporary, file)
  } finally {
    fs.rmSync(temporary, { force: true })
  }
}

export function codexGlobalFailure(error: unknown): { status: number; code: string } {
  if (error instanceof CodexGlobalError) return { status: error.status, code: error.code }
  if (error instanceof WorkspaceError) return { status: error.status, code: 'codex_global_invalid_path' }
  return { status: 500, code: 'codex_global_io_error' }
}
