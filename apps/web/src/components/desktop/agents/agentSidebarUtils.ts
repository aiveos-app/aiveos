import type { ProviderId, RunnerInfo, SessionSummary } from '@aiveos/protocol'

export type ProviderFilter = 'all' | ProviderId
export type SessionUpdate = (sessions: SessionSummary[], search: string) => SessionSummary[]

export interface SessionListResult {
  key: string
  search: string
  sessions: SessionSummary[]
}

export interface SessionTarget {
  runnerId: string
  threadId: string
}

export interface AgentSidebarProps {
  revealTarget?: SessionTarget
  menuContainer: HTMLElement | null
  activeThreadId: string | null
  visibleThreadIds: string[]
  activeRunnerId?: string
  visibleSessions?: SessionTarget[]
  runners?: RunnerInfo[]
  defaultRunnerId?: string
  requestedTarget?: { scope: string; cwd: string }
  creating: boolean
  setCreating: (creating: boolean) => void
  onSelectSession: (session: SessionSummary, runnerId: string) => void
  onRunnerRenamed: (id: string, name: string) => void
}

export const PROVIDER_NAMES: Record<ProviderId, string> = {
  codex: 'Codex',
  claude: 'Claude',
  opencode: 'OpenCode',
  antigravity: 'Antigravity',
}

export const SESSION_STATUS: Record<SessionSummary['status'], { label: string; color: string }> = {
  idle: { label: '空闲', color: 'bg-muted-foreground/35' },
  working: { label: '运行中', color: 'bg-success motion-safe:animate-pulse' },
  waitingApproval: { label: '等待审批', color: 'bg-warning' },
  waitingInput: { label: '等待输入', color: 'bg-warning' },
  error: { label: '出错', color: 'bg-destructive' },
}

export const AGENT_TOOL_BUTTON =
  'relative flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-40'

export const AGENT_ROW_ACTION =
  'flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-raised hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none'

export const RUNNER_COLLAPSE_KEY = 'aiveos.workbench.runnerCollapse.v1'

export function readGroupExpansion(key: string): Record<string, boolean> {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? '{}')
    return Object.fromEntries(
      Object.entries(stored).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'),
    )
  } catch {
    return {}
  }
}

export function matchesTitle(title: string, query: string) {
  return title.toLocaleLowerCase().includes(query.toLocaleLowerCase())
}
