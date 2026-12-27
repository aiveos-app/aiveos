import type { RefObject } from 'react'
import { CheckCheck, ListFilter, Plus, RefreshCw, Search, X } from 'lucide-react'
import type { Project, ProviderStatus, RunnerInfo } from '@aiveos/protocol'
import ProviderIcon from '../../ProviderIcon'
import RunnerConnectionStatus from '../../RunnerConnectionStatus'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../ui/dropdown-menu'
import { AGENT_TOOL_BUTTON, type ProviderFilter } from './agentSidebarUtils'

export function AgentSidebarToolbar({
  searchInputRef,
  query,
  filterSummary,
  showRunnerHeadings,
  knownRunners,
  runnerFilter,
  providers,
  filter,
  projects,
  selectedProjectPath,
  showArchived,
  hasAnyUnread,
  fetching,
  canCreate,
  onQueryChange,
  onClearSearch,
  onRunnerFilterChange,
  onProviderFilterChange,
  onProjectChange,
  onShowArchivedChange,
  onMarkAllRead,
  onRefresh,
  onCreate,
}: {
  searchInputRef: RefObject<HTMLInputElement | null>
  query: string
  filterSummary: string
  showRunnerHeadings: boolean
  knownRunners: RunnerInfo[]
  runnerFilter: string
  providers: ProviderStatus[]
  filter: ProviderFilter
  projects: Project[]
  selectedProjectPath?: string
  showArchived: boolean
  hasAnyUnread: boolean
  fetching: boolean
  canCreate: boolean
  onQueryChange: (value: string) => void
  onClearSearch: () => void
  onRunnerFilterChange: (value: string) => void
  onProviderFilterChange: (value: ProviderFilter) => void
  onProjectChange: (path: string) => void
  onShowArchivedChange: (archived: boolean) => void
  onMarkAllRead: () => void
  onRefresh: () => void
  onCreate: () => void
}) {
  return (
    <>
      <div className="flex shrink-0 items-center gap-1 px-2 pt-2 pb-1.5">
        <div className="relative flex min-w-0 flex-1 items-center">
          <Search className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground" strokeWidth={1.6} />
          <input
            ref={searchInputRef}
            type="search"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || !query) return
              event.preventDefault()
              event.stopPropagation()
              onClearSearch()
            }}
            placeholder="搜索会话"
            aria-label="搜索会话标题"
            className="h-7 w-full rounded-md border border-border/70 bg-background/70 pl-7 pr-6 text-xs text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button
              type="button"
              onClick={onClearSearch}
              aria-label="清除搜索"
              className="absolute right-1 flex size-5 items-center justify-center rounded text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <X className="size-3" strokeWidth={1.75} />
            </button>
          )}
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              title={filterSummary ? `筛选会话 · ${filterSummary}` : '筛选会话'}
              aria-label={filterSummary ? `筛选会话 · ${filterSummary}` : '筛选会话'}
              className={`${AGENT_TOOL_BUTTON} data-[state=open]:bg-secondary data-[state=open]:text-foreground ${filterSummary ? 'bg-secondary text-foreground' : ''}`}
            >
              <ListFilter className="size-3.5" strokeWidth={1.7} />
              {filterSummary && (
                <span className="absolute top-1 right-1 size-1.5 rounded-full bg-primary ring-1 ring-secondary" />
              )}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-44 rounded-lg">
            {showRunnerHeadings && (
              <>
                <DropdownMenuLabel className="text-xs text-muted-foreground">Runner</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={knownRunners.length === 1 ? knownRunners[0].id : runnerFilter}
                  onValueChange={onRunnerFilterChange}
                >
                  {knownRunners.length > 1 && <DropdownMenuRadioItem value="">全部 Runner</DropdownMenuRadioItem>}
                  {knownRunners.map((runner) => (
                    <DropdownMenuRadioItem key={runner.id} value={runner.id} textValue={runner.name}>
                      <span className="max-w-40 truncate">{runner.name}</span>
                      <span className="ml-auto whitespace-nowrap text-xs text-muted-foreground tabular-nums">
                        <RunnerConnectionStatus runner={runner} />
                      </span>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
                <DropdownMenuSeparator />
              </>
            )}
            {providers.length > 1 && (
              <>
                <DropdownMenuLabel className="text-xs text-muted-foreground">代理</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={filter}
                  onValueChange={(value) => onProviderFilterChange(value as ProviderFilter)}
                >
                  <DropdownMenuRadioItem value="all">全部代理</DropdownMenuRadioItem>
                  {providers.map((item) => (
                    <DropdownMenuRadioItem key={item.id} value={item.id}>
                      <ProviderIcon provider={item.id} />
                      {item.displayName}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
                <DropdownMenuSeparator />
              </>
            )}
            {projects.length > 1 && (
              <>
                <DropdownMenuLabel className="text-xs text-muted-foreground">项目</DropdownMenuLabel>
                <DropdownMenuRadioGroup value={selectedProjectPath ?? ''} onValueChange={onProjectChange}>
                  <DropdownMenuRadioItem value="">全部项目</DropdownMenuRadioItem>
                  {projects.map((item) => (
                    <DropdownMenuRadioItem key={item.id} value={item.path}>
                      {item.name}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuRadioGroup
              value={showArchived ? 'archived' : 'active'}
              onValueChange={(value) => onShowArchivedChange(value === 'archived')}
            >
              <DropdownMenuRadioItem value="active">当前会话</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="archived">已归档会话</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        {hasAnyUnread && (
          <button
            type="button"
            onClick={onMarkAllRead}
            title="全部标为已读"
            aria-label="全部标为已读"
            className={`${AGENT_TOOL_BUTTON} text-primary`}
          >
            <CheckCheck className="size-3.5" strokeWidth={1.75} />
          </button>
        )}
        <button
          type="button"
          onClick={onRefresh}
          disabled={fetching}
          title="刷新会话"
          aria-label="刷新会话"
          className={AGENT_TOOL_BUTTON}
        >
          <RefreshCw className={`size-3.5 ${fetching ? 'motion-safe:animate-spin' : ''}`} strokeWidth={1.6} />
        </button>
        <button
          type="button"
          onClick={onCreate}
          disabled={!canCreate}
          title="新建 Agent 会话"
          aria-label="新建 Agent 会话"
          className={`${AGENT_TOOL_BUTTON} text-foreground`}
        >
          <Plus className="size-4" strokeWidth={1.8} />
        </button>
      </div>

      {filterSummary && (
        <div className="truncate px-3 pt-0.5 pb-1 text-[11px] text-muted-foreground" title={filterSummary}>
          {filterSummary}
        </div>
      )}
    </>
  )
}
