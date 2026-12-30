import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import {
  deriveMemoTitle,
  memoTargetKey,
  type MemoItem,
  type MemoSummary,
  type MemoTarget,
  type MemoTargetSnapshot,
  type MemoTargetType,
  type RunnerInfo,
} from '@aiveos/protocol'
import { CloudOff, Download, Lock, Plus, RefreshCw, Search, ShieldCheck, NotebookPen, Trash2, X } from 'lucide-react'
import { api } from '../../lib/api'
import { filterMemoSummaries, sortMemoSummaries } from '../../lib/memoStoreHelpers'
import { formatMemoError, isMemoVaultLockedError, useMemoStore } from '../../lib/memos'
import type { MemoCardItem } from '../memos/MemoCard'
import { MemoVaultLockView } from '../memos/MemoVaultLockView'
import { MEMO_TARGET_META, MemoTargetBadge } from '../memos/memoUiUtils'
import { AGENT_TOOL_BUTTON } from './agents/agentSidebarUtils'
import { DesktopMemosFilterMenu } from './DesktopMemosFilterMenu'
import { DesktopMemosListViews } from './DesktopMemosListViews'

interface FocusMemoContext {
  runnerId: string
  runnerName?: string
  projectPath?: string
  sessionId?: string
  sessionTitle?: string
}

type ListTarget = { target: MemoTarget; snapshot?: MemoTargetSnapshot }

const TYPE_FILTERS: { id: MemoTargetType | 'all'; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'session', label: '会话' },
  { id: 'project', label: '项目' },
  { id: 'runner', label: '机器' },
  { id: 'global', label: '全局' },
]

export default memo(function DesktopMemosSidebar({
  visible,
  initialTarget,
  runners,
  activeMemoId,
  menuContainer,
  focusContext,
  runnerName,
  onOpenMemoTab,
  onNavigateTarget,
}: {
  visible: boolean
  initialTarget?: ListTarget
  runners?: RunnerInfo[]
  activeMemoId?: string | null
  menuContainer?: HTMLElement | null
  focusContext: FocusMemoContext
  runnerName: (id?: string) => string | undefined
  onOpenMemoTab: (item: MemoCardItem, split?: boolean) => void
  onNavigateTarget: (item: MemoCardItem) => void
}) {
  const summaries = useMemoStore((s) => s.summaries)
  const indexLoaded = useMemoStore((s) => s.indexLoaded)
  const vault = useMemoStore((s) => s.vault)
  const trashed = useMemoStore((s) => s.trashed)
  const syncState = useMemoStore((s) => s.syncState)
  const pendingOpsCount = useMemoStore((s) => s.pendingOpsCount)
  const loadIndex = useMemoStore((s) => s.loadIndex)
  const syncDelta = useMemoStore((s) => s.syncDelta)
  const flushOutbox = useMemoStore((s) => s.flushOutbox)
  const createMemo = useMemoStore((s) => s.createMemo)
  const lockVault = useMemoStore((s) => s.lockVault)
  const markVaultLocked = useMemoStore((s) => s.markVaultLocked)
  const openSecuritySheet = useMemoStore((s) => s.openSecuritySheet)

  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [deepMatches, setDeepMatches] = useState<MemoSummary[]>([])
  const [filter, setFilter] = useState<MemoTargetType | 'all' | ListTarget>(initialTarget ?? 'all')
  const typeFilter = typeof filter === 'string' ? filter : filter.target.type
  const targetKey = typeof filter === 'string' ? undefined : memoTargetKey(filter.target)
  const [runnerFilter, setRunnerFilter] = useState('')
  const [tagFilter, setTagFilter] = useState('')
  const [onlyPinned, setOnlyPinned] = useState(false)
  const [viewMode, setViewMode] = useState<'timeline' | 'category' | 'tree'>('timeline')

  useEffect(() => {
    if (!visible) return
    if (!indexLoaded) void loadIndex()
    else if (!vault.locked) void syncDelta()
  }, [visible, indexLoaded, vault.locked, loadIndex, syncDelta])

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query.trim()), 260)
    return () => clearTimeout(timer)
  }, [query])

  useEffect(() => {
    if (!visible || vault.locked || !debouncedQuery) {
      setDeepMatches([])
      return
    }
    const controller = new AbortController()
    void api
      .memoSummaries(
        {
          targetKey,
          type: typeFilter === 'all' ? undefined : typeFilter,
          runnerId: runnerFilter || undefined,
          tag: tagFilter || undefined,
          q: debouncedQuery,
          pinned: onlyPinned ? true : undefined,
          limit: 100,
        },
        controller.signal,
      )
      .then(({ data }) => {
        if (!controller.signal.aborted) setDeepMatches(data)
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        if (isMemoVaultLockedError(err)) markVaultLocked()
      })
    return () => controller.abort()
  }, [
    visible,
    vault.locked,
    debouncedQuery,
    targetKey,
    typeFilter,
    runnerFilter,
    tagFilter,
    onlyPinned,
    markVaultLocked,
  ])

  const items = useMemo(() => {
    const local = filterMemoSummaries(summaries, {
      targetKey,
      type: typeFilter,
      runnerId: runnerFilter || undefined,
      tag: tagFilter || undefined,
      q: query.trim() || undefined,
      onlyPinned,
    })
    if (!debouncedQuery || debouncedQuery !== query.trim() || deepMatches.length === 0) return local
    const seen = new Set(local.map((m) => m.id))
    const merged = [
      ...local,
      ...deepMatches.filter((m) => summaries[m.id] && !seen.has(m.id) && (!targetKey || m.targetKey === targetKey)),
    ]
    merged.sort(sortMemoSummaries)
    return merged
  }, [summaries, targetKey, typeFilter, runnerFilter, tagFilter, query, debouncedQuery, deepMatches, onlyPinned])

  const resolveInstantTarget = useCallback((): ListTarget => {
    if (typeof filter !== 'string') return filter
    const rName = focusContext.runnerName || runnerName(focusContext.runnerId)
    const pName = focusContext.projectPath?.split(/[\\/]/).filter(Boolean).pop()
    const preferred = typeFilter === 'all' ? 'session' : typeFilter

    if (preferred === 'session' && focusContext.sessionId) {
      return {
        target: { type: 'session', runnerId: focusContext.runnerId, sessionId: focusContext.sessionId },
        snapshot: {
          runnerName: rName,
          projectPath: focusContext.projectPath,
          projectName: pName,
          sessionTitle: focusContext.sessionTitle,
        },
      }
    }
    if ((preferred === 'project' || preferred === 'session') && focusContext.projectPath) {
      return {
        target: { type: 'project', runnerId: focusContext.runnerId, projectPath: focusContext.projectPath },
        snapshot: { runnerName: rName, projectPath: focusContext.projectPath, projectName: pName },
      }
    }
    if (preferred === 'runner' && focusContext.runnerId) {
      return {
        target: { type: 'runner', runnerId: focusContext.runnerId },
        snapshot: { runnerName: rName },
      }
    }
    return { target: { type: 'global' } }
  }, [filter, focusContext, runnerName, typeFilter])

  const handleInstantCreate = useCallback(async () => {
    if (creating || vault.locked) return
    setCreating(true)
    setError(null)
    try {
      const { target, snapshot } = resolveInstantTarget()
      const created = await createMemo({ target, targetSnapshot: snapshot, content: '' })
      onOpenMemoTab(created, false)
    } catch (err) {
      setError(formatMemoError(err, '创建备忘录失败'))
    } finally {
      setCreating(false)
    }
  }, [createMemo, creating, onOpenMemoTab, resolveInstantTarget, vault.locked])

  const activeContext = useMemo(
    () => ({
      runnerId: focusContext.runnerId,
      cwd: focusContext.projectPath,
      threadId: focusContext.sessionId,
    }),
    [focusContext.projectPath, focusContext.runnerId, focusContext.sessionId],
  )

  const hasExtraFilter = Boolean(onlyPinned || runnerFilter || viewMode !== 'timeline')

  if (!indexLoaded) {
    return <div className="flex h-full items-center justify-center text-xs text-muted-foreground">正在加载保险库…</div>
  }

  if (vault.locked) {
    return (
      <div className="flex h-full min-w-0 flex-col overflow-hidden">
        <div className="scroll-y flex min-h-0 flex-1 flex-col justify-center">
          <MemoVaultLockView compact />
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden">
      <div className="shrink-0 space-y-1.5 border-b border-border/60 px-2 pb-1.5">
        <div className="flex items-center gap-1">
          <div className="relative flex min-w-0 flex-1 items-center">
            <Search className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground" strokeWidth={1.6} />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索备忘"
              aria-label="搜索备忘录"
              className="h-7 w-full rounded-md border border-border/70 bg-background/70 pr-6 pl-7 text-xs text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none [&::-webkit-search-cancel-button]:hidden"
            />
            {query && (
              <button
                type="button"
                aria-label="清除搜索"
                onClick={() => setQuery('')}
                className="absolute right-1 flex size-5 items-center justify-center rounded text-xs text-muted-foreground hover:text-foreground"
              >
                <X className="size-3" strokeWidth={1.75} />
              </button>
            )}
          </div>

          <button
            type="button"
            title="立即锁定备忘录保险库"
            aria-label="锁定备忘录保险库"
            onClick={() => void lockVault()}
            className={`${AGENT_TOOL_BUTTON} text-amber-300/90 hover:text-amber-200`}
          >
            <Lock className="size-3.5" strokeWidth={1.7} />
          </button>

          <DesktopMemosFilterMenu
            hasExtraFilter={hasExtraFilter}
            onlyPinned={onlyPinned}
            viewMode={viewMode}
            runnerFilter={runnerFilter}
            runners={runners}
            vault={vault}
            trashedCount={trashed}
            onOnlyPinnedChange={setOnlyPinned}
            onViewModeChange={setViewMode}
            onRunnerFilterChange={(runner) => {
              if (typeof filter !== 'string') setFilter(typeFilter)
              setRunnerFilter(runner)
            }}
            onOpenSecurity={(tab) => openSecuritySheet(tab)}
          />

          <button
            type="button"
            title="新建备忘录"
            aria-label="新建备忘录"
            disabled={creating}
            onClick={() => void handleInstantCreate()}
            className={`${AGENT_TOOL_BUTTON} disabled:opacity-40`}
          >
            <Plus className="size-3.5" strokeWidth={1.8} />
          </button>
        </div>

        <div className="flex items-center gap-0.5">
          {TYPE_FILTERS.map((entry) => {
            const active = typeFilter === entry.id
            const meta = entry.id === 'all' ? null : MEMO_TARGET_META[entry.id]
            return (
              <button
                key={entry.id}
                type="button"
                onClick={() => setFilter(entry.id)}
                className={`relative inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] leading-none transition-colors ${
                  active
                    ? `font-medium text-foreground after:absolute after:inset-x-1.5 after:bottom-0 after:h-[2px] after:rounded-full after:content-[""] ${meta ? meta.underlineClass : 'after:bg-primary'}`
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {meta && (
                  <span
                    aria-hidden="true"
                    className={`size-1.5 shrink-0 rounded-full ${meta.dotClass} ${active ? 'opacity-100' : 'opacity-75'}`}
                  />
                )}
                {entry.label}
              </button>
            )
          })}
        </div>

        {typeof filter !== 'string' && (
          <button
            type="button"
            aria-label="清除关联筛选"
            onClick={() => setFilter('all')}
            className="flex max-w-full items-center gap-1 rounded text-muted-foreground hover:bg-secondary hover:text-foreground"
          >
            <MemoTargetBadge target={filter.target} snapshot={filter.snapshot} runnerName={runnerName} />
            <X className="mr-1 size-3 shrink-0" />
          </button>
        )}
        {(syncState === 'offline' || pendingOpsCount > 0 || tagFilter) && (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {tagFilter && (
              <button
                type="button"
                onClick={() => setTagFilter('')}
                className="inline-flex items-center gap-1 rounded bg-violet-500/15 px-1.5 py-0.5 text-[11px] leading-none text-violet-300 hover:bg-violet-500/25"
              >
                #{tagFilter}
                <X className="size-2.5" />
              </button>
            )}
            {(syncState === 'offline' || pendingOpsCount > 0) && (
              <button
                type="button"
                onClick={() => void flushOutbox().then(() => syncDelta())}
                title="点击重试同步"
                className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] leading-none text-amber-200 hover:bg-amber-500/25"
              >
                {syncState === 'syncing' ? (
                  <RefreshCw className="size-2.5 animate-spin" />
                ) : (
                  <CloudOff className="size-2.5" />
                )}
                {pendingOpsCount > 0 ? `离线暂存 ${pendingOpsCount} 条 · 点击同步` : '离线浏览模式'}
              </button>
            )}
          </div>
        )}
      </div>

      <section aria-label="备忘录列表" className="scroll-y min-h-0 flex-1 px-1.5 py-1.5">
        {error && (
          <div role="alert" className="mb-2 rounded-md bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
            {error}
          </div>
        )}

        {syncState === 'syncing' && items.length === 0 ? (
          <p className="py-8 text-center text-xs text-muted-foreground">正在增量同步…</p>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center gap-2.5 px-4 py-12 text-center">
            <NotebookPen className="size-6 text-muted-foreground/45" strokeWidth={1.4} />
            <div className="space-y-1">
              <p className="text-xs font-medium text-foreground/85">
                {query.trim() || tagFilter ? '没有匹配的备忘录' : '还没有备忘录'}
              </p>
              <p className="text-[11px] text-muted-foreground">
                {query.trim() || tagFilter ? '试试换个关键词或清除筛选' : '记录机器配置、项目要点或会话结论'}
              </p>
            </div>
            {!query.trim() && !tagFilter && (
              <button
                type="button"
                disabled={creating}
                onClick={() => void handleInstantCreate()}
                className="mt-1 inline-flex h-7 items-center gap-1 rounded-md border border-border bg-secondary/70 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary disabled:opacity-40"
              >
                <Plus className="size-3.5" strokeWidth={1.8} />
                新建备忘录
              </button>
            )}
          </div>
        ) : (
          <DesktopMemosListViews
            items={items}
            viewMode={viewMode}
            activeMemoId={activeMemoId}
            menuContainer={menuContainer}
            activeContext={activeContext}
            runnerName={runnerName}
            onOpenMemoTab={onOpenMemoTab}
            onNavigateTarget={onNavigateTarget}
            onSelectTag={(tag) => setTagFilter((cur) => (cur === tag ? '' : tag))}
          />
        )}
      </section>

      <div className="flex shrink-0 items-center justify-between gap-1 border-t border-border/60 bg-background/40 px-2 py-1.5">
        <button
          type="button"
          onClick={() => openSecuritySheet('vault')}
          title="密码与安全设置"
          className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] leading-none text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        >
          <ShieldCheck className="size-3 text-emerald-400" strokeWidth={1.8} />
          <span>安全</span>
        </button>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => openSecuritySheet('trash')}
            title="回收站"
            className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] leading-none text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            <Trash2 className="size-3" strokeWidth={1.7} />
            <span>回收站{trashed > 0 ? ` (${trashed})` : ''}</span>
          </button>
          <button
            type="button"
            onClick={() => openSecuritySheet('backup')}
            title="导出或导入备忘录"
            className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] leading-none text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            <Download className="size-3" strokeWidth={1.7} />
            <span>导出/导入</span>
          </button>
        </div>
      </div>
    </div>
  )
})

export function memoTabDescriptor(item: MemoItem | MemoSummary) {
  return { memoId: item.id, title: 'content' in item ? deriveMemoTitle(item.content, item.title) : item.title }
}
