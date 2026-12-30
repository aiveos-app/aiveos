import { useMemo, useState } from 'react'
import {
  deriveMemoTitle,
  memoTargetKey,
  type MemoSummary,
  type MemoTarget,
  type MemoTargetSnapshot,
} from '@aiveos/protocol'
import { ChevronRight, Folder, Lock, MessageCircleMore, Plus, Server, NotebookPen } from 'lucide-react'
import { sortMemoSummaries } from '../../lib/memoStoreHelpers'
import { useMemoStore } from '../../lib/memos'
import { useWorkbenchStore } from '../../lib/workbench'
import { MemoCard, type MemoCardItem } from './MemoCard'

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
  onNavigateTarget?: (item: MemoCardItem) => void
}) {
  const summaries = useMemoStore((s) => s.summaries)
  const vault = useMemoStore((s) => s.vault)
  const openSecuritySheet = useMemoStore((s) => s.openSecuritySheet)
  const openCreateSheet = useMemoStore((s) => s.openCreateSheet)
  const openMemoSheet = useMemoStore((s) => s.openMemoSheet)
  const openMemoTab = useWorkbenchStore((s) => s.openMemoTab)

  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})

  // Derived in 0ms from local synced summaries (0 HTTP requests when switching sessions on 4G!)
  const data = useMemo(() => {
    const out: { session: MemoSummary[]; project: MemoSummary[]; runner: MemoSummary[] } = {
      session: [],
      project: [],
      runner: [],
    }
    if (!runnerId || vault.locked) return out
    const runnerKey = memoTargetKey({ type: 'runner', runnerId })
    const projectKey = projectPath ? memoTargetKey({ type: 'project', runnerId, projectPath }) : undefined
    const sessionKey = sessionId ? memoTargetKey({ type: 'session', runnerId, sessionId }) : undefined
    for (const item of Object.values(summaries)) {
      if (item.deletedAt != null) continue
      if (sessionKey && item.targetKey === sessionKey) out.session.push(item)
      else if (projectKey && item.targetKey === projectKey) out.project.push(item)
      else if (item.targetKey === runnerKey) out.runner.push(item)
    }
    out.session.sort(sortMemoSummaries)
    out.project.sort(sortMemoSummaries)
    out.runner.sort(sortMemoSummaries)
    return out
  }, [runnerId, projectPath, sessionId, summaries, vault.locked])

  if (vault.locked) {
    const isSetup = vault.state === 'uninitialized'
    return (
      <section className="space-y-2" aria-label="上下文关联备忘录">
        <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <Lock className="size-3.5 text-amber-300" strokeWidth={1.6} />
            关联备忘录
          </span>
          <span className="rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
            {isSetup ? '待初始化' : '已锁定'}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-amber-500/8 px-2.5 py-2">
          <span className="text-[11px] text-muted-foreground">{isSetup ? '请先设置加密口令' : '加密保险库已锁定'}</span>
          <button
            type="button"
            onClick={() => openSecuritySheet('vault')}
            className="rounded-md bg-amber-500/20 px-2 py-0.5 text-[11px] font-medium text-amber-200 hover:bg-amber-500/30"
          >
            {isSetup ? '设置口令' : '解锁查看'}
          </button>
        </div>
      </section>
    )
  }

  const totalCount = data.session.length + data.project.length + data.runner.length
  if (!totalCount) return null

  const projectName = projectPath?.split(/[\\/]/).filter(Boolean).pop()
  const tiers: {
    key: 'session' | 'project' | 'runner'
    label: string
    icon: typeof Server
    items: MemoSummary[]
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

  const activeContext = { runnerId, cwd: projectPath, threadId: sessionId }

  return (
    <section className="space-y-2" aria-label="上下文关联备忘录">
      <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <NotebookPen className="size-3.5 text-amber-300" strokeWidth={1.6} />
          关联备忘录
        </span>
        <span className="rounded-full bg-secondary px-1.5 py-0.5 text-[10px] text-foreground tabular-nums">
          {totalCount}
        </span>
      </div>

      <div className="space-y-1.5">
        {tiers.map((tier) => {
          if (!tier.items.length) return null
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
                        onClick={() => openCreateSheet({ target, targetSnapshot: tier.snapshot })}
                        className="flex size-5 shrink-0 items-center justify-center rounded text-xs text-muted-foreground hover:bg-secondary hover:text-foreground"
                      >
                        <Plus className="size-3" strokeWidth={1.8} />
                      </button>
                    )
                  })()}
              </div>
              {isOpen && (
                <div className="space-y-1.5 border-t border-border/50 p-1.5">
                  {tier.items.map((item) => (
                    <MemoCard
                      key={item.id}
                      item={item}
                      showTarget={false}
                      compact
                      activeContext={activeContext}
                      onOpen={(entry) => openMemoSheet(entry.id)}
                      onOpenTab={(entry, split) =>
                        openMemoTab(
                          {
                            memoId: entry.id,
                            title: 'content' in entry ? deriveMemoTitle(entry.content, entry.title) : entry.title,
                          },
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
