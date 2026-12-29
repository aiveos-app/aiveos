import { memo } from 'react'
import { memoChecklistStats, type MemoItem, type MemoSummary } from '@aiveos/protocol'
import { Check, Columns2, Ellipsis, LocateFixed, Pin, Send, Trash2 } from 'lucide-react'
import { ContextMenu } from 'radix-ui'
import { relativeTime } from '../../lib/format'
import { useMemoStore } from '../../lib/memos'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu'
import WorkbenchContextMenu, { MENU_ITEM } from '../desktop/WorkbenchContextMenu'
import {
  extractCardPreview,
  insertMemoToComposer,
  MEMO_TARGET_META,
  resolveMemoTargetLabel,
  resolveMemoTargetTitleAttr,
} from './memoUiUtils'

export type MemoCardItem = MemoSummary | MemoItem

function isSummary(item: MemoCardItem): item is MemoSummary {
  return 'snippet' in item
}

export const MemoCard = memo(function MemoCard({
  item,
  runnerName,
  showTarget = true,
  compact = false,
  selected = false,
  menuContainer,
  activeContext,
  onOpen,
  onOpenTab,
  onNavigateTarget,
  onSelectTag,
}: {
  item: MemoCardItem
  runnerName?: (id?: string) => string | undefined
  showTarget?: boolean
  compact?: boolean
  selected?: boolean
  menuContainer?: HTMLElement | null
  activeContext?: { runnerId?: string; cwd?: string; threadId?: string }
  onOpen: (item: MemoCardItem) => void
  onOpenTab?: (item: MemoCardItem, split?: boolean) => void
  onNavigateTarget?: (item: MemoCardItem) => void
  onSelectTag?: (tag: string) => void
}) {
  const updateMemo = useMemoStore((s) => s.updateMemo)
  const deleteMemo = useMemoStore((s) => s.deleteMemo)
  const loadMemo = useMemoStore((s) => s.loadMemo)

  const summaryMode = isSummary(item)
  const preview = summaryMode
    ? { title: item.title, snippet: item.snippet }
    : extractCardPreview(item.content, item.title)
  const checklist = summaryMode ? item.checklist : memoChecklistStats(item.content)
  const time = relativeTime(item.updatedAt)
  const targetMeta = MEMO_TARGET_META[item.target.type]
  const TargetIcon = targetMeta.icon
  const targetLabel = resolveMemoTargetLabel(item.target, item.targetSnapshot, runnerName)
  const targetTitle = resolveMemoTargetTitleAttr(item.target, item.targetSnapshot, runnerName)

  const handleInsertComposer = () => {
    if (!summaryMode) {
      insertMemoToComposer(item, activeContext)
      return
    }
    void loadMemo(item.id)
      .then((full) => insertMemoToComposer(full, activeContext))
      .catch(() => {})
  }

  const cardBody = (
    <article
      className={`group relative rounded-md transition-colors duration-100 ${
        selected
          ? 'bg-secondary/90 text-foreground ring-1 ring-white/12'
          : item.done
            ? 'opacity-60 hover:bg-secondary/55 hover:opacity-100'
            : 'hover:bg-secondary/55'
      } ${compact ? 'py-1.5 pr-2 pl-3' : 'py-2 pr-2.5 pl-3.5'}`}
    >
      <span
        aria-hidden="true"
        title={targetMeta.label}
        className={`pointer-events-none absolute left-0.5 rounded-full transition-all ${targetMeta.barClass} ${
          selected ? 'inset-y-1 w-[3px] opacity-100' : 'inset-y-2 w-[2.5px] opacity-75 group-hover:opacity-100'
        }`}
      />
      <button
        type="button"
        aria-current={selected || undefined}
        onClick={() => onOpen(item)}
        className="block w-full text-left text-xs focus-visible:outline-2 focus-visible:outline-ring"
      >
        <div className="flex items-center gap-1.5">
          {item.pinned && <Pin aria-label="已置顶" className="size-3 shrink-0 text-primary" strokeWidth={1.8} />}
          <h3
            className={`min-w-0 flex-1 truncate text-[12.5px] leading-snug ${
              item.done
                ? 'font-normal text-muted-foreground line-through'
                : selected
                  ? 'font-semibold text-foreground'
                  : 'font-medium text-foreground/95'
            }`}
          >
            {preview.title}
          </h3>
          {time && <span className="shrink-0 text-[10px] text-muted-foreground/75">{time}</span>}
        </div>

        {preview.snippet && (
          <p className="mt-0.5 line-clamp-1 pr-6 text-[11px] leading-4 text-muted-foreground">{preview.snippet}</p>
        )}
      </button>

      <div className="mt-1.5 flex min-h-4 items-center gap-1.5 pr-10 text-[10px] leading-none text-muted-foreground">
        {showTarget &&
          (onNavigateTarget && item.target.type !== 'global' ? (
            <button
              type="button"
              title={`${targetTitle}（点击定位）`}
              onClick={(e) => {
                e.stopPropagation()
                onNavigateTarget(item)
              }}
              className={`inline-flex max-w-[132px] min-w-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] leading-none font-medium transition-opacity hover:opacity-85 ${targetMeta.chipClass}`}
            >
              <TargetIcon aria-hidden="true" className="size-2.5 shrink-0" strokeWidth={1.8} />
              <span className="truncate">{targetLabel}</span>
            </button>
          ) : (
            <span
              title={targetTitle}
              className={`inline-flex max-w-[132px] min-w-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] leading-none font-medium ${targetMeta.chipClass}`}
            >
              <TargetIcon aria-hidden="true" className="size-2.5 shrink-0" strokeWidth={1.8} />
              <span className="truncate">{targetLabel}</span>
            </span>
          ))}

        {checklist.total > 0 && (
          <span
            title={`任务清单 ${checklist.checked}/${checklist.total}`}
            className={`shrink-0 tabular-nums ${checklist.checked === checklist.total ? 'text-success' : ''}`}
          >
            {checklist.checked}/{checklist.total}
          </span>
        )}

        {item.tags.slice(0, 2).map((tag) => (
          <button
            key={tag}
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onSelectTag?.(tag)
            }}
            className="shrink-0 truncate text-[10px] leading-none text-violet-300/75 hover:text-violet-200"
          >
            #{tag}
          </button>
        ))}
      </div>

      <div
        className={`absolute right-1.5 bottom-1.5 flex items-center gap-0.5 transition-opacity duration-100 group-focus-within:opacity-100 group-hover:opacity-100 ${selected ? 'opacity-100' : 'opacity-0'}`}
      >
        {onOpenTab && (
          <button
            type="button"
            title="在主工作区分屏打开"
            aria-label="在主工作区分屏打开"
            onClick={(e) => {
              e.stopPropagation()
              onOpenTab(item, true)
            }}
            className="flex size-5 items-center justify-center rounded text-xs text-muted-foreground hover:bg-secondary hover:text-foreground"
          >
            <Columns2 className="size-3" strokeWidth={1.7} />
          </button>
        )}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              title="更多操作"
              aria-label="更多操作"
              onClick={(e) => e.stopPropagation()}
              className="flex size-5 items-center justify-center rounded text-xs text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <Ellipsis className="size-3.5" strokeWidth={1.7} />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" collisionPadding={8} className="min-w-36 rounded-lg">
            {onOpenTab && (
              <DropdownMenuItem className="text-xs" onSelect={() => onOpenTab(item, true)}>
                <Columns2 className="size-3.5" />
                分屏打开
              </DropdownMenuItem>
            )}
            {onNavigateTarget && item.target.type !== 'global' && (
              <DropdownMenuItem className="text-xs" onSelect={() => onNavigateTarget(item)}>
                <LocateFixed className="size-3.5" />
                定位所属对象
              </DropdownMenuItem>
            )}
            <DropdownMenuItem className="text-xs" onSelect={handleInsertComposer}>
              <Send className="size-3.5" />
              发给当前会话
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-xs" onSelect={() => void updateMemo(item.id, { pinned: !item.pinned })}>
              <Pin className="size-3.5" />
              {item.pinned ? '取消置顶' : '置顶'}
            </DropdownMenuItem>
            <DropdownMenuItem className="text-xs" onSelect={() => void updateMemo(item.id, { done: !item.done })}>
              <Check className="size-3.5" />
              {item.done ? '标为未完成' : '标为已完成'}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="text-xs text-destructive focus:text-destructive"
              onSelect={() => void deleteMemo(item.id)}
            >
              <Trash2 className="size-3.5" />
              删除备忘录
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </article>
  )

  return (
    <WorkbenchContextMenu label="备忘录操作" trigger={cardBody} container={menuContainer ?? null}>
      {onOpenTab && (
        <ContextMenu.Item className={MENU_ITEM} onSelect={() => onOpenTab(item, true)}>
          <Columns2 aria-hidden="true" className="size-3.5" />
          分屏打开
        </ContextMenu.Item>
      )}
      {onNavigateTarget && item.target.type !== 'global' && (
        <ContextMenu.Item className={MENU_ITEM} onSelect={() => onNavigateTarget(item)}>
          <LocateFixed aria-hidden="true" className="size-3.5" />
          定位所属对象
        </ContextMenu.Item>
      )}
      <ContextMenu.Item className={MENU_ITEM} onSelect={handleInsertComposer}>
        <Send aria-hidden="true" className="size-3.5" />
        发给当前会话
      </ContextMenu.Item>
      <ContextMenu.Separator className="my-1 h-px bg-border" />
      <ContextMenu.Item className={MENU_ITEM} onSelect={() => void updateMemo(item.id, { pinned: !item.pinned })}>
        <Pin aria-hidden="true" className="size-3.5" />
        {item.pinned ? '取消置顶' : '置顶'}
      </ContextMenu.Item>
      <ContextMenu.Item className={MENU_ITEM} onSelect={() => void updateMemo(item.id, { done: !item.done })}>
        <Check aria-hidden="true" className="size-3.5" />
        {item.done ? '标为未完成' : '标为已完成'}
      </ContextMenu.Item>
      <ContextMenu.Separator className="my-1 h-px bg-border" />
      <ContextMenu.Item className={`${MENU_ITEM} text-destructive`} onSelect={() => void deleteMemo(item.id)}>
        <Trash2 aria-hidden="true" className="size-3.5" />
        删除备忘录
      </ContextMenu.Item>
    </WorkbenchContextMenu>
  )
})
