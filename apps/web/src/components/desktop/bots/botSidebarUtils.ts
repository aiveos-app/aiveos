import type { BotAction, BotAttentionItem, BotSummary, RunnerInfo, SessionStatus } from '@aiveos/protocol'
import type { WorkbenchApproval, WorkbenchSession } from '../../../lib/workbenchRunners'

export type PermissionTier = 'observe' | 'read' | 'send'
export type BotRowStatus = SessionStatus | 'disabled' | 'offline'

export interface DesktopBotsSidebarProps {
  mobile?: boolean
  visible?: boolean
  runners: RunnerInfo[]
  defaultRunnerId: string
  activeThreadId?: string | null
  revealTarget?: { threadId: string; seq: number }
  sessions: WorkbenchSession[]
  approvals: WorkbenchApproval[]
  runnerName: (id?: string) => string | undefined
  onSelectSessionId: (id: string, runnerId?: string) => void
  onOpenBotChat: (chat: {
    sessionId: string
    title: string
    provider: string
    cwd: string
    status?: SessionStatus
    icon?: string
    runnerId?: string
  }) => void
  onSyncBotTab?: (chat: { sessionId: string; title: string; icon?: string; runnerId?: string }) => void
  onCloseBotTab?: (chat: { sessionId: string; runnerId?: string }) => void
}

export const PERMISSION_TIERS: { id: PermissionTier; label: string; desc: string; actions: BotAction[] }[] = [
  {
    id: 'observe',
    label: '仅看状态',
    desc: '只盯运行中、待审批和异常，不读聊天内容',
    actions: ['observe'],
  },
  {
    id: 'read',
    label: '只读总结',
    desc: '读状态和对话记录用于总结排障，绝不改会话',
    actions: ['observe', 'read'],
  },
  {
    id: 'send',
    label: '可代发消息',
    desc: '在只读基础上，可向授权会话发送续接指令',
    actions: ['observe', 'read', 'send'],
  },
]

export const KIND_BADGE: Record<BotAttentionItem['kind'], { label: string; cls: string }> = {
  approval: { label: '待审批', cls: 'bg-warning/15 text-warning border-warning/35' },
  waiting_input: { label: '待回答', cls: 'bg-warning/15 text-warning border-warning/35' },
  error: { label: '异常', cls: 'bg-destructive/15 text-destructive border-destructive/35' },
  offline: { label: '离线', cls: 'bg-muted text-muted-foreground border-border' },
  completed: { label: '待验收', cls: 'bg-success/15 text-success border-success/35' },
}

export const SESSION_DOT: Record<string, string> = {
  working: 'bg-success',
  waitingApproval: 'bg-warning',
  waitingInput: 'bg-warning',
  error: 'bg-destructive',
  idle: 'bg-muted-foreground/45',
}

export const BOT_STATUS_META: Record<
  BotRowStatus,
  { label: string; dotClass?: string; badgeClass?: string; pulse?: boolean }
> = {
  working: {
    label: '运行中',
    dotClass: 'bg-success motion-safe:animate-pulse',
    badgeClass: 'text-success',
    pulse: true,
  },
  waitingApproval: {
    label: '待审批',
    dotClass: 'bg-warning',
    badgeClass: 'text-warning',
  },
  waitingInput: {
    label: '待输入',
    dotClass: 'bg-warning',
    badgeClass: 'text-warning',
  },
  error: {
    label: '出错',
    dotClass: 'bg-destructive',
    badgeClass: 'text-destructive',
  },
  offline: {
    label: '离线',
    dotClass: 'bg-muted-foreground/50',
    badgeClass: 'text-muted-foreground',
  },
  disabled: {
    label: '已停用',
    dotClass: 'bg-muted-foreground/45',
  },
  idle: {
    label: '空闲',
  },
}

export const QUICK_RECENT_DAYS = [1, 3, 7] as const
export const EXTRA_RECENT_DAYS = [15, 30] as const
export const EXTERNAL_TOKEN_TTL_OPTIONS: { days: number; label: string }[] = [
  { days: 1, label: '24 小时' },
  { days: 7, label: '7 天' },
  { days: 30, label: '30 天' },
  { days: 90, label: '90 天' },
]
export const GRANT_TTL_OPTIONS: { days: number | null; label: string }[] = [
  { days: 1, label: '24 小时' },
  { days: 7, label: '7 天' },
  { days: 30, label: '30 天' },
  { days: 90, label: '90 天' },
  { days: null, label: '长期' },
]
export const DAY_MS = 86_400_000

export function formatExpiryCountdown(expiresAt: number | undefined, now = Date.now()): string {
  if (!expiresAt) return '未设置到期'
  const diff = expiresAt - now
  if (diff <= 0) return '已过期'
  const minutes = Math.ceil(diff / 60_000)
  if (minutes < 60) return `剩余 ${minutes} 分钟`
  const hours = Math.ceil(diff / 3_600_000)
  if (hours < 48) return `剩余 ${hours} 小时`
  return `剩余 ${Math.ceil(diff / DAY_MS)} 天`
}
export const ALL_RUNNERS_FILTER = '__all__'
export const CONTEXT_MENU_ITEM_CLASS =
  'flex min-h-7 cursor-default items-center gap-2 rounded-md px-2.5 py-1 text-xs outline-none data-[highlighted]:bg-secondary data-[disabled]:pointer-events-none data-[disabled]:opacity-40'

export function tierFromActions(actions: BotAction[] | undefined): PermissionTier {
  if (!actions?.length) return 'read'
  if (actions.includes('send')) return 'send'
  if (actions.includes('read')) return 'read'
  return 'observe'
}

export function tierLabel(actions: BotAction[]): string {
  if (actions.includes('send')) return '可代发'
  if (actions.includes('read')) return '只读总结'
  return '仅看状态'
}

export function folderTail(cwd: string): string {
  return cwd.split(/[\\/]/).filter(Boolean).at(-1) || cwd
}

export function summarizeBot(bot: BotSummary, runnerName: (id?: string) => string | undefined): string {
  if (!bot.enabled) return '已停用'
  if (!bot.targets.length) return '未授权会话 · 点右侧配置'
  const totalSessions = bot.targets.reduce((sum, t) => sum + t.scope.sessions.length, 0)
  const totalProjects = bot.targets.reduce((sum, t) => sum + (t.scope.projects?.length ?? 0), 0)
  const runnerPart =
    bot.targets.length === 1
      ? bot.targets[0].targetRunnerName || runnerName(bot.targets[0].targetRunnerId) || bot.targets[0].targetRunnerId
      : `${bot.targets.length} 台机器`
  const mergedActions = [...new Set(bot.targets.flatMap((t) => t.actions))]
  const projectPart = totalProjects > 0 ? ` · ${totalProjects} 目录` : ''
  return `${runnerPart} · ${totalSessions} 会话${projectPart} · ${tierLabel(mergedActions)}`
}
