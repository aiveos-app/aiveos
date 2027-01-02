import { Archive, FilterX, MessageSquareDashed, SearchX } from 'lucide-react'

/**
 * The empty list has distinct causes: a search miss, an active status/project/provider
 * filter, an empty archive, or a brand-new workspace. Each offers the shortest recovery path.
 */
export default function SessionListEmpty({
  query,
  showArchived,
  filter,
  statusFilter = 'all',
  providerName,
  onIncludeArchived,
  onResetFilters,
}: {
  query: string
  showArchived: boolean
  filter: string
  statusFilter?: 'all' | 'attention' | 'working' | 'unread'
  providerName: (id: string) => string
  onIncludeArchived?: () => void
  onResetFilters?: () => void
}) {
  const hasActiveFilter = statusFilter !== 'all' || filter !== 'all'

  return (
    <div className="flex flex-col items-center px-8 py-20 text-center">
      <div className="mb-3 grid size-12 place-items-center rounded-2xl border border-border/70 bg-secondary/60 text-muted-foreground">
        {query ? (
          <SearchX className="size-5" aria-hidden="true" />
        ) : showArchived ? (
          <Archive className="size-5" aria-hidden="true" />
        ) : (
          <MessageSquareDashed className="size-5" aria-hidden="true" />
        )}
      </div>

      {query ? (
        <>
          <p className="text-sm font-medium text-foreground/90">没有匹配「{query}」的会话</p>
          <p className="mt-1 text-[12px] text-muted-foreground/75">
            {showArchived ? '已搜索标题、摘要、项目及已归档会话' : '可尝试缩短关键词，或扩大到已归档会话'}
          </p>
          {!showArchived && onIncludeArchived && (
            <button
              type="button"
              onClick={onIncludeArchived}
              className="mt-4 inline-flex h-9 items-center gap-1.5 rounded-full border border-border/80 bg-secondary/70 px-4 text-[13px] font-medium text-foreground transition-colors active:bg-raised"
            >
              <Archive className="size-3.5" aria-hidden="true" />
              包含已归档会话搜索
            </button>
          )}
        </>
      ) : statusFilter !== 'all' ? (
        <>
          <p className="text-sm font-medium text-foreground/90">当前筛选下没有会话</p>
          <p className="mt-1 text-[12px] text-muted-foreground/75">所有会话都已处理完毕</p>
          {onResetFilters && (
            <button
              type="button"
              onClick={onResetFilters}
              className="mt-4 inline-flex h-9 items-center gap-1.5 rounded-full border border-border/80 bg-secondary/70 px-4 text-[13px] font-medium text-foreground transition-colors active:bg-raised"
            >
              <FilterX className="size-3.5" aria-hidden="true" />
              查看全部会话
            </button>
          )}
        </>
      ) : (
        <>
          <p className="text-sm font-medium text-foreground/90">
            {showArchived ? '归档里没有会话' : filter === 'all' ? '还没有会话' : `${providerName(filter)} 还没有会话`}
          </p>
          <p className="mt-1 text-[12px] text-muted-foreground/75">
            {showArchived
              ? '归档的会话会保存在这里，随时可以恢复'
              : filter === 'all'
                ? '点击右下角「新会话」，让代理在项目目录中执行任务'
                : '切到「全部」看看其他代理的会话'}
          </p>
          {hasActiveFilter && onResetFilters && (
            <button
              type="button"
              onClick={onResetFilters}
              className="mt-4 inline-flex h-9 items-center gap-1.5 rounded-full border border-border/80 bg-secondary/70 px-4 text-[13px] font-medium text-foreground transition-colors active:bg-raised"
            >
              <FilterX className="size-3.5" aria-hidden="true" />
              重置筛选
            </button>
          )}
        </>
      )}
    </div>
  )
}
