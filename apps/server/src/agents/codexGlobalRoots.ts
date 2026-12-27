import fs from 'node:fs'
import path from 'node:path'
import { parse, type ParseError } from 'jsonc-parser'
import type { GlobalSettingsAgent } from '@aiveos/protocol'
import { resolveInside } from '../files/workspace.js'
import { opencodeConfigPaths } from '../opencode/configPaths.js'
import { AGY_RULES, MAX_ENTRIES, type GlobalRoot } from './codexGlobalValidation.js'

export function resolveAgentGlobalRoots(
  agent: GlobalSettingsAgent,
  home: string,
  env: NodeJS.ProcessEnv,
): { directory: string; roots: GlobalRoot[] } {
  if (agent === 'opencode') {
    const directory = opencodeConfigPaths(home, env).directory
    const roots: GlobalRoot[] = [
      { key: 'rules', directory, category: 'rules', label: 'OpenCode 规则', names: ['AGENTS.md'] },
      {
        key: 'plugin-hooks',
        directory: path.join(directory, 'plugins'),
        category: 'hooks',
        label: '本地插件',
        within: directory,
        scanDepth: 1,
      },
      ...[
        ['user-skills', directory, 'skills', 'OpenCode 技能'],
        ['legacy-skills', directory, 'skill', 'OpenCode 技能 · skill'],
        ['shared-skills', home, '.agents/skills', '共享技能 · .agents'],
        ...(/^(?:true|1)$/i.test(env.OPENCODE_DISABLE_CLAUDE_CODE ?? '')
          ? []
          : [['claude-skills', home, '.claude/skills', '共享技能 · .claude']]),
      ].map(
        ([key, within, subdir, label]): GlobalRoot => ({
          key,
          directory: path.join(within, subdir),
          label,
          category: 'skills',
          within,
          scanDepth: 6,
        }),
      ),
    ]
    return { directory, roots }
  }

  if (agent === 'antigravity') {
    const gemini = path.resolve(home, '.gemini')
    const directory = path.join(gemini, 'config')
    const roots: GlobalRoot[] = [
      { key: 'rules', directory: gemini, category: 'rules', label: '个人规则（~/.gemini）', names: AGY_RULES },
      {
        key: 'config-rules',
        directory,
        category: 'rules',
        label: '个人规则（~/.gemini/config）',
        names: AGY_RULES,
        within: gemini,
        existingOnly: true,
      },
      {
        key: 'user-rules',
        directory: path.join(directory, 'rules'),
        category: 'rules',
        label: '规则目录（~/.gemini/config/rules）',
        within: gemini,
        scanDepth: 0,
      },
      {
        key: 'hooks',
        directory,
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
        ([key, subdir, label]): GlobalRoot => ({
          key,
          directory: path.join(gemini, subdir),
          label,
          category: 'skills',
          within: gemini,
          scanDepth: 1,
        }),
      ),
    ]
    return { directory, roots }
  }

  const directory = path.resolve(
    (agent === 'claude' ? env.CLAUDE_CONFIG_DIR : env.CODEX_HOME) || path.join(home, '.' + agent),
  )
  if (agent === 'claude') {
    const roots: GlobalRoot[] = [
      { key: 'rules', directory, category: 'rules', label: '用户规则', names: ['CLAUDE.md'] },
      {
        key: 'user-rules',
        directory: path.join(directory, 'rules'),
        category: 'rules',
        label: '用户规则',
        within: directory,
      },
      {
        key: 'user-skills',
        directory: path.join(directory, 'skills'),
        category: 'skills',
        label: '用户技能',
        within: directory,
      },
      {
        key: 'plugins',
        directory: path.join(directory, 'plugins', 'cache'),
        category: 'skills',
        label: '插件技能',
        within: directory,
      },
    ]
    return { directory, roots }
  }

  const roots: GlobalRoot[] = [
    {
      key: 'rules',
      directory,
      category: 'rules',
      label: '全局规则',
      names: ['AGENTS.md', 'AGENTS.override.md'],
    },
    { key: 'hooks', directory, category: 'hooks', label: '全局 Hooks', names: ['hooks.json'] },
    { key: 'skills', directory: path.join(directory, 'skills'), category: 'skills', label: 'Codex 技能' },
    {
      key: 'user-skills',
      directory: path.join(home, '.agents', 'skills'),
      category: 'skills',
      label: '用户技能',
    },
    {
      key: 'plugins',
      directory: path.join(directory, 'plugins', 'cache'),
      category: 'skills',
      label: '插件技能',
    },
    { key: 'memory', directory: path.join(directory, 'memories'), category: 'memory', label: '记忆 v1' },
    { key: 'memory-v2', directory: path.join(directory, 'memories_v2'), category: 'memory', label: '记忆 v2' },
  ]
  return { directory, roots }
}

export function readClaudeSettings(directory: string): { autoMemoryDirectory?: unknown; autoMemoryEnabled?: unknown } {
  const file = resolveInside([directory], path.join(directory, 'settings.json'))
  if (!fs.existsSync(file)) return {}
  const errors: ParseError[] = []
  const value: unknown = parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''), errors, {
    allowTrailingComma: true,
  })
  if (errors.length || !value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid Claude settings')
  return value
}

export function readClaudeMemoryRoots(directory: string, home: string): GlobalRoot[] {
  const { autoMemoryDirectory } = readClaudeSettings(directory)
  if (typeof autoMemoryDirectory === 'string') {
    const expanded = /^[~][\\/]/.test(autoMemoryDirectory)
      ? path.resolve(home, autoMemoryDirectory.slice(2))
      : autoMemoryDirectory
    if (path.isAbsolute(expanded)) {
      return [{ key: 'memory-custom', directory: path.resolve(expanded), category: 'memory', label: '自定义记忆目录' }]
    }
  }
  const projects = resolveInside([directory], path.join(directory, 'projects'))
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
      within: directory,
    }))
}
