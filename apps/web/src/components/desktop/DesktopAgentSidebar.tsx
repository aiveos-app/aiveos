import { SessionMark } from '../SessionColors'
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  Bot,
  CheckCheck,
  ChevronRight,
  Columns2,
  Ellipsis,
  Folder,
  FolderOpen,
  ListFilter,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Server,
  X,
} from 'lucide-react'
import { ContextMenu } from 'radix-ui'
import type { ProviderId, ProviderStatus, RunnerInfo, SessionSummary } from '@aiveos/protocol'
import { useStore } from 'zustand'
import { api, getRunnerApi } from '../../lib/api'
import { runnerAdminError } from '../../lib/runnerAdmin'
import {
  cachedSessionList,
  clearSessionLists,
  loadSessionList,
  notifySessionCreated,
  onSessionCreated,
  onSessionMutated,
  onSessionRenamed,
  updateSessionListsStatus,
  withSessionStatus,
} from '../../lib/sessionLists'
import { useAllUnreadMap, useRunnerUnreadSet, useSessionUnread } from '../../lib/sessionUnread'
import { relativeTime } from '../../lib/format'
import { groupSessionsByWorkspace, sidebarSessionTitle, type WorkspaceSessionGroup } from '../../lib/desktopSessions'
import { runnerStorageKey } from '../../lib/runner'
import { RunnerScopeContext, useRunnerId } from '../../lib/runnerScope'
import { getRunnerSnapshot } from '../../lib/runnerSnapshot'
import { getRunnerWorkspaceStore, isPathInside } from '../../lib/workspace'
import { acquireRunnerSocket, getRunnerSocket } from '../../lib/ws'
import NewSessionSheet from '../NewSessionSheet'
import { lastSessionProvider } from '../../lib/newSessionDefaults'
import Sheet from '../Sheet'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import ProviderIcon from '../ProviderIcon'
import RunnerConnectionStatus, { RunnerConnectionDetails } from '../RunnerConnectionStatus'
import WorkbenchContextMenu, { MENU_ITEM } from './WorkbenchContextMenu'
import { SessionListSkeleton } from '../LoadingStates'
import { DesktopSessionMenu, useDesktopSessionActions } from './DesktopSessionActions'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu'

type ProviderFilter = 'all' | ProviderId
type SessionUpdate = (sessions: SessionSummary[], search: string) => SessionSummary[]

interface SessionListResult {
  key: string
  search: string
  sessions: SessionSummary[]
}

interface SessionTarget {
  runnerId: string
  threadId: string
}

interface SidebarProps {
  revealTarget?: SessionTarget
  menuContainer: HTMLElement | null
  activeThreadId: string | null
  visibleThreadIds: string[]
  activeRunnerId?: string
  visibleSessions?: SessionTarget[]
  runners?: RunnerInfo[]
  defaultRunnerId?: string
  requestedTarget?: { scope: string; cwd: string }
  creating: boolean
  setCreating: (creating: boolean) => void
  onSelectSession: (session: SessionSummary, runnerId: string) => void
  onRunnerRenamed: (id: string, name: string) => void
}

const PROVIDER_NAMES: Record<ProviderId, string> = {
  codex: 'Codex',
  claude: 'Claude',
  opencode: 'OpenCode',
  antigravity: 'Antigravity',
}

function readGroupExpansion(key: string): Record<string, boolean> {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? '{}')
    return Object.fromEntries(
      Object.entries(stored).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'),
    )
  } catch {
    return {}
  }
}

const SESSION_STATUS: Record<SessionSummary['status'], { label: string; color: string }> = {
  idle: { label: '空闲', color: 'bg-muted-foreground/35' },
  working: { label: '运行中', color: 'bg-success motion-safe:animate-pulse' },
  waitingApproval: { label: '等待审批', color: 'bg-warning' },
  waitingInput: { label: '等待输入', color: 'bg-warning' },
  error: { label: '出错', color: 'bg-destructive' },
}

const TOOL_BUTTON =
  'relative flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-40'

const ROW_ACTION =
  'flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-raised hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none'
const RUNNER_COLLAPSE_KEY = 'aiveos.workbench.runnerCollapse.v1'

export default memo(function DesktopAgentSidebar(props: SidebarProps) {
  const { runners, activeRunnerId, defaultRunnerId, creating, setCreating } = props
  const scope = useRunnerId()
  const [scopedRunner] = useState(() => getRunnerSnapshot()?.data.find((runner) => runner.id === scope))
  const [runnerFilter, setRunnerFilter] = useState('')
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [runnerCollapsed, setRunnerCollapsed] = useState(() => readGroupExpansion(RUNNER_COLLAPSE_KEY))
  const [searchCollapsedRunners, setSearchCollapsedRunners] = useState<Record<string, boolean>>({})
  const runnerProjectsId = useId()
  const [refresh, setRefresh] = useState(0)
  const [loadingScopes, setLoadingScopes] = useState<string[]>([])
  const [filter, setFilter] = useState<ProviderFilter>('all')
  const [project, setProjectValue] = useState<{ scope: string; path: string }>()
  const [showArchived, setShowArchived] = useState(false)
  const [creationTarget, setCreationTarget] = useState<{ scope: string; cwd?: string }>()
  const [renamingRunner, setRenamingRunner] = useState<RunnerInfo>()
  const knownRunners = runners ?? [scopedRunner ?? { id: scope, name: '', online: true, lastSeen: null }]
  const unreadMap = useAllUnreadMap()
  const hasAnyUnread = knownRunners.some((runner) => (unreadMap.get(runner.id)?.size ?? 0) > 0)
  const markAllRead = () => {
    for (const runner of knownRunners) {
      if ((unreadMap.get(runner.id)?.size ?? 0) > 0) {
        void getRunnerSocket(runner.id).clearAllSessionUnread()
      }
    }
  }
  const showRunnerHeadings = runners ? runners.length > 0 : Boolean(scopedRunner)
  const filteredRunner = runners?.find((runner) => runner.id === runnerFilter)
  const selectedRunner =
    filteredRunner ??
    runners?.find((runner) => runner.id === project?.scope) ??
    runners?.find((runner) => runner.id === activeRunnerId) ??
    runners?.find((runner) => runner.id === defaultRunnerId) ??
    runners?.[0]
  const toolbarScope = selectedRunner?.id ?? scope
  const targetOnline = selectedRunner?.online ?? true
  const [providerLists, setProviderLists] = useState<Record<string, ProviderStatus[]>>({})
  const [providerError, setProviderError] = useState<string | null>(null)
  const providers = providerLists[toolbarScope] ?? []
  const workspace = getRunnerWorkspaceStore(toolbarScope)
  const projects = useStore(workspace, (state) => state.projects)
  const selectedProject =
    project?.scope === toolbarScope ? projects.find((item) => item.path === project.path) : undefined
  const setProject = (path: string) => setProjectValue(path ? { scope: toolbarScope, path } : undefined)
  const filterSummary = [
    filteredRunner?.name,
    filter !== 'all' && PROVIDER_NAMES[filter],
    selectedProject?.name,
    showArchived && '已归档',
  ]
    .filter(Boolean)
    .join(' ? ')
  const searchInput = useRef<HTMLInputElement>(null)
  const sessionList = useRef<HTMLElement>(null)
  const revealAnimation = useRef<Animation>(null)
  const { revealTarget } = props
  const [pendingReveal, setPendingReveal] = useState<SessionTarget>()
  const finishReveal = useCallback((row?: HTMLButtonElement) => {
    const list = sessionList.current
    if (list?.clientHeight && row?.clientHeight) {
      // Scroll the session list directly so the workbench tabs stay in place.
      const bounds = row.getBoundingClientRect()
      const top = bounds.top - list.getBoundingClientRect().top - list.clientTop
      list.scrollTop += top - (list.clientHeight - bounds.height) / 2

      const highlight = {
        backgroundColor: 'color-mix(in srgb, var(--workbench-focus) 24%, transparent)',
        boxShadow: 'inset 0 0 0 2px var(--workbench-focus)',
      }
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      revealAnimation.current = row.animate(
        reducedMotion
          ? [highlight, highlight]
          : [highlight, { ...highlight, offset: 0.35 }, { backgroundColor: 'transparent', boxShadow: 'none' }],
        { id: 'workbench-session-reveal', duration: 1800, easing: 'ease-out' },
      )
    }
    setPendingReveal(undefined)
  }, [])

  useEffect(() => {
    if (!revealTarget) return
    setQuery('')
    setSearch('')
    setFilter('all')
    setRunnerFilter('')
    setProjectValue(undefined)
    setShowArchived(false)
    setRunnerCollapsed((current) => ({ ...current, [revealTarget.runnerId]: false }))
    setPendingReveal(revealTarget)
    return () => revealAnimation.current?.cancel()
  }, [revealTarget])

  useEffect(() => {
    const timeout = setTimeout(() => setSearch(query.trim()), 250)
    return () => clearTimeout(timeout)
  }, [query])

  useEffect(() => setSearchCollapsedRunners({}), [search])

  useEffect(() => {
    try {
      localStorage.setItem(RUNNER_COLLAPSE_KEY, JSON.stringify(runnerCollapsed))
    } catch {
      // The sidebar still works when browser storage is disabled.
    }
  }, [runnerCollapsed])

  // biome-ignore lint/correctness/useExhaustiveDependencies: the refresh button reloads providers alongside the sessions.
  useEffect(() => {
    setProviderError(null)
    if (!targetOnline) return
    let active = true
    const controller = new AbortController()
    void getRunnerApi(toolbarScope)
      .providers(undefined, controller.signal)
      .then(({ data }) => {
        if (active) setProviderLists((current) => ({ ...current, [toolbarScope]: data }))
      })
      .catch((error: Error) => {
        if (active) setProviderError(error.message)
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [toolbarScope, refresh, targetOnline])

  useEffect(() => {
    if (targetOnline) void workspace.getState().load()
  }, [targetOnline, workspace])

  useEffect(() => {
    if (!creating) setCreationTarget(undefined)
  }, [creating])

  function clearSearch() {
    setQuery('')
    setSearch('')
    searchInput.current?.focus()
  }

  function createFor(id: string, cwd?: string) {
    setCreationTarget({ scope: id, cwd })
    setCreating(true)
  }

  const onFetching = useCallback((id: string, fetching: boolean) => {
    setLoadingScopes((current) => {
      if (current.includes(id) === fetching) return current
      return fetching ? [...current, id] : current.filter((scope) => scope !== id)
    })
  }, [])

  const fetching = loadingScopes.length > 0

  const creationId = props.requestedTarget?.scope ?? creationTarget?.scope ?? toolbarScope
  const creationRunner = runners?.find((runner) => runner.id === creationId)

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center gap-1 px-2 pt-2 pb-1.5">
        <div className="relative flex min-w-0 flex-1 items-center">
          <Search className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground" strokeWidth={1.6} />
          <input
            ref={searchInput}
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              if (!event.target.value.trim()) setSearch('')
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || !query) return
              event.preventDefault()
              event.stopPropagation()
              clearSearch()
            }}
            placeholder="搜索会话"
            aria-label="搜索会话标题"
            className="h-7 w-full rounded-md border border-border/70 bg-background/70 pl-7 pr-6 text-xs text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button
              type="button"
              onClick={clearSearch}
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
              className={`${TOOL_BUTTON} data-[state=open]:bg-secondary data-[state=open]:text-foreground ${filterSummary ? 'bg-secondary text-foreground' : ''}`}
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
                  onValueChange={(value) => {
                    setRunnerFilter(value)
                    setProject('')
                  }}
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
                <DropdownMenuRadioGroup value={filter} onValueChange={(value) => setFilter(value as ProviderFilter)}>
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
                <DropdownMenuRadioGroup value={selectedProject?.path ?? ''} onValueChange={setProject}>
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
              onValueChange={(value) => setShowArchived(value === 'archived')}
            >
              <DropdownMenuRadioItem value="active">当前会话</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="archived">已归档会话</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        {hasAnyUnread && (
          <button
            type="button"
            onClick={markAllRead}
            title="全部标为已读"
            aria-label="全部标为已读"
            className={`${TOOL_BUTTON} text-primary`}
          >
            <CheckCheck className="size-3.5" strokeWidth={1.75} />
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            setRefresh((value) => value + 1)
          }}
          disabled={fetching}
          title="刷新会话"
          aria-label="刷新会话"
          className={TOOL_BUTTON}
        >
          <RefreshCw className={`size-3.5 ${fetching ? 'motion-safe:animate-spin' : ''}`} strokeWidth={1.6} />
        </button>
        <button
          type="button"
          onClick={() => createFor(toolbarScope)}
          disabled={!targetOnline || projects.length === 0}
          title="新建 Agent 会话"
          aria-label="新建 Agent 会话"
          className={`${TOOL_BUTTON} text-foreground`}
        >
          <Plus className="size-4" strokeWidth={1.8} />
        </button>
      </div>

      {filterSummary && (
        <div className="truncate px-3 pt-0.5 pb-1 text-[11px] text-muted-foreground" title={filterSummary}>
          {filterSummary}
        </div>
      )}

      <section
        ref={sessionList}
        className="scroll-y min-h-0 flex-1 space-y-2 px-2 py-1"
        aria-label="会话列表"
        aria-busy={fetching}
      >
        {providerError && (
          <div role="alert" className="rounded-md bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
            {providerError}
          </div>
        )}
        {knownRunners
          .filter(
            (runner) =>
              (!filteredRunner || runner.id === filteredRunner.id) && (!project || runner.id === project.scope),
          )
          .map((runner) => {
            const collapsed = search ? searchCollapsedRunners : runnerCollapsed
            const setCollapsed = search ? setSearchCollapsedRunners : setRunnerCollapsed
            const expanded = !showRunnerHeadings || collapsed[runner.id] !== true
            const projectsId = `${runnerProjectsId}-projects-${runner.id}`
            const statusId = `${runnerProjectsId}-status-${runner.id}`
            const status = runner.online ? '在线' : '离线'
            const heading = (
              <div className="flex min-w-0 items-center rounded-md bg-secondary/55 pr-1 text-muted-foreground">
                <button
                  type="button"
                  aria-label={`${runner.name} 的项目`}
                  aria-describedby={statusId}
                  aria-expanded={expanded}
                  aria-controls={projectsId}
                  onClick={() => setCollapsed((current) => ({ ...current, [runner.id]: current[runner.id] !== true }))}
                  className="flex min-h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 text-left hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
                >
                  <ChevronRight
                    aria-hidden="true"
                    className={`size-3 shrink-0 transition-transform ${expanded ? 'rotate-90' : ''}`}
                    strokeWidth={1.7}
                  />
                  <Server aria-hidden="true" className="size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground" title={runner.name}>
                    {runner.name}
                  </span>
                  {runner.online && <RunnerConnectionDetails scope={runner.id} />}
                  <span
                    aria-hidden="true"
                    title={status}
                    className={`mr-1 size-1.5 shrink-0 rounded-full ${runner.online ? 'bg-success/70' : 'border border-muted-foreground/70'}`}
                  />
                  <span id={statusId} className="sr-only">
                    {status}
                  </span>
                </button>
                <button
                  type="button"
                  title={`在 ${runner.name} 新建会话`}
                  aria-label={`在 ${runner.name} 新建会话`}
                  disabled={!runner.online}
                  className={ROW_ACTION}
                  onClick={() => createFor(runner.id)}
                >
                  <Plus aria-hidden="true" className="size-3" />
                </button>
              </div>
            )
            return (
              <RunnerScopeContext.Provider key={runner.id} value={runner.id}>
                {showRunnerHeadings &&
                  (runner.managed || runner.id === defaultRunnerId ? (
                    <WorkbenchContextMenu label="Runner 操作" trigger={heading} container={props.menuContainer}>
                      <ContextMenu.Item className={MENU_ITEM} onSelect={() => setRenamingRunner(runner)}>
                        重命名 Runner
                      </ContextMenu.Item>
                    </WorkbenchContextMenu>
                  ) : (
                    heading
                  ))}
                <div
                  id={projectsId}
                  hidden={!expanded}
                  className={showRunnerHeadings ? 'workbench-tree-children mt-1' : undefined}
                >
                  <DesktopRunnerSessions
                    reveal={pendingReveal?.runnerId === runner.id ? pendingReveal : undefined}
                    onRevealed={finishReveal}
                    setShowArchived={setShowArchived}
                    menuContainer={props.menuContainer}
                    online={runner.online}
                    scoped={Boolean(runners)}
                    activeThreadId={!runners || activeRunnerId === runner.id ? props.activeThreadId : null}
                    visibleThreadIds={
                      props.visibleSessions
                        ?.filter((session) => session.runnerId === runner.id)
                        .map(({ threadId }) => threadId) ?? (runners ? [] : props.visibleThreadIds)
                    }
                    onFetching={onFetching}
                    onSelectSession={props.onSelectSession}
                    onCreateSession={createFor}
                    filter={filter}
                    cwd={project?.scope === runner.id ? project.path : undefined}
                    showArchived={showArchived}
                    search={search}
                    refresh={refresh}
                  />
                </div>
              </RunnerScopeContext.Provider>
            )
          })}
      </section>
      {renamingRunner && (
        <RenameRunnerSheet
          runner={renamingRunner}
          onClose={() => setRenamingRunner(undefined)}
          onRenamed={props.onRunnerRenamed}
        />
      )}
      {creating && (
        <RunnerScopeContext.Provider key={creationId} value={creationId}>
          <DesktopSessionCreation
            filter={filter}
            cwd={
              props.requestedTarget?.cwd ??
              creationTarget?.cwd ??
              (project?.scope === creationId ? project.path : undefined)
            }
            runner={creationRunner}
            onClose={() => setCreating(false)}
            onCreated={(session) => {
              notifySessionCreated(creationId, session)
              setCreating(false)
              props.onSelectSession(session, creationId)
            }}
          />
        </RunnerScopeContext.Provider>
      )}
    </div>
  )
})

export function DesktopSessionCreation({
  mobile = false,
  filter,
  cwd,
  runner,
  onClose,
  onCreated,
}: {
  mobile?: boolean
  filter: ProviderFilter
  cwd?: string
  runner?: RunnerInfo
  onClose: () => void
  onCreated: (session: SessionSummary) => void
}) {
  const scope = useRunnerId()
  const workspace = getRunnerWorkspaceStore(scope)
  const projects = useStore(workspace, (state) => state.projects)
  const loaded = useStore(workspace, (state) => state.loaded)
  const workspaceError = useStore(workspace, (state) => state.error)
  const defaultCwd = useStore(workspace, (state) => state.defaultCwd)
  const lastSessionCwd = useStore(workspace, (state) => state.lastSessionCwd)
  const [providers, setProviders] = useState<ProviderStatus[]>()
  const [provider, setProvider] = useState<ProviderId>()
  const [providerError, setProviderError] = useState(false)

  useEffect(() => {
    if (runner?.online === false) return
    let active = true
    void workspace.getState().load()
    void getRunnerApi(scope)
      .providers()
      .then(({ data }) => {
        if (!active) return
        setProviders(data)
        const preferred = lastSessionProvider(scope)
        setProvider(
          data.find((item) => item.id === filter && item.available)?.id ??
            data.find((item) => item.id === preferred && item.available)?.id ??
            data.find((item) => item.available)?.id ??
            data.find((item) => item.id === 'antigravity')?.id,
        )
      })
      .catch(() => {
        if (active) setProviderError(true)
      })
    return () => {
      active = false
    }
  }, [filter, runner?.online, scope, workspace])

  if (
    runner?.online === false ||
    providerError ||
    workspaceError ||
    !loaded ||
    !providers ||
    !provider ||
    !projects.length
  ) {
    const message =
      runner?.online === false
        ? 'Runner 已离线，请重新连接后再试。'
        : providerError || workspaceError
          ? '暂时无法读取代理或工作目录。'
          : !loaded || !providers
            ? '正在读取代理和工作目录…'
            : !projects.length
              ? '请先配置此 Runner 的工作目录。'
              : '此 Runner 暂无可用代理。'
    return (
      <Sheet title={runner ? `新建会话 · ${runner.name}` : '新建会话'} onClose={onClose}>
        <p className="px-4 py-8 text-sm text-muted-foreground">{message}</p>
      </Sheet>
    )
  }

  return (
    <NewSessionSheet
      mobile={mobile}
      provider={provider}
      providers={providers}
      onProviderChange={setProvider}
      onProvidersRefresh={(data) => {
        setProviders(data)
        if (!data.some((item) => item.id === provider)) setProvider(data.find((item) => item.available)?.id)
      }}
      projects={projects}
      initialCwd={cwd || lastSessionCwd || defaultCwd || projects[0]?.path || ''}
      cwdHint={cwd ? '可浏览执行机上的文件夹' : undefined}
      onClose={onClose}
      runnerName={runner?.name}
      onCreated={(session) => {
        workspace.getState().setLastSessionCwd(session.cwd)
        onCreated(session)
      }}
    />
  )
}

function DesktopRunnerSessions({
  reveal,
  onRevealed,
  setShowArchived,
  menuContainer,
  activeThreadId,
  visibleThreadIds,
  onFetching,
  onSelectSession,
  onCreateSession,
  online,
  scoped,
  filter,
  cwd,
  showArchived,
  search,
  refresh,
}: Pick<SidebarProps, 'menuContainer' | 'activeThreadId' | 'visibleThreadIds' | 'onSelectSession'> & {
  online: boolean
  reveal?: SessionTarget
  onRevealed: (row?: HTMLButtonElement) => void
  setShowArchived: (archived: boolean) => void
  onFetching: (id: string, fetching: boolean) => void
  onCreateSession: (id: string, cwd: string) => void
  scoped: boolean
  filter: ProviderFilter
  cwd?: string
  showArchived: boolean
  search: string
  refresh: number
}) {
  const scope = useRunnerId()
  const api = getRunnerApi(scope)
  const workspace = getRunnerWorkspaceStore(scope)
  const projects = useStore(workspace, (state) => state.projects)
  const projectNames = useStore(workspace, (state) => state.projectNames)
  const [renamingProject, setRenamingProject] = useState<WorkspaceSessionGroup>()
  const expansionKey = runnerStorageKey('aiveos.desktopSessionGroups', scope)
  const [result, setResult] = useState<SessionListResult | null>(null)
  const [fetching, setFetching] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [groupExpansion, setGroupExpansion] = useState(() => readGroupExpansion(expansionKey))
  const [searchCollapsed, setSearchCollapsed] = useState<string[]>([])
  const sessionRequest = useRef<SessionUpdate[] | null>(null)
  const lastRefresh = useRef(refresh)
  const filterKey = JSON.stringify([filter, cwd, showArchived])

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new search starts with all matching groups open.
  useEffect(() => setSearchCollapsed([]), [search])

  useEffect(() => {
    onFetching(scope, fetching)
    return () => onFetching(scope, false)
  }, [fetching, onFetching, scope])

  useEffect(() => {
    if (scoped && online) return acquireRunnerSocket(scope)
  }, [online, scope, scoped])

  useEffect(() => {
    if (online) void workspace.getState().load()
  }, [online, workspace])

  const loadSessions = useCallback(
    async (force = false) => {
      if (!online) {
        setFetching(false)
        return
      }
      // A result must belong to the latest request. Changes received while it
      // was pending must also survive the response.
      const updates: SessionUpdate[] = []
      sessionRequest.current = updates
      setFetching(true)
      setError(null)
      const params = { provider: filter, cwd, archived: showArchived, limit: 60, search: search || undefined }
      const cached = cachedSessionList(params, scope)
      if (cached && !force) setResult({ key: filterKey, search, sessions: cached })
      try {
        const data = await loadSessionList(params, force, scope)
        if (sessionRequest.current !== updates) return
        setResult({
          key: filterKey,
          search,
          sessions: updates.reduce((sessions, update) => update(sessions, search), data),
        })
      } catch (err) {
        if (sessionRequest.current === updates) setError((err as Error).message)
      } finally {
        if (sessionRequest.current === updates) {
          sessionRequest.current = null
          setFetching(false)
        }
      }
    },
    [cwd, filter, filterKey, online, scope, search, showArchived],
  )

  useEffect(() => {
    const force = lastRefresh.current !== refresh
    lastRefresh.current = refresh
    void loadSessions(force)
    return () => {
      sessionRequest.current = null
    }
  }, [loadSessions, refresh])

  const updateSessions = useCallback((update: SessionUpdate) => {
    sessionRequest.current?.push(update)
    setResult((current) => {
      if (!current) return current
      const sessions = update(current.sessions, current.search)
      return sessions === current.sessions ? current : { ...current, sessions }
    })
  }, [])

  useEffect(
    () =>
      getRunnerSocket(scope).onEvent((event) => {
        if (event.kind === 'conversation.agentChanged') {
          clearSessionLists(scope)
          void loadSessions(true)
          return
        }
        if (event.kind !== 'session.status') return
        updateSessionListsStatus(event.threadId, event.status, scope)
        updateSessions((sessions) => withSessionStatus(sessions, event.threadId, event.status))
      }),
    [loadSessions, scope, updateSessions],
  )

  const unreadSet = useRunnerUnreadSet(scope)
  const visible = result?.key === filterKey ? result : null
  const groups = useMemo(
    () =>
      groupSessionsByWorkspace(
        visible?.sessions ?? [],
        !search && !showArchived && filter === 'all' ? projects.filter((project) => !cwd || project.path === cwd) : [],
        projectNames,
      ),
    [visible, search, showArchived, filter, projects, projectNames, cwd],
  )
  const selectedGroupKey = groups.find((group) => group.sessions.some((session) => session.id === activeThreadId))?.key
  const searching = Boolean(visible?.search)
  const revealRow = useRef<HTMLButtonElement>(null)
  const revealGroup = reveal && groups.find((group) => group.sessions.some((item) => item.id === reveal.threadId))
  const collapsed = revealGroup && groupExpansion[revealGroup.key] === false

  useEffect(() => {
    if (!reveal || search || filter !== 'all' || cwd || sessionRequest.current || fetching) return
    if (revealGroup) {
      if (collapsed || !revealRow.current) {
        setGroupExpansion((current) => ({ ...current, [revealGroup.key]: true }))
        return
      }
      onRevealed(revealRow.current)
      return
    }
    if (!online || !visible || visible.search) {
      setError('无法定位该会话')
      onRevealed()
      return
    }
    // The session may be older than the first page of results.
    let cancelled = false
    void api
      .session(reveal.threadId, { limit: 1, items: 1 })
      .then(({ session }) => {
        if (cancelled) return
        if (Boolean(session.archived) !== showArchived) {
          setShowArchived(Boolean(session.archived))
          return
        }
        updateSessions((sessions) =>
          sessions.some((item) => item.id === session.id) ? sessions : [...sessions, session],
        )
      })
      .catch(() => {
        if (cancelled) return
        setError('无法定位该会话')
        onRevealed()
      })
    return () => {
      cancelled = true
    }
  }, [
    reveal,
    search,
    filter,
    cwd,
    fetching,
    revealGroup,
    collapsed,
    online,
    visible,
    api,
    showArchived,
    setShowArchived,
    updateSessions,
    onRevealed,
  ])

  useEffect(() => {
    if (!activeThreadId || selectedGroupKey === undefined) return
    setGroupExpansion((current) => {
      if (current[selectedGroupKey] !== false) return current
      return { ...current, [selectedGroupKey]: true }
    })
  }, [activeThreadId, selectedGroupKey])

  useEffect(() => {
    try {
      localStorage.setItem(expansionKey, JSON.stringify(groupExpansion))
    } catch {
      // Folding still works when browser storage is unavailable.
    }
  }, [expansionKey, groupExpansion])

  function toggleGroup(key: string, expanded: boolean) {
    if (searching) {
      setSearchCollapsed((current) => (expanded ? [...current, key] : current.filter((item) => item !== key)))
    } else {
      setGroupExpansion((current) => ({ ...current, [key]: !expanded }))
    }
  }

  useEffect(
    () =>
      onSessionCreated(scope, (session) => {
        if (
          Boolean(session.archived) !== showArchived ||
          (filter !== 'all' && session.provider !== filter) ||
          (cwd && !isPathInside(session.cwd, cwd))
        )
          return
        updateSessions((sessions, query) =>
          matchesTitle(session.title, query)
            ? [session, ...sessions.filter((item) => item.id !== session.id)]
            : sessions,
        )
      }),
    [cwd, filter, scope, showArchived, updateSessions],
  )

  useEffect(
    () =>
      onSessionRenamed(scope, (id, title) => {
        if (search) void loadSessions(true)
        updateSessions((sessions, query) =>
          matchesTitle(title, query)
            ? sessions.map((item) => (item.id === id ? { ...item, title } : item))
            : sessions.filter((item) => item.id !== id),
        )
      }),
    [loadSessions, scope, search, updateSessions],
  )

  useEffect(
    () =>
      onSessionMutated(scope, (session, change) => {
        updateSessions((sessions) => {
          if (!change || ('archived' in change && change.archived !== showArchived))
            return sessions.filter((item) => item.id !== session.id)
          return sessions.map((item) => (item.id === session.id ? { ...item, ...change } : item))
        })
        if (change && 'archived' in change && change.archived === showArchived) void loadSessions(true)
      }),
    [loadSessions, scope, showArchived, updateSessions],
  )

  return (
    <div className="space-y-1" aria-busy={fetching}>
      {error && (
        <div role="alert" className="rounded-md bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
          {error}
        </div>
      )}
      {!visible && !online && groups.length === 0 ? null : !visible && fetching ? (
        <SessionListSkeleton compact rows={5} />
      ) : groups.length > 0 ? (
        groups.map((group, index) => {
          const selected = group.key === selectedGroupKey
          const containsOpenSession = group.sessions.some((session) => visibleThreadIds.includes(session.id))
          const defaultExpanded =
            selected ||
            containsOpenSession ||
            group.attention > 0 ||
            group.working > 0 ||
            (selectedGroupKey === undefined && index === 0)
          const expanded = searching
            ? !searchCollapsed.includes(group.key)
            : Object.hasOwn(groupExpansion, group.key)
              ? groupExpansion[group.key]
              : defaultExpanded
          const unreadCount = group.sessions.reduce(
            (count, session) => count + (unreadSet.has(session.id) && session.status === 'idle' ? 1 : 0),
            0,
          )
          const FolderIcon = expanded ? FolderOpen : Folder
          const activity = group.attention
            ? `${group.attention} 待处理`
            : group.working
              ? `${group.working} 运行中`
              : unreadCount
                ? `${unreadCount} 未读`
                : ''
          const projectCounts = [
            group.attention && `${group.attention} 个待处理`,
            group.working && `${group.working} 个运行中`,
            unreadCount && `${unreadCount} 个未读`,
            `${group.sessions.length} 个会话`,
          ]
            .filter(Boolean)
            .join(' · ')
          return (
            <section key={group.key} aria-label={group.path || group.name}>
              <h3>
                <WorkbenchContextMenu
                  label="项目操作"
                  container={menuContainer}
                  trigger={
                    <button
                      type="button"
                      aria-expanded={expanded}
                      title={group.path || group.name}
                      onClick={() => toggleGroup(group.key, expanded)}
                      className="flex min-h-7 w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-muted-foreground hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
                    >
                      <ChevronRight
                        aria-hidden="true"
                        className={`size-3 shrink-0 transition-transform ${expanded ? 'rotate-90' : ''}`}
                        strokeWidth={1.7}
                      />
                      <FolderIcon aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={1.6} />
                      <span className="min-w-0 flex-1">
                        <span
                          className={`block truncate text-xs font-medium ${selected ? 'text-foreground' : 'text-foreground/85'}`}
                        >
                          {group.name}
                        </span>
                        {group.parent && (
                          <span className="block truncate text-[10px] font-normal text-muted-foreground">
                            {group.parent}
                          </span>
                        )}
                      </span>
                      {!expanded && containsOpenSession && (
                        <span className="size-1.5 shrink-0 rounded-full bg-primary" title="已打开会话" />
                      )}
                      <span
                        className={`shrink-0 text-[10px] tabular-nums ${group.attention ? 'text-warning' : group.working ? 'text-success' : unreadCount ? 'text-primary font-medium' : 'text-muted-foreground'}`}
                        title={projectCounts}
                      >
                        {activity || group.sessions.length}
                      </span>
                    </button>
                  }
                >
                  <ContextMenu.Item
                    className={MENU_ITEM}
                    disabled={!online || !group.cwd}
                    onSelect={() => onCreateSession(scope, group.cwd)}
                  >
                    <Plus aria-hidden="true" className="size-3.5" />
                    {online ? '在此目录新建会话' : 'Runner 离线，暂无法新建会话'}
                  </ContextMenu.Item>
                  <ContextMenu.Item
                    className={MENU_ITEM}
                    disabled={!online || !group.cwd}
                    onSelect={() => setRenamingProject(group)}
                  >
                    <Pencil aria-hidden="true" className="size-3.5" />
                    重命名项目
                  </ContextMenu.Item>
                </WorkbenchContextMenu>
              </h3>
              {expanded && group.sessions.length > 0 && (
                <ul className="workbench-tree-children space-y-0.5">
                  {group.sessions.map((session) => (
                    <DesktopSessionRow
                      revealRef={session.id === reveal?.threadId ? revealRow : undefined}
                      key={session.id}
                      scope={scope}
                      session={session}
                      selected={session.id === activeThreadId}
                      secondary={visibleThreadIds.includes(session.id)}
                      onSelectSession={onSelectSession}
                    />
                  ))}
                </ul>
              )}
            </section>
          )
        })
      ) : (
        <div className="flex flex-col items-center gap-2 py-10 text-center text-xs text-muted-foreground">
          <Bot className="size-5 opacity-60" strokeWidth={1.5} />
          <span>{search ? '没有匹配的会话' : showArchived ? '暂无已归档会话' : '暂无会话'}</span>
        </div>
      )}

      {renamingProject && (
        <RenameProjectSheet
          project={renamingProject}
          onClose={() => setRenamingProject(undefined)}
          onRename={(name) => workspace.getState().renameProject(renamingProject.cwd, name)}
        />
      )}
    </div>
  )
}

const DesktopSessionRow = memo(function DesktopSessionRow({
  revealRef,
  scope,
  session,
  selected,
  secondary,
  onSelectSession,
}: {
  scope: string
  session: SessionSummary
  selected: boolean
  revealRef?: React.Ref<HTMLButtonElement>
  secondary: boolean
  onSelectSession: (session: SessionSummary, scope: string) => void
}) {
  const actions = useDesktopSessionActions()
  const unread = useSessionUnread(scope, session.id)
  const showUnreadDot = unread && session.status === 'idle'
  const title = session.title || '未命名会话'
  const status = SESSION_STATUS[session.status]
  const statusLabel = showUnreadDot ? '未读' : status.label
  const time = relativeTime(session.updatedAt)
  const providerName = PROVIDER_NAMES[session.provider] ?? session.provider
  return (
    <DesktopSessionMenu
      session={session}
      scope={scope}
      trigger={
        <li
          className={`group relative flex items-center rounded-md transition-colors ${
            selected
              ? 'workbench-tree-current text-foreground'
              : secondary
                ? 'bg-secondary text-foreground'
                : 'text-foreground/85 hover:bg-secondary/55'
          }`}
        >
          <SessionMark id={session.id} scope={scope} />
          <button
            type="button"
            ref={revealRef}
            aria-current={selected || undefined}
            title={showUnreadDot ? `${title} · 未读` : title}
            onClick={() => onSelectSession(session, scope)}
            className="flex min-w-0 flex-1 items-start gap-1.5 rounded-md px-1.5 py-1.5 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
          >
            <span
              className="relative flex size-5 shrink-0 items-center justify-center rounded bg-secondary/50"
              title={`${providerName} · ${statusLabel}`}
            >
              <ProviderIcon provider={session.provider} className="size-4" />
              <span className="sr-only">
                {providerName} · {statusLabel}
              </span>
              {session.status !== 'idle' ? (
                <span
                  className={`absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-card ${status.color}`}
                />
              ) : showUnreadDot ? (
                <span className="absolute -right-0.5 -bottom-0.5 size-2 rounded-full bg-primary ring-2 ring-card" />
              ) : null}
            </span>
            <span className="min-w-0 flex-1">
              <span
                className={`line-clamp-2 text-[12.5px] leading-4 break-words ${
                  showUnreadDot ? 'font-semibold text-foreground' : 'font-medium'
                }`}
              >
                {sidebarSessionTitle(session)}
              </span>
              <span className="mt-0.5 flex min-h-5 items-center gap-1.5 pr-12 text-[10px] leading-3.5 text-muted-foreground">
                {session.pinned && <Pin className="size-3 shrink-0" strokeWidth={1.6} aria-label="已置顶" />}
                {showUnreadDot && <span className="shrink-0 font-medium text-primary">未读</span>}
                {time && <span className="truncate">{time}</span>}
              </span>
            </span>
          </button>
          <div
            className={`absolute right-1 bottom-1 flex items-center gap-0.5 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 ${selected || secondary ? 'opacity-100' : 'opacity-0'}`}
          >
            <button
              type="button"
              title={actions.canSplit ? '分屏打开' : '已达到四分屏上限'}
              aria-label={`分屏打开 ${title}`}
              disabled={!actions.canSplit}
              onClick={() => actions.split(session, scope)}
              className={`${ROW_ACTION} disabled:opacity-30`}
            >
              <Columns2 className="size-3" strokeWidth={1.7} />
            </button>
            <button
              type="button"
              title="更多操作"
              aria-label={`${title} 的更多操作`}
              aria-haspopup="dialog"
              onClick={() => actions.open({ scope, session })}
              className={ROW_ACTION}
            >
              <Ellipsis className="size-3.5" strokeWidth={1.7} />
            </button>
          </div>
        </li>
      }
    />
  )
})

function RenameProjectSheet({
  project,
  onClose,
  onRename,
}: {
  project: WorkspaceSessionGroup
  onClose: () => void
  onRename: (name: string) => Promise<void>
}) {
  const [name, setName] = useState(project.name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const trimmed = name.trim()
  const canSave = Boolean(trimmed && trimmed !== project.name && trimmed.length <= 100 && !busy)

  async function save() {
    if (!canSave) return
    setBusy(true)
    setError(undefined)
    try {
      await onRename(trimmed)
      onClose()
    } catch (error) {
      setError(error instanceof Error ? error.message : '项目更名失败')
      setBusy(false)
    }
  }

  return (
    <Sheet title="重命名项目" onClose={onClose} dismissable={!busy}>
      <form
        className="space-y-3 px-4 pt-2 pb-4"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <p className="break-all font-mono text-xs text-muted-foreground">{project.cwd}</p>
        <Input
          aria-label="项目名称"
          autoFocus
          maxLength={100}
          value={name}
          disabled={busy}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setName(event.target.value)}
        />
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" className="w-full" disabled={!canSave}>
          {busy ? '保存中…' : '保存'}
        </Button>
      </form>
    </Sheet>
  )
}

function RenameRunnerSheet({
  runner,
  onClose,
  onRenamed,
}: {
  runner: RunnerInfo
  onClose: () => void
  onRenamed: (id: string, name: string) => void
}) {
  const [name, setName] = useState(runner.name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const trimmed = name.trim()
  const canSave = Boolean(trimmed && trimmed !== runner.name && trimmed.length <= 100 && !busy)

  async function save() {
    if (!canSave) return
    setBusy(true)
    setError(undefined)
    try {
      const renamed = await api.renameRunner(runner.id, trimmed)
      onRenamed(renamed.id, renamed.name)
      onClose()
    } catch (error) {
      setError(runnerAdminError(error))
      setBusy(false)
    }
  }

  return (
    <Sheet title="重命名 Runner" onClose={onClose} dismissable={!busy}>
      <form
        className="space-y-3 px-4 pt-2 pb-4"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <Input
          aria-label="Runner 名称"
          autoFocus
          maxLength={100}
          value={name}
          disabled={busy}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setName(event.target.value)}
        />
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" className="w-full" disabled={!canSave}>
          {busy ? '保存中…' : '保存'}
        </Button>
      </form>
    </Sheet>
  )
}

function matchesTitle(title: string, query: string) {
  return title.toLocaleLowerCase().includes(query.toLocaleLowerCase())
}
