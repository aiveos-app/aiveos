import type { MemoSummary, MemoTarget, MemoTargetSnapshot, MemoTargetType } from '@aiveos/protocol'
import { CloudOff, Lock, NotebookPen, Plus, Search, Shield } from 'lucide-react'
import type { MemoSyncState } from '../../lib/memos'
import { MemoCard, type MemoCardItem } from './MemoCard'
import { handleMemoSaveShortcut, MemoTargetBadge, MemoTargetOption } from './memoUiUtils'
import { VirtualMemoList } from './VirtualMemoList'

export interface MemoSheetListViewProps {
  desktop: boolean
  mode: 'all' | 'target'
  target?: MemoTarget
  targetSnapshot?: MemoTargetSnapshot
  runnerName?: (id?: string) => string | undefined
  items: MemoSummary[]
  allQuery: string
  allType: MemoTargetType | 'all'
  syncState: MemoSyncState
  pendingOpsCount: number
  quickDraft: string
  savingQuick: boolean
  onAllQueryChange: (value: string) => void
  onAllTypeChange: (value: MemoTargetType | 'all') => void
  onLockVault: () => void
  onOpenSecurity: () => void
  onFlushSync: () => void
  onQuickDraftChange: (value: string) => void
  onQuickAdd: () => void
  onOpenEntry: (entry: MemoCardItem) => void
  onOpenTab?: (item: MemoCardItem, split?: boolean) => void
  onNavigateTarget?: (item: MemoCardItem) => void
}

export function MemoSheetListView({
  desktop,
  mode,
  target,
  targetSnapshot,
  runnerName,
  items,
  allQuery,
  allType,
  syncState,
  pendingOpsCount,
  quickDraft,
  savingQuick,
  onAllQueryChange,
  onAllTypeChange,
  onLockVault,
  onOpenSecurity,
  onFlushSync,
  onQuickDraftChange,
  onQuickAdd,
  onOpenEntry,
  onOpenTab,
  onNavigateTarget,
}: MemoSheetListViewProps) {
  const filters = (
    <>
      {mode === 'target' && target && (
        <div className="flex items-center gap-2">
          <MemoTargetBadge target={target} snapshot={targetSnapshot} runnerName={runnerName} />
          <span className="text-xs text-muted-foreground">共 {items.length} 条</span>
        </div>
      )}

      {mode === 'all' && (
        <div className="space-y-2">
          <div className="flex items-center gap-1.5">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                type="search"
                value={allQuery}
                onChange={(e) => onAllQueryChange(e.target.value)}
                placeholder="搜索全部备忘录…"
                className="h-9 w-full rounded-lg border border-border bg-secondary/50 pr-3 pl-8 text-xs text-foreground placeholder:text-muted-foreground/60 focus:border-primary/60 focus:outline-none"
              />
            </div>
            <button
              type="button"
              title="锁定备忘录保险库"
              aria-label="锁定备忘录保险库"
              onClick={onLockVault}
              className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-amber-500/35 bg-amber-500/10 text-xs text-amber-300 hover:bg-amber-500/20"
            >
              <Lock className="size-3.5" />
            </button>
            <button
              type="button"
              title="数据安全与回收站"
              aria-label="数据安全与回收站"
              onClick={onOpenSecurity}
              className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-secondary/50 text-xs text-muted-foreground hover:text-foreground"
            >
              <Shield className="size-3.5" />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-pressed={allType === 'all'}
              onClick={() => onAllTypeChange('all')}
              className="h-7 rounded-lg border border-border px-2.5 text-xs text-muted-foreground aria-pressed:bg-primary/15 aria-pressed:text-primary"
            >
              全部
            </button>
            {(['session', 'project', 'runner', 'global'] as const).map((type) => (
              <MemoTargetOption
                key={type}
                type={type}
                selected={allType === type}
                onSelect={() => onAllTypeChange(type)}
              />
            ))}
            {(syncState === 'offline' || pendingOpsCount > 0) && (
              <button
                type="button"
                onClick={onFlushSync}
                className="ml-auto inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-2 py-1 text-[11px] text-amber-200"
              >
                <CloudOff className="size-3" />
                {pendingOpsCount > 0 ? `待同步 ${pendingOpsCount}` : '离线'}
              </button>
            )}
          </div>
        </div>
      )}
    </>
  )

  const quickAdd = (
    <div className="shrink-0 rounded-lg border border-border bg-secondary/35 p-2">
      <textarea
        rows={2}
        value={quickDraft}
        onChange={(e) => onQuickDraftChange(e.target.value)}
        onKeyDown={(e) => {
          handleMemoSaveShortcut(e, onQuickAdd)
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault()
            onQuickAdd()
          }
        }}
        placeholder="快速记一条 Markdown 备忘…（⌘/Ctrl+Enter 保存）"
        className="w-full resize-none bg-transparent text-xs leading-relaxed text-foreground placeholder:text-muted-foreground/60 focus:outline-none"
      />
      <div className="mt-1 flex items-center justify-between">
        <span className="text-[10px] text-muted-foreground">支持 #标签 与 - [ ] 待办 · 弱网离线可用</span>
        <button
          type="button"
          disabled={!quickDraft.trim() || savingQuick}
          onClick={onQuickAdd}
          className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40"
        >
          <Plus className="size-3" />
          添加
        </button>
      </div>
    </div>
  )

  const listContent =
    items.length === 0 ? (
      <div
        className={`flex flex-col items-center gap-2 py-8 text-center text-xs text-muted-foreground ${desktop ? '' : 'my-auto'}`}
      >
        <NotebookPen className="size-5 opacity-55" strokeWidth={1.5} />
        <span>暂无备忘录，在上方快速记录一条吧</span>
      </div>
    ) : (
      <VirtualMemoList
        items={items}
        getKey={(item) => item.id}
        renderItem={(item) => (
          <div className="py-1">
            <MemoCard
              item={item}
              showTarget={mode === 'all'}
              runnerName={runnerName}
              onOpen={onOpenEntry}
              onOpenTab={onOpenTab}
              onNavigateTarget={onNavigateTarget}
            />
          </div>
        )}
      />
    )

  if (desktop) {
    return (
      <div className="space-y-3 p-4">
        {filters}
        {quickAdd}
        {listContent}
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-border/60 px-4 py-3">{filters}</div>
      <div className="scroll-y flex min-h-0 flex-1 flex-col gap-3 px-4 py-3">
        {quickAdd}
        {listContent}
      </div>
    </div>
  )
}
