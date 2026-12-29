import { useEffect, useState } from 'react'
import {
  deriveMemoTitle,
  type CascadeMemosResponse,
  type MemoItem,
  type MemoTarget,
  type MemoTargetSnapshot,
} from '@aiveos/protocol'
import { ChevronRight, Folder, MessageCircleMore, Plus, Server, StickyNote } from 'lucide-react'
import { api } from '../../lib/api'
import { useMemoStore } from '../../lib/memos'
import { useWorkbenchStore } from '../../lib/workbench'
import { MemoCard } from './MemoCard'

export function MemoCascadeSection({
  runnerId,
  runnerLabel,
  projectPath,
  sessionId,
  sessionTitle,
  onNavigateTarget,
}: {
  runnerId: string
  runnerLabel?: string
  projectPath?: string
  sessionId?: string
  sessionTitle?: string
  onNavigateTarget?: (item: MemoItem) => void
}) {
  const revision = useMemoStore((s) => s.revision)
  const openCreateSheet = useMemoStore((s) => s.openCreateSheet)
  const openMemoSheet = useMemoStore((s) => s.openMemoSheet)
  const rememberMemos = useMemoStore((s) => s.rememberMemos)
  const openMemoTab = useWorkbenchStore((s) => s.openMemoTab)

  const [data, setData] = useState<CascadeMemosResponse>({ session: [], project: [], runner: [] })
  const [loading, setLoading] = useState(false)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})

  useEffect(() => {
    if (!runnerId || revision < 0) return
    const controller = new AbortController()
    setLoading(true)
    void api
      .cascadeMemos(
        { runnerId, projectPath: projectPath || undefined, sessionId: sessionId || undefined },
        controller.signal,
      )
      .then((res) => {
        if (controller.signal.aborted) return
        setData(res)
        rememberMemos([...res.session, ...res.project, ...res.runner])
      })
      .catch(() => {
        if (!controller.signal.aborted) setData({ session: [], project: [], runner: [] })
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [runnerId, projectPath, sessionId, revision, rememberMemos])

  const projectName = projectPath?.split(/[\\/]/).filter(Boolean).pop()
  const tiers: {
    key: 'session' | 'project' | 'runner'
    label: string
    icon: typeof Server
    items: MemoItem[]
    target?: MemoTarget
    snapshot?: MemoTargetSnapshot
  }[] = [
    ...(sessionId
      ? [
          {
            key: 'session' as const,
            label: '当前会话',
            icon: MessageCircleMore,
            items: data.session,
            target: { type: 'session' as const, runnerId, sessionId },
            snapshot: { runnerName: runnerLabel, projectPath, projectName, sessionTitle },
          },
        ]
      : []),
    ...(projectPath
      ? [
          {
            key: 'project' as const,
            label: projectName ? `项目 · ${projectName}` : '所属项目',
            icon: Folder,
            items: data.project,
            target: { type: 'project' as const, runnerId, projectPath },
            snapshot: { runnerName: runnerLabel, projectPath, projectName },
          },
        ]
      : []),
    {
      key: 'runner' as const,
      label: runnerLabel ? `机器 · ${runnerLabel}` : '所属机器',
      icon: Server,
      items: data.runner,
      target: { type: 'runner' as const, runnerId },
      snapshot: { runnerName: runnerLabel },
    },
  ]

  const totalCount = data.session.length + data.project.length + data.runner.length
  const activeContext = { runnerId, cwd: projectPath, threadId: sessionId }

  return (
    <section className="space-y-2" aria-label="上下文关联备忘录">
      <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <StickyNote className="size-3.5 text-amber-300" strokeWidth={1.6} />
          关联备忘录
        </span>
        <span className="rounded-full bg-secondary px-1.5 py-0.5 text-[10px] text-foreground tabular-nums">
          {loading && totalCount === 0 ? '…' : totalCount}
        </span>
      </div>

      <div className="space-y-1.5">
        {tiers.map((tier) => {
          const Icon = tier.icon
          const isOpen = collapsed[tier.key] !== true
          return (
            <div key={tier.key} className="rounded-lg border border-border/60 bg-background/40">
              <div className="flex items-center gap-1 px-2 py-1.5">
                <button
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() => setCollapsed((prev) => ({ ...prev, [tier.key]: isOpen }))}
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[11px] font-medium text-foreground/85 hover:text-foreground"
                >
                  <ChevronRight
                    className={`size-3 shrink-0 text-muted-foreground transition-transform ${isOpen ? 'rotate-90' : ''}`}
                    strokeWidth={1.7}
                  />
                  <Icon className="size-3 shrink-0 text-muted-foreground" strokeWidth={1.7} />
                  <span className="min-w-0 flex-1 truncate">{tier.label}</span>
                  <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">{tier.items.length}</span>
                </button>
                {tier.target &&
                  (() => {
                    const target = tier.target
                    return (
                      <button
                        type="button"
                        title={`给「${tier.label}」添加备忘录`}
                        aria-label={`给「${tier.label}」添加备忘录`}
                        onClick={() =>
                          openCreateSheet({
                            target,
                            targetSnapshot: tier.snapshot,
                          })
                        }
                        className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground"
                      >
                        <Plus className="size-3" strokeWidth={1.8} />
                      </button>
                    )
                  })()}
              </div>
              {isOpen && tier.items.length > 0 && (
                <div className="space-y-1.5 border-t border-border/50 p-1.5">
                  {tier.items.map((item) => (
                    <MemoCard
                      key={item.id}
                      item={item}
                      showTarget={false}
                      compact
                      activeContext={activeContext}
                      onOpen={(entry) => openMemoSheet(entry.id, entry)}
                      onOpenTab={(entry, split) =>
                        openMemoTab(
                          { memoId: entry.id, title: deriveMemoTitle(entry.content, entry.title) },
                          split ? { split: true } : undefined,
                        )
                      }
                      onNavigateTarget={onNavigateTarget}
                    />
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}
