import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parse, type ParseError } from 'jsonc-parser'
import { getStaticTOMLValue, parseTOML } from 'toml-eslint-parser'
import { isMap, parseDocument } from 'yaml'
import type {
  AgentGlobalCatalog,
  CodexGlobalCatalog,
  CodexGlobalCategory,
  CodexGlobalDocument,
  CodexGlobalEntry,
  GlobalSettingsAgent,
} from '@aiveos/protocol'
import { applyEol, detectEol, toLf } from '../files/eol.js'
import { resolveInside, WorkspaceError } from '../files/workspace.js'
import { opencodeConfigPaths } from '../opencode/configPaths.js'

const MAX_BYTES = 512 * 1024
const MAX_ENTRIES = 1000
const TEXT_FILE = /\.(?:md|markdown|txt|json|ya?ml|toml|py|sh|ps1|[cm]?js|tsx?|css|html|csv)$/i
const SKIP = new Set(['.git', 'node_modules', '__pycache__'])
const revision = (bytes: Buffer | null) =>
  crypto
    .createHash('sha256')
    .update(bytes === null ? 'missing:' : 'file:')
    .update(bytes ?? '')
    .digest('hex')

function validateSkill(text: string, agent: GlobalSettingsAgent): void {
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

export class CodexGlobalError extends Error {
  constructor(
    readonly code: string,
    readonly status = 400,
  ) {
    super(code)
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

interface Root {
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

type StoreOptions = { home?: string; env?: NodeJS.ProcessEnv; skills?: () => Promise<GlobalSkillLocation[]> }
const AGY_RULES = ['AGENTS.md', 'GEMINI.md']
const OPENCODE_HOOKS_FILE = 'aiveos-hooks.js'
const OPENCODE_PLUGIN_SOURCE = /^(?:[^/]+\.(?:js|ts)|[^/]+\/(?:server|index)\.(?:js|tsx?))$/

/** Only the agent's selected documents belong to the settings browser. */
class GlobalDocumentStore {
  readonly directory: string
  readonly #home: string
  readonly #env: NodeJS.ProcessEnv
  readonly #roots: Root[]
  readonly #skillLocations?: () => Promise<GlobalSkillLocation[]>

  constructor(
    private readonly agent: GlobalSettingsAgent,
    options: StoreOptions,
  ) {
    this.#home = options.home ?? os.homedir()
    this.#env = options.env ?? process.env
    this.#skillLocations = options.skills
    if (agent === 'opencode') {
      this.directory = opencodeConfigPaths(this.#home, this.#env).directory
      this.#roots = [
        { key: 'rules', directory: this.directory, category: 'rules', label: 'OpenCode 规则', names: ['AGENTS.md'] },
        {
          key: 'plugin-hooks',
          directory: path.join(this.directory, 'plugins'),
          category: 'hooks',
          label: '本地插件',
          within: this.directory,
          scanDepth: 1,
        },
        ...[
          ['user-skills', this.directory, 'skills', 'OpenCode 技能'],
          ['legacy-skills', this.directory, 'skill', 'OpenCode 技能 · skill'],
          ['shared-skills', this.#home, '.agents/skills', '共享技能 · .agents'],
          ...(/^(?:true|1)$/i.test(this.#env.OPENCODE_DISABLE_CLAUDE_CODE ?? '')
            ? []
            : [['claude-skills', this.#home, '.claude/skills', '共享技能 · .claude']]),
        ].map(
          ([key, within, subdir, label]): Root => ({
            key,
            directory: path.join(within, subdir),
            label,
            category: 'skills',
            within,
            scanDepth: 6,
          }),
        ),
      ]
      return
    }
    if (agent === 'antigravity') {
      const gemini = path.resolve(this.#home, '.gemini')
      this.directory = path.join(gemini, 'config')
      this.#roots = [
        { key: 'rules', directory: gemini, category: 'rules', label: '个人规则（~/.gemini）', names: AGY_RULES },
        {
          key: 'config-rules',
          directory: this.directory,
          category: 'rules',
          label: '个人规则（~/.gemini/config）',
          names: AGY_RULES,
          within: gemini,
          existingOnly: true,
        },
        {
          key: 'user-rules',
          directory: path.join(this.directory, 'rules'),
          category: 'rules',
          label: '规则目录（~/.gemini/config/rules）',
          within: gemini,
          scanDepth: 0,
        },
        {
          key: 'hooks',
          directory: this.directory,
          category: 'hooks',
          label: '个人 Hooks',
          names: ['hooks.json'],
          within: gemini,
        },
        ...[
          ['user-skills', 'config/skills', '共享技能'],
          ['cli-skills', 'antigravity-cli/skills', 'CLI 技能'],
          ['legacy-skills', 'skills', 'CLI 技能 · .gemini'],
        ].map(
          ([key, subdir, label]): Root => ({
            key,
            directory: path.join(gemini, subdir),
            label,
            category: 'skills',
            within: gemini,
            scanDepth: 1,
          }),
        ),
      ]
      return
    }
    this.directory = path.resolve(
      (agent === 'claude' ? this.#env.CLAUDE_CONFIG_DIR : this.#env.CODEX_HOME) || path.join(this.#home, '.' + agent),
    )
    if (agent === 'claude') {
      this.#roots = [
        { key: 'rules', directory: this.directory, category: 'rules', label: '用户规则', names: ['CLAUDE.md'] },
        {
          key: 'user-rules',
          directory: path.join(this.directory, 'rules'),
          category: 'rules',
          label: '用户规则',
          within: this.directory,
        },
        {
          key: 'user-skills',
          directory: path.join(this.directory, 'skills'),
          category: 'skills',
          label: '用户技能',
          within: this.directory,
        },
        {
          key: 'plugins',
          directory: path.join(this.directory, 'plugins', 'cache'),
          category: 'skills',
          label: '插件技能',
          within: this.directory,
        },
      ]
      return
    }
    this.#roots = [
      {
        key: 'rules',
        directory: this.directory,
        category: 'rules',
        label: '全局规则',
        names: ['AGENTS.md', 'AGENTS.override.md'],
      },
      { key: 'hooks', directory: this.directory, category: 'hooks', label: '全局 Hooks', names: ['hooks.json'] },
      { key: 'skills', directory: path.join(this.directory, 'skills'), category: 'skills', label: 'Codex 技能' },
      {
        key: 'user-skills',
        directory: path.join(this.#home, '.agents', 'skills'),
        category: 'skills',
        label: '用户技能',
      },
      {
        key: 'plugins',
        directory: path.join(this.directory, 'plugins', 'cache'),
        category: 'skills',
        label: '插件技能',
      },
      { key: 'memory', directory: path.join(this.directory, 'memories'), category: 'memory', label: '记忆 v1' },
      { key: 'memory-v2', directory: path.join(this.directory, 'memories_v2'), category: 'memory', label: '记忆 v2' },
    ]
  }

  #claudeSettings(): { autoMemoryDirectory?: unknown; autoMemoryEnabled?: unknown } {
    const file = resolveInside([this.directory], path.join(this.directory, 'settings.json'))
    if (!fs.existsSync(file)) return {}
    const errors: ParseError[] = []
    const value: unknown = parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''), errors, {
      allowTrailingComma: true,
    })
    if (errors.length || !value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('invalid Claude settings')
    return value
  }

  #claudeMemoryRoots(): Root[] {
    const { autoMemoryDirectory } = this.#claudeSettings()
    if (typeof autoMemoryDirectory === 'string') {
      const expanded = /^[~][\\/]/.test(autoMemoryDirectory)
        ? path.resolve(this.#home, autoMemoryDirectory.slice(2))
        : autoMemoryDirectory
      if (path.isAbsolute(expanded)) {
        return [
          { key: 'memory-custom', directory: path.resolve(expanded), category: 'memory', label: '自定义记忆目录' },
        ]
      }
    }
    const projects = resolveInside([this.directory], path.join(this.directory, 'projects'))
    if (!fs.existsSync(projects)) return []
    return fs
      .readdirSync(projects, { withFileTypes: true })
      .filter((project) => project.isDirectory() && !project.name.startsWith('.'))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, MAX_ENTRIES)
      .map(({ name }) => ({
        key: 'memory-project:' + name,
        directory: path.join(projects, name, 'memory'),
        category: 'memory',
        label: '项目记忆 · ' + name,
        within: this.directory,
      }))
  }

  #root(key: string): Root {
    const root =
      this.#roots.find((candidate) => candidate.key === key) ??
      (this.agent === 'claude' && (key === 'memory-custom' || key.startsWith('memory-project:'))
        ? this.#claudeMemoryRoots().find((candidate) => candidate.key === key)
        : undefined)
    if (!root) throw new CodexGlobalError('codex_global_invalid_path', 403)
    return root
  }

  #decode(id: string): { root: Root; file: string; relative: string } {
    let value: unknown
    try {
      if (typeof id !== 'string' || id.length > 4096 || !/^[\w-]+$/.test(id)) throw new Error('id')
      value = JSON.parse(Buffer.from(id, 'base64url').toString('utf8'))
    } catch {
      throw new CodexGlobalError('codex_global_invalid_path', 403)
    }
    if (!Array.isArray(value) || value.length !== 2 || value.some((part) => typeof part !== 'string'))
      throw new CodexGlobalError('codex_global_invalid_path', 403)
    const [key, relative] = value as [string, string]
    const root = this.#root(key)
    if (
      !relative ||
      relative.includes('\\') ||
      relative
        .split('/')
        .some((part) => !part || (part.startsWith('.') && !(root.category === 'skills' && part === '.system')))
    )
      throw new CodexGlobalError('codex_global_invalid_path', 403)
    return this.#resolve(root, relative)
  }

  #resolve(root: Root, relative: string) {
    const segments = relative.split('/')
    if (
      (root.names && !root.names.includes(relative)) ||
      (root.key === 'plugin-hooks' && !OPENCODE_PLUGIN_SOURCE.test(relative)) ||
      (root.key === 'user-rules' && root.scanDepth === 0 && segments.length !== 1)
    )
      throw new CodexGlobalError('codex_global_invalid_path', 403)
    if (
      (root.category === 'memory' || root.key === 'user-rules') &&
      (!/\.md$/i.test(relative) || segments.some((part) => part.startsWith('.')))
    )
      throw new CodexGlobalError('codex_global_invalid_path', 403)
    if (root.category === 'skills' && (!TEXT_FILE.test(relative) || segments.some((part) => SKIP.has(part))))
      throw new CodexGlobalError('codex_global_invalid_path', 403)
    if (root.within) resolveInside([root.within], root.directory)
    const file = resolveInside([root.directory], path.resolve(root.directory, relative))
    if (root.category === 'skills' && !this.#flatSkill(root, file) && !this.#skillDirectory(root, file))
      throw new CodexGlobalError('codex_global_invalid_path', 403)
    return { root, file, relative }
  }

  #flatSkill(root: Root, file: string): boolean {
    return this.agent === 'opencode' && path.dirname(file) === root.directory && path.extname(file) === '.md'
  }

  #skillDirectory(root: Root, file: string): string | null {
    let current = path.dirname(file)
    while (
      current !== root.directory &&
      path.relative(root.directory, current) &&
      !path.relative(root.directory, current).startsWith('..')
    ) {
      const definition = path.join(current, 'SKILL.md')
      resolveInside([root.directory], definition)
      if (
        (root.scanDepth === undefined ||
          path.relative(root.directory, current).split(path.sep).length <= root.scanDepth) &&
        fs.statSync(definition, { throwIfNoEntry: false })?.isFile()
      )
        return current
      current = path.dirname(current)
    }
    return null
  }

  #entry(root: Root, file: string, title?: string): CodexGlobalEntry {
    if (root.within) resolveInside([root.within], root.directory)
    resolveInside([root.directory], file)
    const relativePath = path.relative(root.directory, file).split(path.sep).join('/')
    let stat: fs.Stats | undefined
    try {
      stat = fs.statSync(file)
      if (!stat.isFile()) throw new CodexGlobalError('codex_global_not_file', 400)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    return {
      id: Buffer.from(JSON.stringify([root.key, relativePath])).toString('base64url'),
      category: root.category,
      title: title ?? (path.basename(file) === 'SKILL.md' ? path.basename(path.dirname(file)) : relativePath),
      path: file,
      relativePath,
      source: root.label,
      exists: Boolean(stat),
      bytes: stat?.size ?? 0,
      updatedAt: stat?.mtimeMs ?? 0,
    }
  }

  #walk(
    root: Root,
    directory = root.directory,
    depth = 0,
    results: string[] = [],
    budget = { remaining: 5000 },
    maxDepth = 8,
  ): string[] {
    if (depth > maxDepth || results.length >= MAX_ENTRIES || budget.remaining <= 0) return results
    resolveInside([root.directory], directory)
    if (!fs.existsSync(directory)) return results
    for (const entry of fs
      .readdirSync(directory, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))) {
      if (--budget.remaining < 0 || results.length >= MAX_ENTRIES) break
      if (
        SKIP.has(entry.name) ||
        (entry.name.startsWith('.') && !(root.category === 'skills' && entry.name === '.system'))
      )
        continue
      const full = path.join(directory, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) this.#walk(root, full, depth + 1, results, budget, maxDepth)
      else if (entry.isFile()) {
        const relative = path.relative(root.directory, full).split(path.sep).join('/')
        const matches =
          root.category === 'skills'
            ? TEXT_FILE.test(entry.name)
            : root.key === 'plugin-hooks'
              ? OPENCODE_PLUGIN_SOURCE.test(relative)
              : /\.md$/i.test(entry.name)
        if (matches) results.push(full)
      }
    }
    return results
  }

  async catalog(): Promise<AgentGlobalCatalog> {
    const entries: CodexGlobalEntry[] = []
    const warnings: string[] = []
    for (const root of this.#roots.filter((item) => item.category === 'rules')) {
      for (const name of root.names ?? []) {
        try {
          const entry = this.#entry(root, path.join(root.directory, name), name)
          if (root.existingOnly && !entry.exists) continue
          entries.push(entry)
        } catch {
          warnings.push('无法读取 ' + name + '，请检查文件权限或链接。')
        }
      }
    }
    const roots = this.#roots.filter(
      (item) =>
        item.category === 'memory' ||
        item.key === 'user-rules' ||
        item.key === 'plugin-hooks' ||
        (item.category === 'skills' && item.key !== 'plugins'),
    )
    if (this.agent === 'claude') {
      try {
        roots.push(...this.#claudeMemoryRoots())
      } catch {
        warnings.push('无法读取 Claude Code 的项目记忆目录。')
      }
    }
    for (const root of roots) {
      if (entries.length >= MAX_ENTRIES) break
      try {
        if (root.within) resolveInside([root.within], root.directory)
        const files = this.#walk(root, root.directory, 0, [], { remaining: 5000 }, root.scanDepth)
        for (const file of files) {
          if (entries.length >= MAX_ENTRIES) break
          if (root.category === 'skills' && !this.#flatSkill(root, file)) {
            if (path.basename(file) !== 'SKILL.md' || !this.#skillDirectory(root, file)) continue
          }
          entries.push(this.#entry(root, file))
        }
        if (files.length >= MAX_ENTRIES) warnings.push(`${root.label}文件较多，仅显示前 ${MAX_ENTRIES} 项。`)
      } catch {
        warnings.push(`无法完整读取${root.label}，请检查执行机上的文件权限。`)
      }
    }
    if (this.agent === 'opencode') {
      const root = this.#root('plugin-hooks')
      const file = path.join(root.directory, OPENCODE_HOOKS_FILE)
      if (!entries.some((entry) => entry.path === file)) {
        try {
          entries.push(this.#entry(root, file))
        } catch {
          warnings.push('无法读取 OpenCode 插件目录。')
        }
      }
    }
    if (this.#skillLocations) {
      try {
        for (const skill of await this.#skillLocations()) {
          if (
            skill.scope === 'repo' ||
            !path.isAbsolute(skill.path) ||
            entries.some((entry) => entry.path === skill.path)
          )
            continue
          const root = this.#roots.find(
            (candidate) =>
              candidate.category === 'skills' &&
              !path.relative(candidate.directory, skill.path).startsWith('..') &&
              !path.isAbsolute(path.relative(candidate.directory, skill.path)),
          )
          if (!root) continue
          try {
            entries.push(
              this.#entry(
                root,
                this.#resolve(root, path.relative(root.directory, skill.path).split(path.sep).join('/')).file,
                skill.name,
              ),
            )
          } catch {
            warnings.push(`无法读取技能 ${skill.name}。`)
          }
        }
      } catch {
        warnings.push('暂时无法读取已加载的插件技能，已显示用户技能目录。')
      }
    }
    let memoryEnabled: boolean | null = null
    try {
      if (this.agent === 'claude') {
        const { autoMemoryEnabled } = this.#claudeSettings()
        if (typeof autoMemoryEnabled === 'boolean') memoryEnabled = autoMemoryEnabled
      } else if (this.agent === 'codex') {
        const file = path.join(this.directory, 'config.toml')
        const data = getStaticTOMLValue(parseTOML(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '')) as {
          features?: { memories?: boolean }
        }
        memoryEnabled = typeof data.features?.memories === 'boolean' ? data.features.memories : null
      }
    } catch {
      warnings.push('无法读取记忆功能的全局开关。')
    }
    return { entries, warnings, memoryEnabled }
  }

  read(id: string): CodexGlobalDocument {
    const { root, file, relative } = this.#decode(id)
    const entry = this.#entry(root, file)
    if (
      !entry.exists &&
      (!root.names || root.existingOnly) &&
      !(root.key === 'plugin-hooks' && relative === OPENCODE_HOOKS_FILE)
    )
      throw new CodexGlobalError('codex_global_not_found', 404)
    const bytes = entry.exists ? this.#readBytes(file) : null
    const truncated = entry.bytes > MAX_BYTES
    const text = bytes?.toString('utf8') ?? ''
    const editable = !truncated && (bytes === null || Buffer.from(text, 'utf8').equals(bytes))
    let files: CodexGlobalEntry[] = []
    if (root.category === 'skills' && !this.#flatSkill(root, file)) {
      const directory = this.#skillDirectory(root, file)!
      files = this.#walk(root, directory).map((item) => this.#entry(root, item))
    }
    return { entry, text, truncated, editable, revision: revision(bytes), files }
  }

  hookDocument(): CodexGlobalDocument {
    const root = this.#root('hooks')
    return this.read(this.#entry(root, path.join(root.directory, 'hooks.json')).id)
  }

  #readBytes(file: string): Buffer {
    const handle = fs.openSync(file, 'r')
    try {
      const bytes = Buffer.alloc(Math.min(fs.fstatSync(handle).size, MAX_BYTES))
      const read = fs.readSync(handle, bytes, 0, bytes.length, 0)
      if (bytes.subarray(0, read).includes(0)) throw new CodexGlobalError('codex_global_not_text', 415)
      return bytes.subarray(0, read)
    } finally {
      fs.closeSync(handle)
    }
  }

  save(id: string, text: string, expectedRevision: string): CodexGlobalDocument {
    if (typeof text !== 'string' || text.includes('\0')) throw new CodexGlobalError('codex_global_invalid_text')
    if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) throw new CodexGlobalError('codex_global_too_large', 413)
    const current = this.read(id)
    if (!expectedRevision || expectedRevision !== current.revision)
      throw new CodexGlobalError('codex_global_changed', 409)
    if (!current.editable) throw new CodexGlobalError('codex_global_read_only', 415)
    const { root, file } = this.#decode(id)
    if (root.category === 'skills' && (path.basename(file) === 'SKILL.md' || this.#flatSkill(root, file)))
      validateSkill(text, this.agent)
    if (root.key === 'hooks') {
      if (this.agent === 'antigravity') antigravityHooks(text)
      else validateCodexHooks(parseCodexSettingsJson(text).hooks)
    }
    // Do not turn an absent override into an empty file unless the user saved
    // it explicitly; reads above never create directories or shadow AGENTS.md.
    const bytes = current.entry.exists ? fs.readFileSync(file) : null
    const body = Buffer.from(applyEol(toLf(text), bytes ? detectEol(bytes) : '\n'), 'utf8')
    if (body.length > MAX_BYTES) throw new CodexGlobalError('codex_global_too_large', 413)
    this.#write(root, file, body)
    return this.read(id)
  }

  createSkill(name: string, text: string): CodexGlobalDocument {
    if (typeof name !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(name))
      throw new CodexGlobalError('codex_global_invalid_skill_name')
    if (typeof text !== 'string' || text.includes('\0') || Buffer.byteLength(text) > MAX_BYTES)
      throw new CodexGlobalError('codex_global_invalid_text')
    validateSkill(text, this.agent)
    const root = this.#root('user-skills')
    if (root.within) resolveInside([root.within], root.directory)
    const file = resolveInside([root.directory], path.join(root.directory, name, 'SKILL.md'))
    if (this.agent === 'opencode' && fs.existsSync(path.join(root.directory, name + '.md')))
      throw new CodexGlobalError('codex_global_skill_exists', 409)
    fs.mkdirSync(root.directory, { recursive: true })
    try {
      fs.mkdirSync(path.dirname(file))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST')
        throw new CodexGlobalError('codex_global_skill_exists', 409)
      throw error
    }
    this.#write(root, file, Buffer.from(toLf(text), 'utf8'))
    return this.read(this.#entry(root, file).id)
  }

  #write(root: Root, file: string, bytes: Buffer): void {
    writeGlobalFile(root.directory, file, bytes)
  }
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

export class CodexGlobalStore extends GlobalDocumentStore {
  constructor(options: StoreOptions = {}) {
    super('codex', options)
  }

  get codexHome() {
    return this.directory
  }

  override async catalog(): Promise<CodexGlobalCatalog> {
    return { codexHome: this.directory, ...(await super.catalog()) }
  }
}

export class ClaudeGlobalStore extends GlobalDocumentStore {
  constructor(options: StoreOptions = {}) {
    super('claude', options)
  }

  override async catalog(): Promise<AgentGlobalCatalog> {
    return { configDir: this.directory, ...(await super.catalog()) }
  }
}

export class OpencodeGlobalStore extends GlobalDocumentStore {
  constructor(options: StoreOptions = {}) {
    super('opencode', options)
  }

  override async catalog(): Promise<AgentGlobalCatalog> {
    return { configDir: this.directory, ...(await super.catalog()) }
  }
}

export class AntigravityGlobalStore extends GlobalDocumentStore {
  constructor(options: StoreOptions = {}) {
    super('antigravity', options)
  }

  override async catalog(): Promise<AgentGlobalCatalog> {
    return { configDir: this.directory, ...(await super.catalog()) }
  }
}

export function codexGlobalFailure(error: unknown): { status: number; code: string } {
  if (error instanceof CodexGlobalError) return { status: error.status, code: error.code }
  if (error instanceof WorkspaceError) return { status: error.status, code: 'codex_global_invalid_path' }
  return { status: 500, code: 'codex_global_io_error' }
}
