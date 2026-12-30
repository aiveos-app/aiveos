import { Activity, AlertTriangle, Clock3, FileText, Folder, GitBranch } from 'lucide-react'
import type { PlanStep } from '@aiveos/protocol'
import type { SessionArtifact } from '../../../lib/artifacts'
import { isActiveSessionStatus, isBotWorkspaceCwd, sessionBaseDir } from '../../../lib/desktopSessions'
import type { WorkbenchApproval, WorkbenchSession } from '../../../lib/workbenchRunners'
import { useWorkbenchStore } from '../../../lib/workbench'
import PlanCard from '../../PlanCard'
import ProviderIcon from '../../ProviderIcon'
import { SessionMark } from '../../SessionColors'
import { MemoCascadeSection } from '../../memos/MemoCascadeSection'
import CompactSessionRow from '../CompactSessionRow'
import { DesktopSessionMenu } from '../DesktopSessionActions'

export function AuxiliaryOverviewView({
  sessions,
  approvals,
  runnerName,
  scope,
  diffRunnerId,
  diffRoot,
  diff,
  plan,
  artifacts,
  loading,
  error,
  threadId,
  visibleSessions = [],
  onSelectSession,
  onSelectSessionId,
}: {
  sessions: WorkbenchSession[]
  approvals: WorkbenchApproval[]
  runnerName: (id?: string) => string | undefined
  scope: string
  diffRunnerId?: string
  diffRoot: string
  diff: string
  plan: PlanStep[]
  artifacts: SessionArtifact[]
  loading: boolean
  error: boolean
  threadId?: string
  visibleSessions?: { threadId: string; runnerId: string }[]
  onSelectSession: (session: WorkbenchSession) => void
  onSelectSessionId: (id: string, runnerId?: string) => void
}) {
  const openDiffTab = useWorkbenchStore((s) => s.openDiffTab)
  const openArtifactTab = useWorkbenchStore((s) => s.openArtifactTab)

  const visiblePool = sessions.filter((session) => !session.archived && !isBotWorkspaceCwd(session.cwd))
  const activeAgents = visiblePool.filter((session) => isActiveSessionStatus(session.status))
  const sessionKey = (session: WorkbenchSession) => `${session.runnerId ?? scope}:${session.id}`
  const activeIds = new Set(activeAgents.map(sessionKey))
  const recentAgents = visiblePool
    .filter((session) => !activeIds.has(sessionKey(session)))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 8)

  const activeSession = threadId
    ? sessions.find((session) => session.id === threadId && (session.runnerId ?? scope) === scope)
    : undefined

  return (
    <>
      {approvals.length > 0 && (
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
          <ul className="space-y-1.5">
            {approvals.map(({ approval: item, runnerId }) => {
              const matched = sessions.find(
                (session) => session.id === item.threadId && (session.runnerId ?? scope) === runnerId,
              )
              const baseDir = sessionBaseDir(matched?.cwd)

              return (
                <li key={`${runnerId}:${item.requestId}`} className="rounded-lg border border-warning/35 bg-warning/8">
                  <button
                    type="button"
                    onClick={() => onSelectSessionId(item.threadId, runnerId)}
                    title={
                      [matched?.title, runnerName(runnerId), matched?.cwd].filter(Boolean).join(' · ') || undefined
                    }
                    className="relative block w-full rounded-lg px-2.5 py-2 text-left text-xs hover:bg-warning/10"
                  >
                    <SessionMark id={item.threadId} scope={runnerId} />
                    <span className="block truncate font-medium text-warning">
                      {matched?.title || '打开待审批会话'}
                    </span>
                    <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      {baseDir && (
                        <span className="inline-flex max-w-[55%] shrink-0 items-center gap-1 font-mono text-[10px] text-foreground/75">
                          <Folder className="size-2.5 shrink-0 opacity-75" strokeWidth={1.6} />
                          <span className="truncate">{baseDir}</span>
                        </span>
                      )}
                      <span className="min-w-0 flex-1 truncate">{item.reason || '等待授权'}</span>
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      )}

      {(activeAgents.length > 0 || loading || error) && (
        <section className="space-y-2" aria-label="活跃 Agent">
          <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <Activity className="size-3.5 text-success" strokeWidth={1.5} />
              活跃 Agent
            </span>
            <span className="rounded-full bg-secondary px-1.5 py-0.5 text-[10px] text-foreground">
              {activeAgents.length || (loading ? '…' : '–')}
            </span>
          </div>
          {activeAgents.length === 0 ? (
            <p className="rounded-lg border border-border/60 bg-background/40 px-2.5 py-2 text-[11px] text-muted-foreground">
              {loading ? '正在读取 Agent 状态…' : '暂时无法读取 Agent 状态。'}
            </p>
          ) : (
            <ul className="space-y-1">
              {activeAgents.map((agent) => {
                const agentScope = agent.runnerId ?? scope
                const selected = agent.id === threadId && agentScope === scope
                const secondary =
                  !selected &&
                  visibleSessions.some((entry) => entry.threadId === agent.id && entry.runnerId === agentScope)
                const baseDir = sessionBaseDir(agent.cwd)

                return (
                  <li key={sessionKey(agent)}>
                    <DesktopSessionMenu
                      showReveal
                      scope={agent.runnerId}
                      session={agent}
                      trigger={
                        <button
                          type="button"
                          aria-current={selected || undefined}
                          onClick={() => onSelectSession(agent)}
                          title={[agent.title, runnerName(agent.runnerId), agent.cwd].filter(Boolean).join(' · ')}
                          className={`relative flex w-full min-w-0 items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left transition-colors ${
                            selected
                              ? 'workbench-tree-current border-transparent text-foreground'
                              : secondary
                                ? 'workbench-tree-secondary border-transparent text-foreground/95'
                                : 'border-border/60 bg-background/50 text-foreground/75 hover:bg-secondary hover:text-foreground'
                          }`}
                        >
                          <SessionMark id={agent.id} scope={agentScope} edge={selected ? 'right' : 'left'} />
                          <ProviderIcon provider={agent.provider} />
                          <span className="min-w-0 flex-1">
                            <span
                              className={`block truncate text-xs ${selected ? 'font-semibold text-foreground' : ''}`}
                            >
                              {agent.title || '未命名'}
                            </span>
                            {baseDir && (
                              <span className="mt-0.5 flex items-center gap-1 text-[10px] leading-tight text-muted-foreground">
                                <Folder className="size-2.5 shrink-0 opacity-75" strokeWidth={1.6} />
                                <span className="truncate font-mono">{baseDir}</span>
                              </span>
                            )}
                          </span>
                          <span
                            className={`size-2 shrink-0 rounded-full ${
                              agent.status === 'working' ? 'motion-safe:animate-pulse bg-success' : 'bg-warning'
                            }`}
                          />
                        </button>
                      }
                    />
                  </li>
                )
              })}
            </ul>
          )}
        </section>
      )}

      {(recentAgents.length > 0 || loading || error) && (
        <section className="space-y-2" aria-label="最近 Agent">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
            <Clock3 className="size-3.5" strokeWidth={1.5} />
            最近 Agent
          </div>
          {recentAgents.length === 0 ? (
            <p className="rounded-lg border border-border/60 bg-background/40 px-2.5 py-2 text-[11px] text-muted-foreground">
              {loading ? '正在读取最近会话…' : '暂时无法读取最近会话。'}
            </p>
          ) : (
            <ul className="space-y-0.5">
              {recentAgents.map((agent) => {
                const agentScope = agent.runnerId ?? scope
                const selected = agent.id === threadId && agentScope === scope
                const secondary =
                  !selected &&
                  visibleSessions.some((entry) => entry.threadId === agent.id && entry.runnerId === agentScope)

                return (
                  <CompactSessionRow
                    key={sessionKey(agent)}
                    session={agent}
                    scope={agentScope}
                    selected={selected}
                    secondary={secondary}
                    runnerName={runnerName(agent.runnerId)}
                    showDirectory
                    onSelect={() => onSelectSession(agent)}
                  />
                )
              })}
            </ul>
          )}
        </section>
      )}

      {plan.length > 0 && (
        <PlanCard
          steps={plan}
          compact
          onReview={
            threadId
              ? () =>
                  openArtifactTab(
                    {
                      threadId,
                      artifactId: artifacts[0]?.id ?? 'plan:latest',
                      title: artifacts[0]?.title ?? '执行计划',
                      cwd: diffRoot || undefined,
                      runnerId: diffRunnerId ?? scope,
                    },
                    { inSecondary: true },
                  )
              : undefined
          }
        />
      )}

      {threadId && artifacts.length > 0 && (
        <section className="space-y-1.5" aria-label="方案与交付物">
          <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <FileText className="size-3.5 text-primary" strokeWidth={1.6} />
              方案与交付物
            </span>
            <span className="rounded-full bg-secondary px-1.5 py-0.5 text-[10px] text-foreground">
              {artifacts.length}
            </span>
          </div>
          <ul className="space-y-1">
            {artifacts.map((art) => (
              <li key={art.id}>
                <button
                  type="button"
                  onClick={() =>
                    openArtifactTab(
                      {
                        threadId,
                        artifactId: art.id,
                        title: art.title,
                        cwd: diffRoot || undefined,
                        runnerId: diffRunnerId ?? scope,
                      },
                      { inSecondary: true },
                    )
                  }
                  className="flex w-full items-center justify-between gap-2 rounded-lg border border-border/70 bg-background/50 px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-secondary"
                >
                  <span className="min-w-0 flex-1 truncate">{art.title}</span>
                  <span className="shrink-0 text-[10px] text-muted-foreground">v{art.latest.version}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <MemoCascadeSection
        runnerId={scope}
        runnerLabel={runnerName(scope)}
        projectPath={activeSession?.cwd || diffRoot || undefined}
        sessionId={threadId}
        sessionTitle={activeSession?.title}
        onNavigateTarget={(item) => {
          if (item.target.type === 'session') onSelectSessionId(item.target.sessionId, item.target.runnerId)
        }}
      />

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
    </>
  )
}
