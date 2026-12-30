import { useMemo, useState } from 'react'
import type { MemoSummary, MemoTargetType } from '@aiveos/protocol'
import { ChevronRight, Server, NotebookPen } from 'lucide-react'
import { MemoCard, type MemoCardItem } from '../memos/MemoCard'
import { MEMO_TARGET_META } from '../memos/memoUiUtils'
import { VirtualMemoList } from '../memos/VirtualMemoList'

export function DesktopMemosListViews({
  items,
  viewMode,
  activeMemoId,
  menuContainer,
  activeContext,
  runnerName,
  onOpenMemoTab,
  onNavigateTarget,
  onSelectTag,
}: {
  items: MemoSummary[]
  viewMode: 'timeline' | 'category' | 'tree'
  activeMemoId?: string | null
  menuContainer?: HTMLElement | null
  activeContext: { runnerId?: string; cwd?: string; threadId?: string }
  runnerName: (id?: string) => string | undefined
  onOpenMemoTab: (item: MemoCardItem, split?: boolean) => void
  onNavigateTarget: (item: MemoCardItem) => void
  onSelectTag: (tag: string) => void
}) {
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({})

  const { pinnedItems, regularItems } = useMemo(() => {
    const pinned: MemoSummary[] = []
    const regular: MemoSummary[] = []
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
    const byRunner = new Map<string, { key: string; label: string; isGlobal: boolean; items: MemoSummary[] }>()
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

  const renderListRow = (item: MemoSummary) => (
    <div className="py-0.5 first:pt-0">
      <MemoCard
        item={item}
        selected={item.id === activeMemoId}
        menuContainer={menuContainer}
        runnerName={runnerName}
        activeContext={activeContext}
        onOpen={(entry) => onOpenMemoTab(entry, false)}
        onOpenTab={onOpenMemoTab}
        onNavigateTarget={onNavigateTarget}
        onSelectTag={onSelectTag}
      />
    </div>
  )

  if (viewMode === 'timeline') {
    return (
      <div className="space-y-2.5">
        {pinnedItems.length > 0 && (
          <div>
            <div className="px-2 pb-1 text-[10px] font-medium tracking-wide text-muted-foreground/75">已置顶</div>
            <VirtualMemoList items={pinnedItems} getKey={(m) => m.id} renderItem={renderListRow} />
          </div>
        )}
        {regularItems.length > 0 && (
          <div>
            {pinnedItems.length > 0 && (
              <div className="px-2 pb-1 text-[10px] font-medium tracking-wide text-muted-foreground/75">全部</div>
            )}
            <VirtualMemoList items={regularItems} getKey={(m) => m.id} renderItem={renderListRow} />
          </div>
        )}
      </div>
    )
  }

  if (viewMode === 'category') {
    return (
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
                <span className="text-[10px] font-normal text-muted-foreground tabular-nums">{groupItems.length}</span>
              </button>
              {expanded && <VirtualMemoList items={groupItems} getKey={(m) => m.id} renderItem={renderListRow} />}
            </div>
          )
        })}
      </div>
    )
  }

  return (
    <div className="space-y-1.5">
      {groupedTree.map((group) => {
        const expanded = collapsedGroups[group.key] !== true
        const GroupIcon = group.isGlobal ? NotebookPen : Server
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
              <span className="text-[10px] font-normal text-muted-foreground tabular-nums">{group.items.length}</span>
            </button>
            {expanded && (
              <VirtualMemoList
                items={group.items}
                getKey={(m) => m.id}
                renderItem={renderListRow}
                className="workbench-tree-children"
              />
            )}
          </div>
        )
      })}
    </div>
  )
}
