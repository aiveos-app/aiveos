import type { Project, SessionStatus } from '@aiveos/protocol'
import type { WorkbenchTab } from './workbench'
import { parentPath, workspaceRootFor } from './workspace'

/** The directory used by both the pane's status bar and a terminal opened for it. */
export function paneWorkingDirectory(tab: WorkbenchTab | undefined, workspace: string, projects: Project[]) {
  if (!tab) return workspace || undefined
  switch (tab.kind) {
    case 'preview':
    case 'artifact':
    case 'chat':
      return tab.cwd || undefined
    case 'file':
      return parentPath(tab.path)
    case 'diff':
      if (!tab.path) return workspace || undefined
      if (tab.directory === true) return tab.path
      if (tab.directory === false) return parentPath(tab.path)
      return workspaceRootFor(projects, tab.path)?.path ?? parentPath(tab.path)
    case 'memo':
    case 'settings':
      return undefined
  }
}

const ENGINE_NAMES: Record<string, string> = {
  codex: 'Codex',
  claude: 'Claude Code',
  opencode: 'OpenCode',
  antigravity: 'Antigravity',
}

export function paneEngine(tab: WorkbenchTab | undefined): string {
  if (tab?.kind === 'chat') return tab.provider ? (ENGINE_NAMES[tab.provider] ?? tab.provider) : 'Agent'
  if (tab?.kind === 'preview') return '应用预览'
  if (tab?.kind === 'artifact') return '方案审阅'
  if (tab?.kind === 'memo') return '备忘录'
  if (tab?.kind === 'file') return '文件'
  if (tab?.kind === 'diff') return 'Git'
  if (tab?.kind === 'settings') return '设置'
  return '工作区'
}

export const PANE_STATUS_LABEL: Record<SessionStatus, string> = {
  idle: '空闲',
  working: '执行中',
  waitingApproval: '等待审批',
  waitingInput: '等待输入',
  error: '出错',
}
