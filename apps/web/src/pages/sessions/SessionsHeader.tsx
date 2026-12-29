import type { Project, ProviderStatus } from '@aiveos/protocol'
import { Archive, CheckCheck, ChevronDown, Ellipsis, RefreshCw, StickyNote, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import { useMemoStore } from '../../lib/memos'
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
import type { ProviderFilter } from './storage'

export interface SessionsHeaderProps {
  updateBadge?: ReactNode
  providers: ProviderStatus[]
  filter: ProviderFilter
  onChooseFilter: (next: ProviderFilter) => void
  searchOpen: boolean
  search: string
  onToggleSearch: () => void
  onSearchChange: (value: string) => void
  onClearSearch: () => void
  refreshing: boolean
  onRefresh: () => void
  unreadCount: number
  onClearAllUnread: () => void
  showArchived: boolean
  onToggleArchived: () => void
  projects: Project[]
  activeProject: Project | null
  onSelectProject: (project: Project | null) => void
  unavailable: ProviderStatus[]
}

export function SessionsHeader({
  updateBadge,
  providers,
  filter,
  onChooseFilter,
  searchOpen,
  search,
  onToggleSearch,
  onSearchChange,
  onClearSearch,
  refreshing,
  onRefresh,
  unreadCount,
  onClearAllUnread,
  showArchived,
  onToggleArchived,
  projects,
  activeProject,
  onSelectProject,
  unavailable,
}: SessionsHeaderProps) {
  const openMemosCount = useMemoStore((s) => s.open)
  return (
    <header className="safe-top shrink-0 border-b border-border bg-background/95 backdrop-blur-xl">
      {/* Keep the runner and provider selectors in the same header row. */}
      <ToolbarRow>
        <div
          className={`mx-2 flex shrink-0 items-center text-[22px] ${updateBadge ? 'max-[340px]:ml-0 max-[340px]:text-lg' : ''}`}
        >
          <h1 className="leading-7 font-semibold">会话</h1>
          {updateBadge}
        </div>
        <RunnerSelector compact showName />

        {providers.length > 1 ? (
          <Select value={filter} onValueChange={(next) => onChooseFilter(next as ProviderFilter)}>
            <SelectTrigger
              aria-label="筛选代理"
              title={`筛选代理：${filter === 'all' ? '全部' : (providers.find((p) => p.id === filter)?.displayName ?? filter)}`}
              className="relative h-11 min-w-11 shrink-0 justify-center gap-1.5 rounded-xl border-0 bg-transparent px-2 text-xs font-medium shadow-none focus-visible:ring-2 data-[size=default]:h-11 dark:bg-transparent dark:hover:bg-transparent [&>svg:last-child]:hidden"
            >
              <ProviderIcon provider={filter} className="size-4" />
              <span className="hidden min-[370px]:inline text-[13px] text-muted-foreground">
                {filter === 'all' ? '代理' : '已筛选'}
              </span>
              {filter !== 'all' && (
                <span aria-hidden="true" className="absolute right-2 top-2 size-1.5 rounded-full bg-primary" />
              )}
            </SelectTrigger>
            <SelectContent
              position="popper"
              align="start"
              className="min-w-48 rounded-xl border-border bg-popover p-1 shadow-xl"
            >
              <SelectGroup>
                <SelectLabel className="px-2 pb-2 text-[11px] font-normal">筛选代理</SelectLabel>
                <SelectItem value="all" className="min-h-11 rounded-lg">
                  全部
                </SelectItem>
                {providers.map((p) => (
                  <SelectItem key={p.id} value={p.id} className="min-h-11 rounded-lg">
                    {/* Provider availability remains visible in the menu. */}
                    <span
                      className={`inline-block size-1.5 shrink-0 rounded-full ${
                        p.available ? 'bg-success' : 'bg-warning'
                      }`}
                    />
                    <ProviderIcon provider={p.id} />
                    {p.displayName}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        ) : (
          // No choice to offer, but the row still needs something to push the
          // refresh button to the right edge.
          <div className="flex-1" />
        )}

        <button
          type="button"
          onClick={() => useMemoStore.getState().openAllSheet()}
          className="tap relative ml-auto rounded-xl text-muted-foreground active:bg-white/5"
          aria-label="备忘录"
          title="备忘录"
        >
          <StickyNote aria-hidden="true" className="size-5" strokeWidth={1.7} />
          {openMemosCount > 0 && (
            <span aria-hidden="true" className="absolute top-2.5 right-2.5 size-1.5 rounded-full bg-amber-400" />
          )}
        </button>

        <button
          type="button"
          onClick={onToggleSearch}
          className={`tap rounded-xl active:bg-white/5 ${searchOpen ? 'text-foreground' : 'text-muted-foreground'}`}
          aria-label={searchOpen ? '关闭搜索' : '搜索会话'}
          aria-expanded={searchOpen}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            className="h-5 w-5"
          >
            <circle cx="11" cy="11" r="6.5" />
            <path d="M16 16l4.5 4.5" strokeLinecap="round" />
          </svg>
        </button>

        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <button type="button" aria-label="更多列表操作" className="tap rounded-xl text-muted-foreground">
              <Ellipsis className="size-5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" collisionPadding={8}>
            <DropdownMenuItem className="min-h-11" disabled={refreshing} onSelect={onRefresh}>
              <RefreshCw />
              刷新
            </DropdownMenuItem>
            {unreadCount > 0 && (
              <DropdownMenuItem className="min-h-11" onSelect={onClearAllUnread}>
                <CheckCheck />
                全部标为已读
              </DropdownMenuItem>
            )}
            <DropdownMenuItem className="min-h-11" onSelect={onToggleArchived}>
              <Archive />
              {showArchived ? '隐藏已归档会话' : '显示已归档会话'}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </ToolbarRow>

      {searchOpen && (
        <div className="flex items-center gap-2 px-4 pb-2">
          <input
            // biome-ignore lint/a11y/noAutofocus: the field is opened by an explicit tap and should be ready to type
            autoFocus
            type="search"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="搜索标题…"
            aria-label="搜索会话标题"
            className="h-11 min-w-0 flex-1 rounded-xl border border-border bg-secondary px-3 text-[15px] text-foreground placeholder:text-muted-foreground/60 focus:border-primary/60 focus:outline-none"
          />
          {search && (
            <button
              type="button"
              onClick={onClearSearch}
              className="tap rounded-xl px-2 text-xs text-muted-foreground active:bg-white/5"
            >
              清除
            </button>
          )}
        </div>
      )}

      {projects.length > 1 && (
        <fieldset
          aria-label="筛选项目"
          className="scroll-x flex min-w-0 items-stretch gap-1 border-0 px-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          <Chip active={activeProject === null} onClick={() => onSelectProject(null)}>
            全部项目
          </Chip>
          {projects.map((project) => (
            <Chip key={project.id} active={activeProject?.id === project.id} onClick={() => onSelectProject(project)}>
              <span>{project.name}</span>
              {project.gitBranch && (
                <span className="text-[10px] font-normal text-muted-foreground/75">· {project.gitBranch}</span>
              )}
            </Chip>
          ))}
        </fieldset>
      )}

      {unavailable.length > 0 && (
        <details className="group border-t border-border bg-warning/5 text-warning">
          <summary className="tap flex w-full cursor-pointer list-none items-center justify-between gap-2 px-4 text-xs [&::-webkit-details-marker]:hidden">
            <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate">
              {unavailable.length === 1 ? `${unavailable[0].displayName} 不可用` : `${unavailable.length} 个代理不可用`}
            </span>
            <ChevronDown aria-hidden="true" className="size-4 shrink-0 transition-transform group-open:rotate-180" />
          </summary>
          <div className="space-y-2 px-4 pb-3 text-xs leading-relaxed">
            {unavailable.map((provider) => (
              <p key={provider.id}>
                {provider.displayName} · {provider.detail ?? '不可用'}
              </p>
            ))}
          </div>
        </details>
      )}
    </header>
  )
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`relative flex h-10 shrink-0 items-center gap-1 px-2.5 text-[13px] whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-ring ${
        active
          ? 'font-medium text-foreground after:absolute after:inset-x-2.5 after:bottom-0 after:h-0.5 after:rounded-full after:bg-primary after:content-[""]'
          : 'text-muted-foreground active:text-foreground'
      }`}
    >
      {children}
    </button>
  )
}
