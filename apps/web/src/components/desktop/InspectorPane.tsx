import { useMemo, useRef, useState } from 'react'
import { Activity, Cpu, Users, X } from 'lucide-react'
import type { WorkbenchApproval, WorkbenchSession } from '../../lib/workbenchRunners'
import { extractSessionArtifacts } from '../../lib/artifacts'
import { extractSessionAuxiliary } from '../../lib/auxiliary'
import { useRunnerId } from '../../lib/runnerScope'
import { useMountedChat } from '../../lib/store'
import { useWorkbenchStore } from '../../lib/workbench'
import { AuxiliaryOverviewView } from './inspector/AuxiliaryOverviewView'
import { AuxiliarySubagentsView } from './inspector/AuxiliarySubagentsView'
import { AuxiliaryTasksView } from './inspector/AuxiliaryTasksView'

type InspectorTab = 'overview' | 'agents' | 'tasks'

export default function InspectorPane({
  sessions,
  approvals,
  runnerName,
  diffRunnerId,
  diffRoot,
  loading,
  error,
  threadId,
  visibleSessions,
  onSelectSession,
  onSelectSessionId,
}: {
  sessions: WorkbenchSession[]
  approvals: WorkbenchApproval[]
  runnerName: (id?: string) => string | undefined
  diffRunnerId?: string
  diffRoot: string
  loading: boolean
  error: boolean
  threadId?: string
  visibleSessions?: { threadId: string; runnerId: string }[]
  onSelectSession: (session: WorkbenchSession) => void
  onSelectSessionId: (id: string, runnerId?: string) => void
}) {
  const inspectorOpen = useWorkbenchStore((s) => s.inspectorOpen)
  const inspectorWidth = useWorkbenchStore((s) => s.inspectorWidth)
  const setInspectorOpen = useWorkbenchStore((s) => s.setInspectorOpen)
  const setInspectorWidth = useWorkbenchStore((s) => s.setInspectorWidth)

  const [tab, setTab] = useState<InspectorTab>('overview')
  const resizing = useRef(false)

  const scope = useRunnerId()
  const diff = useMountedChat(threadId, (s) => s.diff)
  const plan = useMountedChat(threadId, (s) => s.plan)
  const items = useMountedChat(threadId, (s) => s.items)
  const artifacts = useMemo(() => extractSessionArtifacts(items, plan), [items, plan])
  const auxiliary = useMemo(() => extractSessionAuxiliary(items), [items])

  if (!inspectorOpen) return null

  const subagentTotal = auxiliary.subagents.length + (auxiliary.swarm?.members.length ?? 0)
  const taskTotal = auxiliary.tasks.length

  function startResize(event: React.PointerEvent<HTMLDivElement>) {
    event.preventDefault()
    resizing.current = true
    const startX = event.clientX
    const startWidth = inspectorWidth
    const onMove = (moveEvent: PointerEvent) => {
      if (!resizing.current) return
      setInspectorWidth(startWidth + (startX - moveEvent.clientX))
    }
    const onUp = () => {
      resizing.current = false
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  return (
    <aside
      aria-label="检查器"
      style={{ width: inspectorWidth }}
      className="relative flex shrink-0 flex-col border-l border-border bg-[var(--workbench-sidebar)]"
    >
      <div
        onPointerDown={startResize}
        title="拖拽调整辅助面板宽度"
        className="absolute inset-y-0 -left-1 z-20 w-2 cursor-col-resize hover:bg-primary/25"
      />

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

      <div
        role="tablist"
        aria-label="辅助面板视图"
        className="grid shrink-0 grid-cols-3 gap-1 border-b border-border/80 bg-background/30 p-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'overview'}
          onClick={() => setTab('overview')}
          className={`flex h-7 items-center justify-center gap-1 rounded-md px-1.5 text-xs font-medium transition-colors ${
            tab === 'overview'
              ? 'bg-background text-foreground shadow-xs'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          <Activity className="size-3 shrink-0" />
          总览
          {approvals.length > 0 && (
            <span className="rounded-full bg-warning/20 px-1 text-[10px] leading-tight text-warning">
              {approvals.length}
            </span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'agents'}
          onClick={() => setTab('agents')}
          className={`flex h-7 items-center justify-center gap-1 rounded-md px-1.5 text-xs font-medium transition-colors ${
            tab === 'agents' ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          <Users className="size-3 shrink-0" />
          代理
          {subagentTotal > 0 && (
            <span
              className={`rounded-full px-1 text-[10px] leading-tight ${
                auxiliary.runningSubagentCount > 0 ? 'bg-success/20 text-success' : 'bg-secondary text-foreground'
              }`}
            >
              {subagentTotal}
            </span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'tasks'}
          onClick={() => setTab('tasks')}
          className={`flex h-7 items-center justify-center gap-1 rounded-md px-1.5 text-xs font-medium transition-colors ${
            tab === 'tasks' ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          <Cpu className="size-3 shrink-0" />
          任务
          {taskTotal > 0 && (
            <span
              className={`rounded-full px-1 text-[10px] leading-tight ${
                auxiliary.runningTaskCount > 0 ? 'bg-success/20 text-success' : 'bg-secondary text-foreground'
              }`}
            >
              {taskTotal}
            </span>
          )}
        </button>
      </div>

      <div className="scroll-y min-h-0 flex-1 space-y-4 p-3">
        {tab === 'agents' ? (
          <AuxiliarySubagentsView subagents={auxiliary.subagents} swarm={auxiliary.swarm} runnerId={scope} />
        ) : tab === 'tasks' ? (
          <AuxiliaryTasksView threadId={threadId} runnerId={scope} tasks={auxiliary.tasks} />
        ) : (
          <AuxiliaryOverviewView
            sessions={sessions}
            approvals={approvals}
            runnerName={runnerName}
            scope={scope}
            diffRunnerId={diffRunnerId}
            diffRoot={diffRoot}
            diff={diff}
            plan={plan}
            artifacts={artifacts}
            loading={loading}
            error={error}
            threadId={threadId}
            visibleSessions={visibleSessions}
            onSelectSession={onSelectSession}
            onSelectSessionId={onSelectSessionId}
          />
        )}
      </div>
    </aside>
  )
}
