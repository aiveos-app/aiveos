import type { Project, ProjectName, SessionStatus, SessionSummary } from '@aiveos/protocol'
import { filePathKey, normalizeFilePath } from './fileLink'

export interface WorkspaceSessionGroup {
  key: string
  path: string
  cwd: string
  name: string
  parent?: string
  sessions: SessionSummary[]
  attention: number
  working: number
}

const BOT_WORKSPACE_SEGMENT = /(?:^|[\\/])bot-workspaces[\\/]bot_[a-zA-Z0-9_-]+(?:[\\/]|$)/i

export function isActiveSessionStatus(status: SessionStatus | undefined) {
  return status === 'working' || status === 'waitingApproval' || status === 'waitingInput'
}

/** Detect an AiveOS Bot isolated workspace path, including cross-instance stateDirs. */
export function isBotWorkspaceCwd(cwd?: string): boolean {
  return Boolean(cwd && BOT_WORKSPACE_SEGMENT.test(cwd.trim()))
}

/** Return the leaf directory name (basedir) of a session working directory. */
export function sessionBaseDir(cwd?: string): string | undefined {
  const trimmed = cwd?.trim()
  if (!trimmed) return undefined
  return trimmed.split(/[\\/]/).filter(Boolean).at(-1) || trimmed
}

function sessionPriority(session: SessionSummary) {
  if (session.status === 'waitingApproval' || session.status === 'waitingInput') return 0
  if (session.status === 'working') return 1
  if (session.pinned) return 2
  return 3
}

function compareSessions(a: SessionSummary, b: SessionSummary) {
  return sessionPriority(a) - sessionPriority(b) || b.updatedAt - a.updatedAt
}

export function groupSessionsByWorkspace(
  sessions: SessionSummary[],
  projects: Project[] = [],
  projectNames: ProjectName[] = [],
): WorkspaceSessionGroup[] {
  const groups = new Map<string, WorkspaceSessionGroup>()
  const customNames = new Map(projectNames.map((item) => [filePathKey(item.path), item.name]))
  const names = new Map(projects.map((item) => [filePathKey(item.path), item.name]))

  function groupFor(cwd: string, name?: string) {
    const key = filePathKey(cwd)
    const existing = groups.get(key)
    if (existing) return existing
    const normalized = normalizeFilePath(cwd.replace(/\\/g, '/'))
    const path = cwd.startsWith('\\\\') ? `/${normalized}` : normalized
    const group: WorkspaceSessionGroup = {
      key,
      path,
      cwd,
      name:
        customNames.get(key) ||
        names.get(key) ||
        name ||
        path.split('/').filter(Boolean).at(-1) ||
        path ||
        '未指定工作目录',
      sessions: [],
      attention: 0,
      working: 0,
    }
    groups.set(key, group)
    return group
  }

  for (const session of [...sessions].sort(compareSessions)) {
    const group = groupFor(session.cwd || '')
    group.sessions.push(session)
    if (sessionPriority(session) === 0) group.attention++
    if (session.status === 'working') group.working++
  }
  for (const project of projects) groupFor(project.path, project.name)

  const result = [...groups.values()]
  const nameCounts = new Map<string, number>()
  for (const group of result) {
    nameCounts.set(group.name, (nameCounts.get(group.name) ?? 0) + 1)
  }
  for (const group of result) {
    if (customNames.has(group.key)) {
      group.parent = group.path
    } else if ((nameCounts.get(group.name) ?? 0) > 1) {
      group.parent = group.path.slice(0, group.path.lastIndexOf('/')) || '/'
    }
  }
  return result
}

/** Compact generated titles for the sidebar while retaining the original title for actions. */
export function sidebarSessionTitle(session: SessionSummary): string {
  const title = (session.title || '').trim().replace(/\s+/g, ' ')
  if (!title || /^untitled$/i.test(title)) return '未命名会话'
  if (/^general conversation greeting[s]?[.!]?$/i.test(title)) return '日常问候'
  if (/^general conversation[.!]?$/i.test(title)) return '日常对话'
  return title
    .replace(/\b([0-9a-f]{8})(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi, '$1…')
    .replace(/(会话\s*|session\s+)([0-9a-f]{8})-[0-9a-f-]{1,27}(?:\.{3}|…)?$/gi, '$1$2…')
}
