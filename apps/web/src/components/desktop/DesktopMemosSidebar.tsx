import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import {
  deriveMemoTitle,
  type MemoItem,
  type MemoTarget,
  type MemoTargetSnapshot,
  type MemoTargetType,
  type RunnerInfo,
} from '@aiveos/protocol'
import { ChevronRight, ListFilter, Plus, Search, Server, StickyNote, X } from 'lucide-react'
import { api } from '../../lib/api'
import { useMemoStore } from '../../lib/memos'
import { MemoCard } from '../memos/MemoCard'
import { MEMO_TARGET_META } from '../memos/memoUiUtils'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu'
import { AGENT_TOOL_BUTTON } from './agents/agentSidebarUtils'

interface FocusMemoContext {
  runnerId: string
  runnerName?: string
  projectPath?: string
  sessionId?: string
  sessionTitle?: string
}

const TYPE_FILTERS: { id: MemoTargetType | 'all'; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'session', label: '会话' },
  { id: 'project', label: '项目' },
  { id: 'runner', label: '机器' },
  { id: 'global', label: '全局' },
]

export default memo(function DesktopMemosSidebar({
  visible,
  runners,
  activeMemoId,
  menuContainer,
  focusContext,
  runnerName,
  onOpenMemoTab,
  onNavigateTarget,
}: {
  visible: boolean
  runners?: RunnerInfo[]
  activeMemoId?: string | null
  menuContainer?: HTMLElement | null
  focusContext: FocusMemoContext
  runnerName: (id?: string) => string | undefined
  onOpenMemoTab: (item: MemoItem, split?: boolean) => void
  onNavigateTarget: (item: MemoItem) => void
}) {
  const revision = useMemoStore((s) => s.revision)
  const createMemo = useMemoStore((s) => s.createMemo)
  const rememberMemos = useMemoStore((s) => s.rememberMemos)

  const [items, setItems] = useState<MemoItem[]>([])
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [typeFilter, setTypeFilter] = useState<MemoTargetType | 'all'>('all')
  const [runnerFilter, setRunnerFilter] = useState('')
  const [tagFilter, setTagFilter] = useState('')
  const [onlyPinned, setOnlyPinned] = useState(false)
  const [onlyOpen, setOnlyOpen] = useState(false)
  const [viewMode, setViewMode] = useState<'timeline' | 'category' | 'tree'>('timeline')
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({})

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query.trim()), 180)
    return () => clearTimeout(timer)
  }, [query])

  useEffect(() => {
    if (!visible || revision < 0) return
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    void api
      .memos(
        {
          type: typeFilter === 'all' ? undefined : typeFilter,
          runnerId: runnerFilter || undefined,
          tag: tagFilter || undefined,
          q: debouncedQuery || undefined,
          pinned: onlyPinned ? true : undefined,
          done: onlyOpen ? false : undefined,
          limit: 200,
        },
        controller.signal,
      )
      .then(({ data }) => {
        if (controller.signal.aborted) return
        setItems(data)
        rememberMemos(data)
      })
      .catch((err: Error) => {
        if (!controller.signal.aborted) setError(err.message || '加载备忘录失败')
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [visible, typeFilter, runnerFilter, tagFilter, debouncedQuery, onlyPinned, onlyOpen, revision, rememberMemos])

  const resolveInstantTarget = useCallback((): { target: MemoTarget; snapshot?: MemoTargetSnapshot } => {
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
  }, [focusContext, runnerName, typeFilter])

  // Apple Notes / Bear 2 one-click create: opens immediately in the editor canvas, cursor focused.
  const handleInstantCreate = useCallback(async () => {
    if (creating) return
    setCreating(true)
    setError(null)
    try {
      const { target, snapshot } = resolveInstantTarget()
      const created = await createMemo({ target, targetSnapshot: snapshot, content: '' })
      setItems((prev) => [created, ...prev])
      onOpenMemoTab(created, false)
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建备忘录失败')
    } finally {
      setCreating(false)
    }
  }, [createMemo, creating, onOpenMemoTab, resolveInstantTarget])

  const activeContext = useMemo(
    () => ({
      runnerId: focusContext.runnerId,
      cwd: focusContext.projectPath,
      threadId: focusContext.sessionId,
    }),
    [focusContext.projectPath, focusContext.runnerId, focusContext.sessionId],
  )

  const hasExtraFilter = Boolean(onlyPinned || onlyOpen || runnerFilter || viewMode !== 'timeline')

  const { pinnedItems, regularItems } = useMemo(() => {
    const pinned: MemoItem[] = []
    const regular: MemoItem[] = []
    for (const item of items) {
      if (item.pinned) pinned.push(item)
      else regular.push(item)
    }
    return { pinnedItems: pinned, regularItems: regular }
  }, [items])

  const groupedByCategory = useMemo(() => {
    if (viewMode !== 'category') return []
    const order: MemoTargetType[] = ['session', 'project', 'runner', 'global']
    return order
      .map((type) => ({
        type,
        meta: MEMO_TARGET_META[type],
        items: items.filter((item) => item.target.type === type),
      }))
      .filter((group) => group.items.length > 0)
  }, [items, viewMode])

  const groupedTree = useMemo(() => {
    if (viewMode !== 'tree') return []
    const byRunner = new Map<string, { key: string; label: string; isGlobal: boolean; items: MemoItem[] }>()
    for (const item of items) {
      if (item.target.type === 'global') {
        const group = byRunner.get('__global__') ?? {
          key: '__global__',
          label: '全局备忘',
          isGlobal: true,
          items: [],
        }
        group.items.push(item)
        byRunner.set('__global__', group)
      } else {
        const rId = item.target.runnerId
        const group = byRunner.get(rId) ?? {
          key: rId,
          label: runnerName(rId) || item.targetSnapshot?.runnerName || rId,
          isGlobal: false,
          items: [],
        }
        group.items.push(item)
        byRunner.set(rId, group)
      }
    }
    return [...byRunner.values()]
  }, [items, runnerName, viewMode])

  const renderListRow = (item: MemoItem) => (
    <div key={item.id} className="py-0.5 first:pt-0">
      <MemoCard
        item={item}
        selected={item.id === activeMemoId}
        menuContainer={menuContainer}
        runnerName={runnerName}
        activeContext={activeContext}
        onOpen={(entry) => onOpenMemoTab(entry, false)}
        onOpenTab={onOpenMemoTab}
        onNavigateTarget={onNavigateTarget}
        onSelectTag={(tag) => setTagFilter((cur) => (cur === tag ? '' : tag))}
      />
    </div>
  )

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden">
      {/* Compact toolbar matching AgentSidebarToolbar */}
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
                className="absolute right-1 flex size-5 items-center justify-center rounded text-muted-foreground hover:text-foreground"
              >
                <X className="size-3" strokeWidth={1.75} />
              </button>
            )}
          </div>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                title="筛选与视图"
                aria-label="筛选与视图"
                className={`${AGENT_TOOL_BUTTON} data-[state=open]:bg-secondary data-[state=open]:text-foreground ${hasExtraFilter ? 'bg-secondary text-foreground' : ''}`}
              >
                <ListFilter className="size-3.5" strokeWidth={1.7} />
                {hasExtraFilter && (
                  <span className="absolute top-1 right-1 size-1.5 rounded-full bg-primary ring-1 ring-secondary" />
                )}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-40 rounded-lg">
              <DropdownMenuLabel className="text-xs text-muted-foreground">状态筛选</DropdownMenuLabel>
              <DropdownMenuCheckboxItem checked={onlyPinned} onCheckedChange={(v) => setOnlyPinned(Boolean(v))}>
                仅看置顶
              </DropdownMenuCheckboxItem>
              <DropdownMenuCheckboxItem checked={onlyOpen} onCheckedChange={(v) => setOnlyOpen(Boolean(v))}>
                仅看未完成
              </DropdownMenuCheckboxItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-xs text-muted-foreground">展示方式</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={viewMode}
                onValueChange={(v) => setViewMode(v as 'timeline' | 'category' | 'tree')}
              >
                <DropdownMenuRadioItem value="timeline">按时间列表</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="category">按分类分组</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="tree">按机器分组</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
              {runners && runners.length > 1 && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="text-xs text-muted-foreground">机器</DropdownMenuLabel>
                  <DropdownMenuRadioGroup value={runnerFilter} onValueChange={setRunnerFilter}>
                    <DropdownMenuRadioItem value="">全部机器</DropdownMenuRadioItem>
                    {runners.map((r) => (
                      <DropdownMenuRadioItem key={r.id} value={r.id}>
                        {r.name}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>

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

        {/* Semantic color-coded scope tabs (also acts as visual legend) */}
        <div className="flex items-center gap-0.5">
          {TYPE_FILTERS.map((entry) => {
            const active = typeFilter === entry.id
            const meta = entry.id === 'all' ? null : MEMO_TARGET_META[entry.id]
            return (
              <button
                key={entry.id}
                type="button"
                onClick={() => setTypeFilter(entry.id)}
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

        {tagFilter && (
          <div className="flex items-center gap-1 pt-0.5">
            <button
              type="button"
              onClick={() => setTagFilter('')}
              className="inline-flex items-center gap-1 rounded bg-violet-500/15 px-1.5 py-0.5 text-[11px] leading-none text-violet-300 hover:bg-violet-500/25"
            >
              #{tagFilter}
              <X className="size-2.5" />
            </button>
          </div>
        )}
      </div>

      {/* Calm, Apple Notes / Bear 2 style scannable list */}
      <section aria-label="备忘录列表" className="scroll-y min-h-0 flex-1 px-1.5 py-1.5">
        {error && (
          <div role="alert" className="mb-2 rounded-md bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
            {error}
          </div>
        )}

        {loading && items.length === 0 ? (
          <p className="py-8 text-center text-xs text-muted-foreground">正在加载…</p>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center gap-2.5 px-4 py-12 text-center">
            <StickyNote className="size-6 text-muted-foreground/45" strokeWidth={1.4} />
            <div className="space-y-1">
              <p className="text-xs font-medium text-foreground/85">
                {debouncedQuery || tagFilter ? '没有匹配的备忘录' : '还没有备忘录'}
              </p>
              <p className="text-[11px] text-muted-foreground">
                {debouncedQuery || tagFilter ? '试试换个关键词或清除筛选' : '记录机器配置、项目要点或会话结论'}
              </p>
            </div>
            {!debouncedQuery && !tagFilter && (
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
        ) : viewMode === 'timeline' ? (
          <div className="space-y-2.5">
            {pinnedItems.length > 0 && (
              <div>
                <div className="px-2 pb-1 text-[10px] font-medium tracking-wide text-muted-foreground/75">已置顶</div>
                <div className="divide-y divide-border/35">{pinnedItems.map(renderListRow)}</div>
              </div>
            )}
            {regularItems.length > 0 && (
              <div>
                {pinnedItems.length > 0 && (
                  <div className="px-2 pb-1 text-[10px] font-medium tracking-wide text-muted-foreground/75">全部</div>
                )}
                <div className="divide-y divide-border/35">{regularItems.map(renderListRow)}</div>
              </div>
            )}
          </div>
        ) : viewMode === 'category' ? (
          <div className="space-y-2">
            {groupedByCategory.map(({ type, meta, items: groupItems }) => {
              const key = `cat:${type}`
              const expanded = collapsedGroups[key] !== true
              const Icon = meta.icon
              return (
                <div key={key} className="space-y-1">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setCollapsedGroups((prev) => ({ ...prev, [key]: expanded }))}
                    className="flex min-h-7 w-full items-center gap-1.5 rounded-md bg-secondary/45 px-2 text-left text-xs font-semibold text-foreground hover:bg-secondary/80"
                  >
                    <ChevronRight
                      className={`size-3 shrink-0 text-muted-foreground transition-transform ${expanded ? 'rotate-90' : ''}`}
                      strokeWidth={1.7}
                    />
                    <Icon className={`size-3.5 shrink-0 ${meta.textClass}`} strokeWidth={1.7} />
                    <span className="min-w-0 flex-1 truncate">{meta.label}</span>
                    <span className="text-[10px] font-normal text-muted-foreground tabular-nums">
                      {groupItems.length}
                    </span>
                  </button>
                  {expanded && <div className="divide-y divide-border/35">{groupItems.map(renderListRow)}</div>}
                </div>
              )
            })}
          </div>
        ) : (
          <div className="space-y-1.5">
            {groupedTree.map((group) => {
              const expanded = collapsedGroups[group.key] !== true
              const GroupIcon = group.isGlobal ? StickyNote : Server
              return (
                <div key={group.key} className="space-y-1">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setCollapsedGroups((prev) => ({ ...prev, [group.key]: expanded }))}
                    className="flex min-h-7 w-full items-center gap-1.5 rounded-md bg-secondary/55 px-2 text-left text-xs font-semibold text-foreground hover:bg-secondary"
                  >
                    <ChevronRight
                      className={`size-3 shrink-0 text-muted-foreground transition-transform ${expanded ? 'rotate-90' : ''}`}
                      strokeWidth={1.7}
                    />
                    <GroupIcon className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.6} />
                    <span className="min-w-0 flex-1 truncate">{group.label}</span>
                    <span className="text-[10px] font-normal text-muted-foreground tabular-nums">
                      {group.items.length}
                    </span>
                  </button>
                  {expanded && (
                    <div className="workbench-tree-children divide-y divide-border/35">
                      {group.items.map(renderListRow)}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
})

export function memoTabDescriptor(item: MemoItem) {
  return { memoId: item.id, title: deriveMemoTitle(item.content, item.title) }
}
