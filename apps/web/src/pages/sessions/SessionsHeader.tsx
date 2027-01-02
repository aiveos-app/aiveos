import type { Project, ProviderStatus } from '@aiveos/protocol'
import { Archive, CheckCheck, Ellipsis, NotebookPen, RefreshCw, Search, X } from 'lucide-react'
import type { ReactNode } from 'react'
import ProviderIcon from '../../components/ProviderIcon'
import RunnerSelector from '../../components/RunnerSelector'
import ToolbarRow from '../../components/ToolbarRow'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../components/ui/dropdown-menu'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger } from '../../components/ui/select'
import { useMemoStore } from '../../lib/memos'
import type { ProviderFilter } from './storage'

export type SessionStatusFilter = 'all' | 'attention' | 'working' | 'unread'

export interface SessionsHeaderProps {
  updateBadge?: ReactNode
  providers: ProviderStatus[]
  filter: ProviderFilter
  onChooseFilter: (next: ProviderFilter) => void
  statusFilter: SessionStatusFilter
  onStatusFilterChange: (next: SessionStatusFilter) => void
  attentionCount: number
  workingCount: number
  unreadCount: number
  searchOpen: boolean
  search: string
  onToggleSearch: () => void
  onSearchChange: (value: string) => void
  onClearSearch: () => void
  refreshing: boolean
  onRefresh: () => void
  onClearAllUnread: () => void
  showArchived: boolean
  onToggleArchived: () => void
  projects: Project[]
  activeProject: Project | null
  onSelectProject: (project: Project | null) => void
  filtersCollapsed?: boolean
}

export function SessionsHeader({
  updateBadge,
  providers,
  filter,
  onChooseFilter,
  statusFilter,
  onStatusFilterChange,
  attentionCount,
  workingCount,
  unreadCount,
  searchOpen,
  search,
  onToggleSearch,
  onSearchChange,
  onClearSearch,
  refreshing,
  onRefresh,
  onClearAllUnread,
  showArchived,
  onToggleArchived,
  projects,
  activeProject,
  onSelectProject,
  filtersCollapsed = false,
}: SessionsHeaderProps) {
  const showStatusPills = attentionCount > 0 || workingCount > 0 || unreadCount > 0 || statusFilter !== 'all'
  const showFilterStrip = showStatusPills || projects.length > 1 || filter !== 'all' || showArchived
  const activeProviderLabel =
    filter === 'all' ? '全部' : (providers.find((p) => p.id === filter)?.displayName ?? filter)
  const collapseStrip = filtersCollapsed && !searchOpen

  return (
    <header className="safe-top shrink-0 border-b border-border/75 bg-background/92 backdrop-blur-2xl">
      {/* Row 1: Title + single subtle runner pill on the left; clean uniform icon actions on the right */}
      <ToolbarRow>
        <div className="ml-2 flex min-w-0 items-center gap-2.5">
          <h1 className="shrink-0 text-[21px] leading-7 font-semibold tracking-tight">会话</h1>
          <RunnerSelector compact showName pill />
        </div>

        <div className="ml-auto flex shrink-0 items-center">
          {updateBadge}

          {providers.length > 1 && (
            <Select value={filter} onValueChange={(next) => onChooseFilter(next as ProviderFilter)}>
              <SelectTrigger
                aria-label="筛选代理"
                title={`筛选代理：${activeProviderLabel}`}
                className={`relative h-11 w-10 shrink-0 justify-center rounded-xl border-0 bg-transparent px-0 shadow-none transition-colors focus-visible:ring-2 data-[size=default]:h-11 dark:bg-transparent dark:hover:bg-secondary/60 [&>svg:last-child]:hidden ${
                  filter !== 'all' ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <ProviderIcon provider={filter} className="size-[19px]" />
                {filter !== 'all' && (
                  <span
                    aria-hidden="true"
                    className="absolute top-2.5 right-2 size-1.5 rounded-full bg-foreground ring-2 ring-background"
                  />
                )}
              </SelectTrigger>
              <SelectContent
                position="popper"
                align="end"
                className="min-w-48 rounded-xl border-border bg-popover p-1 shadow-xl"
              >
                <SelectGroup>
                  <SelectLabel className="px-2 pb-2 text-[11px] font-normal">筛选代理</SelectLabel>
                  <SelectItem value="all" className="min-h-11 rounded-lg">
                    全部
                  </SelectItem>
                  {providers.map((p) => (
                    <SelectItem key={p.id} value={p.id} className="min-h-11 rounded-lg">
                      <span
                        className={`inline-block size-1.5 shrink-0 rounded-full ${p.available ? 'bg-success' : 'bg-warning'}`}
                      />
                      <ProviderIcon provider={p.id} />
                      {p.displayName}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          )}

          <button
            type="button"
            onClick={onToggleSearch}
            className="tap w-10 rounded-xl text-muted-foreground transition-colors hover:text-foreground active:bg-secondary/70"
            aria-label={searchOpen ? '关闭搜索' : '搜索会话'}
            aria-expanded={searchOpen}
          >
            {searchOpen ? (
              <span className="grid size-8 place-items-center rounded-full bg-secondary text-foreground">
                <X aria-hidden="true" className="size-4" />
              </span>
            ) : (
              <Search aria-hidden="true" className="size-[19px]" />
            )}
          </button>

          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="更多列表操作"
                className="tap w-10 rounded-xl text-muted-foreground transition-colors hover:text-foreground active:bg-secondary/80"
              >
                <Ellipsis className="size-[19px]" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" collisionPadding={8} className="min-w-44 rounded-xl">
              <DropdownMenuItem className="min-h-11 rounded-lg" disabled={refreshing} onSelect={onRefresh}>
                <RefreshCw className={refreshing ? 'animate-spin' : ''} />
                刷新
              </DropdownMenuItem>
              {unreadCount > 0 && (
                <DropdownMenuItem className="min-h-11 rounded-lg" onSelect={onClearAllUnread}>
                  <CheckCheck />
                  全部标为已读
                </DropdownMenuItem>
              )}
              <DropdownMenuItem className="min-h-11 rounded-lg" onSelect={onToggleArchived}>
                <Archive />
                {showArchived ? '隐藏已归档会话' : '显示已归档会话'}
              </DropdownMenuItem>
              <DropdownMenuItem className="min-h-11 rounded-lg" onSelect={() => useMemoStore.getState().openAllSheet()}>
                <NotebookPen aria-hidden="true" />
                备忘录
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </ToolbarRow>

      {/* Expandable Search Bar */}
      {searchOpen && (
        <div className="px-4 pb-2.5 animate-in fade-in slide-in-from-top-1 duration-150">
          <div className="relative flex items-center">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3 size-4 text-muted-foreground/75"
            />
            <input
              // biome-ignore lint/a11y/noAutofocus: the field is opened by an explicit tap and should be ready to type
              autoFocus
              type="search"
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') onToggleSearch()
              }}
              placeholder="搜索标题、摘要或项目…"
              aria-label="搜索会话标题"
              className="h-10 min-w-0 flex-1 rounded-xl border border-border/80 bg-secondary/75 pr-9 pl-9 text-[15px] text-foreground placeholder:text-muted-foreground/60 focus:border-foreground/30 focus:bg-secondary focus:outline-none [&::-webkit-search-cancel-button]:hidden"
            />
            {search && (
              <button
                type="button"
                onClick={onClearSearch}
                aria-label="清除搜索"
                className="absolute right-1.5 grid size-7 place-items-center rounded-lg text-muted-foreground active:bg-raised active:text-foreground"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Row 2: Contextual Filter Strip (only rendered when status alerts, multi-projects, or active filters exist) */}
      {showFilterStrip && (
        <div
          className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${
            collapseStrip ? 'pointer-events-none grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr] opacity-100'
          }`}
        >
          <div className="overflow-hidden">
            <fieldset
              aria-label="筛选会话"
              className="scroll-x flex min-w-0 items-center gap-1.5 border-0 px-4 pt-0.5 pb-2.5 [mask-image:linear-gradient(to_right,black_calc(100%-22px),transparent)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              {(attentionCount > 0 || statusFilter === 'attention') && (
                <FilterPill
                  active={statusFilter === 'attention'}
                  onClick={() => onStatusFilterChange(statusFilter === 'attention' ? 'all' : 'attention')}
                  tone="warning"
                >
                  <span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />
                  <span>待处理</span>
                  {attentionCount > 0 && <span className="tabular-nums opacity-80">{attentionCount}</span>}
                </FilterPill>
              )}

              {(workingCount > 0 || statusFilter === 'working') && (
                <FilterPill
                  active={statusFilter === 'working'}
                  onClick={() => onStatusFilterChange(statusFilter === 'working' ? 'all' : 'working')}
                  tone="success"
                >
                  <span aria-hidden="true" className="size-1.5 rounded-full bg-success motion-safe:animate-pulse" />
                  <span>执行中</span>
                  {workingCount > 0 && <span className="tabular-nums opacity-80">{workingCount}</span>}
                </FilterPill>
              )}

              {(unreadCount > 0 || statusFilter === 'unread') && (
                <FilterPill
                  active={statusFilter === 'unread'}
                  onClick={() => onStatusFilterChange(statusFilter === 'unread' ? 'all' : 'unread')}
                  tone="unread"
                >
                  <span aria-hidden="true" className="size-1.5 rounded-full bg-unread" />
                  <span>未读</span>
                  {unreadCount > 0 && <span className="tabular-nums opacity-80">{unreadCount}</span>}
                </FilterPill>
              )}

              {showStatusPills && (projects.length > 1 || filter !== 'all' || showArchived) && (
                <span aria-hidden="true" className="mx-0.5 h-3.5 w-px shrink-0 bg-border/80" />
              )}

              {projects.length > 1 && (
                <>
                  <FilterPill active={activeProject === null} onClick={() => onSelectProject(null)}>
                    全部项目
                  </FilterPill>
                  {projects.map((project) => (
                    <FilterPill
                      key={project.id}
                      active={activeProject?.id === project.id}
                      onClick={() => onSelectProject(activeProject?.id === project.id ? null : project)}
                    >
                      <span>{project.name}</span>
                      {project.gitBranch && (
                        <span className="max-w-[72px] truncate text-[10px] font-normal opacity-65">
                          · {project.gitBranch}
                        </span>
                      )}
                    </FilterPill>
                  ))}
                </>
              )}

              {filter !== 'all' && (
                <button
                  type="button"
                  onClick={() => onChooseFilter('all')}
                  className="inline-flex h-7.5 shrink-0 items-center gap-1.5 rounded-full border border-white/15 bg-secondary px-2.5 text-[12px] font-medium text-foreground transition-colors active:bg-raised"
                >
                  <ProviderIcon provider={filter} className="size-3.5" />
                  <span>{activeProviderLabel}</span>
                  <X aria-hidden="true" className="size-3 opacity-75" />
                </button>
              )}

              {showArchived && (
                <button
                  type="button"
                  onClick={onToggleArchived}
                  className="inline-flex h-7.5 shrink-0 items-center gap-1 rounded-full border border-sky-400/35 bg-sky-500/15 px-2.5 text-[12px] font-medium text-sky-300 transition-colors active:bg-sky-500/25"
                >
                  <Archive aria-hidden="true" className="size-3" />
                  <span>含归档</span>
                  <X aria-hidden="true" className="size-3 opacity-80" />
                </button>
              )}
            </fieldset>
          </div>
        </div>
      )}
    </header>
  )
}

function FilterPill({
  active,
  tone = 'neutral',
  onClick,
  children,
}: {
  active: boolean
  tone?: 'neutral' | 'warning' | 'success' | 'unread'
  onClick: () => void
  children: ReactNode
}) {
  const activeStyle =
    tone === 'warning'
      ? 'border-warning/40 bg-warning/18 text-warning'
      : tone === 'success'
        ? 'border-success/40 bg-success/16 text-success'
        : tone === 'unread'
          ? 'border-unread/40 bg-unread/16 text-unread'
          : 'border-transparent bg-foreground/92 text-background'

  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`inline-flex h-7.5 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[12px] font-medium whitespace-nowrap transition-[background-color,color,border-color,transform] duration-150 active:scale-95 focus-visible:outline-2 focus-visible:outline-ring ${
        active
          ? activeStyle
          : 'border-border/75 bg-secondary/55 text-muted-foreground hover:text-foreground active:bg-secondary'
      }`}
    >
      {children}
    </button>
  )
}
