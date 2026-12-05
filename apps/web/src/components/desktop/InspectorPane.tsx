import { Activity, AlertTriangle, Clock3, GitBranch, X } from 'lucide-react'
import { useState, type ReactElement } from 'react'
import { ContextMenu } from 'radix-ui'
import { useRenameWorkbenchSession, type WorkbenchApproval, type WorkbenchSession } from '../../lib/workbenchRunners'
import { useRunnerId } from '../../lib/runnerScope'
import { useMountedChat } from '../../lib/store'
import { useWorkbenchStore } from '../../lib/workbench'
import { isActiveSessionStatus, sidebarSessionTitle } from '../../lib/desktopSessions'
import { relativeTime } from '../../lib/format'
import PlanCard from '../PlanCard'
import ProviderIcon from '../ProviderIcon'
import SessionRenameSheet from '../SessionRenameSheet'
import WorkbenchContextMenu, { MENU_ITEM } from './WorkbenchContextMenu'

export default function InspectorPane({
  menuContainer,
  sessions,
  approvals,
  runnerName,
  diffRunnerId,
  diffRoot,
  loading,
  error,
  threadId,
  onSelectSession,
  onSelectSessionId,
}: {
  menuContainer: HTMLElement | null
  sessions: WorkbenchSession[]
  approvals: WorkbenchApproval[]
  runnerName: (id?: string) => string | undefined
  diffRunnerId?: string
  diffRoot: string
  loading: boolean
  error: boolean
  threadId?: string
  onSelectSession: (session: WorkbenchSession) => void
  onSelectSessionId: (id: string, runnerId?: string) => void
}) {
  const inspectorOpen = useWorkbenchStore((s) => s.inspectorOpen)
  const setInspectorOpen = useWorkbenchStore((s) => s.setInspectorOpen)
  const openDiffTab = useWorkbenchStore((s) => s.openDiffTab)
  const renameSession = useRenameWorkbenchSession()
  const [renaming, setRenaming] = useState<{ scope: string; session: WorkbenchSession }>()

  const scope = useRunnerId()
  const diff = useMountedChat(threadId, (s) => s.diff)
  const plan = useMountedChat(threadId, (s) => s.plan)

  if (!inspectorOpen) return null

  const activeAgents = sessions.filter((session) => isActiveSessionStatus(session.status))
  const sessionKey = (session: WorkbenchSession) => `${session.runnerId ?? scope}:${session.id}`
  const activeIds = new Set(activeAgents.map(sessionKey))
  const recentAgents = sessions
    .filter((session) => !session.archived && !activeIds.has(sessionKey(session)))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 5)

  function sessionMenu(session: WorkbenchSession, trigger: ReactElement) {
    return (
      <WorkbenchContextMenu label="会话操作" trigger={trigger} container={menuContainer}>
        <ContextMenu.Item
          className={MENU_ITEM}
          onSelect={() => setRenaming({ scope: session.runnerId ?? scope, session })}
        >
          重命名
        </ContextMenu.Item>
      </WorkbenchContextMenu>
    )
  }

  return (
    <aside
      aria-label="检查器"
      className="flex w-[248px] shrink-0 flex-col border-l border-border bg-[var(--workbench-sidebar)]"
    >
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-border px-3">
        <span className="text-xs font-medium tracking-wide text-foreground">检查器</span>
        <button
          type="button"
          onClick={() => setInspectorOpen(false)}
          aria-label="关闭检查器"
          className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        >
          <X className="size-3.5" strokeWidth={1.5} />
        </button>
      </div>

      <div className="scroll-y min-h-0 flex-1 space-y-4 p-3">
        {/* Pending Approvals */}
        <section className="space-y-2">
          <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <AlertTriangle className="size-3.5 text-warning" strokeWidth={1.5} />
              待审批
            </span>
            <span className="rounded-full bg-secondary px-1.5 py-0.5 text-[10px] text-foreground">
              {approvals.length}
            </span>
          </div>
          {approvals.length === 0 ? (
            <p className="rounded-lg border border-border/60 bg-background/40 px-2.5 py-2 text-[11px] text-muted-foreground">
              当前没有待审批请求。
            </p>
          ) : (
            <ul className="space-y-1.5">
              {approvals.map(({ approval: item, runnerId }) => (
                <li key={`${runnerId}:${item.requestId}`} className="rounded-lg border border-warning/35 bg-warning/8">
                  <button
                    type="button"
                    onClick={() => onSelectSessionId(item.threadId, runnerId)}
                    title={runnerName(runnerId)}
                    className="block w-full rounded-lg px-2.5 py-2 text-left text-xs hover:bg-warning/10"
                  >
                    <span className="block truncate font-medium text-warning">
                      {sessions.find(
                        (session) => session.id === item.threadId && (session.runnerId ?? scope) === runnerId,
                      )?.title || '打开待审批会话'}
                    </span>
                    <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                      {item.reason || '等待授权'}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Active Agents */}
        <section className="space-y-2" aria-label="活跃 Agent">
          <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <Activity className="size-3.5 text-success" strokeWidth={1.5} />
              活跃 Agent
            </span>
            <span className="rounded-full bg-secondary px-1.5 py-0.5 text-[10px] text-foreground">
              {activeAgents.length || (loading ? '…' : error ? '–' : 0)}
            </span>
          </div>
          {activeAgents.length === 0 ? (
            <p className="rounded-lg border border-border/60 bg-background/40 px-2.5 py-2 text-[11px] text-muted-foreground">
              {loading ? '正在读取 Agent 状态…' : error ? '暂时无法读取 Agent 状态。' : '所有 Agent 均处于空闲状态。'}
            </p>
          ) : (
            <ul className="space-y-1">
              {activeAgents.map((agent) => (
                <li key={sessionKey(agent)}>
                  {sessionMenu(
                    agent,
                    <button
                      type="button"
                      onClick={() => onSelectSession(agent)}
                      title={[agent.title, runnerName(agent.runnerId)].filter(Boolean).join(' · ')}
                      className="flex w-full min-w-0 items-center gap-2 rounded-lg border border-border/60 bg-background/50 px-2.5 py-1.5 text-left transition-colors hover:bg-secondary"
                    >
                      <ProviderIcon provider={agent.provider} />
                      <span className="min-w-0 flex-1 truncate text-xs text-foreground">{agent.title || '未命名'}</span>
                      <span
                        className={`size-2 shrink-0 rounded-full ${
                          agent.status === 'working' ? 'motion-safe:animate-pulse bg-success' : 'bg-warning'
                        }`}
                      />
                    </button>,
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="space-y-2" aria-label="最近 Agent">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
            <Clock3 className="size-3.5" strokeWidth={1.5} />
            最近 Agent
          </div>
          {recentAgents.length === 0 ? (
            <p className="rounded-lg border border-border/60 bg-background/40 px-2.5 py-2 text-[11px] text-muted-foreground">
              {loading ? '正在读取最近会话…' : error ? '暂时无法读取最近会话。' : '暂无最近会话。'}
            </p>
          ) : (
            <ul className="space-y-0.5">
              {recentAgents.map((agent) => (
                <li key={sessionKey(agent)}>
                  {sessionMenu(
                    agent,
                    <button
                      type="button"
                      onClick={() => onSelectSession(agent)}
                      title={[agent.title || '未命名会话', runnerName(agent.runnerId), agent.cwd]
                        .filter(Boolean)
                        .join(' · ')}
                      aria-current={(agent.id === threadId && (agent.runnerId ?? scope) === scope) || undefined}
                      className={`flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors ${agent.id === threadId && (agent.runnerId ?? scope) === scope ? 'bg-secondary' : 'hover:bg-secondary/60'}`}
                    >
                      <ProviderIcon provider={agent.provider} className="size-4" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-xs text-foreground/90">{sidebarSessionTitle(agent)}</span>
                        <span className="block truncate text-[10px] leading-tight text-muted-foreground">
                          {relativeTime(agent.updatedAt)}
                        </span>
                      </span>
                    </button>,
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Current Plan */}
        {plan.length > 0 && <PlanCard steps={plan} compact />}

        {/* Workspace Diff Quick Action */}
        <section className="space-y-2">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
            <GitBranch className="size-3.5" strokeWidth={1.5} />
            代码改动
          </div>
          <button
            type="button"
            disabled={!diffRoot}
            onClick={() =>
              openDiffTab({ path: diffRoot, directory: true, runnerId: diffRunnerId }, { inSecondary: true })
            }
            className="flex w-full items-center justify-between rounded-lg border border-border/70 bg-background/50 px-2.5 py-2 text-xs text-foreground transition-colors hover:bg-secondary"
          >
            <span>分屏查看工作区改动</span>
            {diff ? <span className="size-1.5 rounded-full bg-warning" /> : null}
          </button>
        </section>
      </div>
      {renaming && (
        <SessionRenameSheet
          title={renaming.session.title}
          onClose={() => setRenaming(undefined)}
          onRename={async (title) => {
            await renameSession(renaming.scope, renaming.session.id, title)
            setRenaming(undefined)
          }}
        />
      )}
    </aside>
  )
}
