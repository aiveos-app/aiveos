import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getStaticTOMLValue, parseTOML } from 'toml-eslint-parser'
import type {
  AgentGlobalCatalog,
  CodexGlobalCatalog,
  CodexGlobalDocument,
  CodexGlobalEntry,
  GlobalSettingsAgent,
} from '@aiveos/protocol'
import { applyEol, detectEol, toLf } from '../files/eol.js'
import { resolveInside } from '../files/workspace.js'
import { readClaudeMemoryRoots, readClaudeSettings, resolveAgentGlobalRoots } from './codexGlobalRoots.js'
import {
  antigravityHooks,
  CodexGlobalError,
  codexGlobalFailure,
  MAX_BYTES,
  MAX_ENTRIES,
  OPENCODE_HOOKS_FILE,
  OPENCODE_PLUGIN_SOURCE,
  parseCodexSettingsJson,
  revision,
  SKIP,
  TEXT_FILE,
  validateCodexHooks,
  validateSkill,
  writeGlobalFile,
  type GlobalRoot,
  type GlobalSkillLocation,
  type GlobalStoreOptions,
} from './codexGlobalValidation.js'

export {
  antigravityHooks,
  CodexGlobalError,
  codexGlobalFailure,
  parseCodexSettingsJson,
  validateCodexHooks,
  writeGlobalFile,
  type GlobalSkillLocation,
}

/** Only the agent's selected documents belong to the settings browser. */
class GlobalDocumentStore {
  readonly directory: string
  readonly #home: string
  readonly #roots: GlobalRoot[]
  readonly #skillLocations?: () => Promise<GlobalSkillLocation[]>

  constructor(
    private readonly agent: GlobalSettingsAgent,
    options: GlobalStoreOptions,
  ) {
    this.#home = options.home ?? os.homedir()
    const env = options.env ?? process.env
    this.#skillLocations = options.skills
    const resolved = resolveAgentGlobalRoots(agent, this.#home, env)
    this.directory = resolved.directory
    this.#roots = resolved.roots
  }

  #root(key: string): GlobalRoot {
    const root =
      this.#roots.find((candidate) => candidate.key === key) ??
      (this.agent === 'claude' && (key === 'memory-custom' || key.startsWith('memory-project:'))
        ? readClaudeMemoryRoots(this.directory, this.#home).find((candidate) => candidate.key === key)
        : undefined)
    if (!root) throw new CodexGlobalError('codex_global_invalid_path', 403)
    return root
  }

  #decode(id: string): { root: GlobalRoot; file: string; relative: string } {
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

  #resolve(root: GlobalRoot, relative: string) {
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

  #flatSkill(root: GlobalRoot, file: string): boolean {
    return this.agent === 'opencode' && path.dirname(file) === root.directory && path.extname(file) === '.md'
  }

  #skillDirectory(root: GlobalRoot, file: string): string | null {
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

  #entry(root: GlobalRoot, file: string, title?: string): CodexGlobalEntry {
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
    root: GlobalRoot,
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
        roots.push(...readClaudeMemoryRoots(this.directory, this.#home))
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
        const { autoMemoryEnabled } = readClaudeSettings(this.directory)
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
    writeGlobalFile(root.directory, file, body)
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
    writeGlobalFile(root.directory, file, Buffer.from(toLf(text), 'utf8'))
    return this.read(this.#entry(root, file).id)
  }
}

export class CodexGlobalStore extends GlobalDocumentStore {
  constructor(options: GlobalStoreOptions = {}) {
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
  constructor(options: GlobalStoreOptions = {}) {
    super('claude', options)
  }

  override async catalog(): Promise<AgentGlobalCatalog> {
    return { configDir: this.directory, ...(await super.catalog()) }
  }
}

export class OpencodeGlobalStore extends GlobalDocumentStore {
  constructor(options: GlobalStoreOptions = {}) {
    super('opencode', options)
  }

  override async catalog(): Promise<AgentGlobalCatalog> {
    return { configDir: this.directory, ...(await super.catalog()) }
  }
}

export class AntigravityGlobalStore extends GlobalDocumentStore {
  constructor(options: GlobalStoreOptions = {}) {
    super('antigravity', options)
  }

  override async catalog(): Promise<AgentGlobalCatalog> {
    return { configDir: this.directory, ...(await super.catalog()) }
  }
}
