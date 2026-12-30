import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ChevronRight, Plus, Server, NotebookPen } from 'lucide-react'
import { ContextMenu } from 'radix-ui'
import type { ProviderStatus, RunnerInfo } from '@aiveos/protocol'
import { useStore } from 'zustand'
import { readProviderSnapshot } from '../../lib/providerSnapshot'
import { useMemoStore } from '../../lib/memos'
import { RunnerScopeContext, useRunnerId } from '../../lib/runnerScope'
import { getRunnerSnapshot } from '../../lib/runnerSnapshot'
import { notifySessionCreated } from '../../lib/sessionLists'
import { useHasAnyUnread, useSessionUnreadStore } from '../../lib/sessionUnread'
import { getRunnerWorkspaceStore } from '../../lib/workspace'
import { getRunnerSocket } from '../../lib/ws'
import { RunnerConnectionDetails } from '../RunnerConnectionStatus'
import { MemoCountBadge } from '../memos/memoUiUtils'
import SessionCreationSheet from '../SessionCreationSheet'
import WorkbenchContextMenu, { MENU_ITEM } from './WorkbenchContextMenu'
import { RenameRunnerSheet } from './agents/AgentRenameSheets'
import { AgentSidebarToolbar } from './agents/AgentSidebarToolbar'
import {
  AGENT_ROW_ACTION,
  type AgentSidebarProps,
  PROVIDER_NAMES,
  type ProviderFilter,
  readGroupExpansion,
  RUNNER_COLLAPSE_KEY,
  type SessionTarget,
} from './agents/agentSidebarUtils'
import { DesktopRunnerSessions } from './agents/DesktopRunnerSessions'

export default memo(function DesktopAgentSidebar(props: AgentSidebarProps) {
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
  const knownRunners = useMemo(
    () => runners ?? [scopedRunner ?? { id: scope, name: '', online: true, lastSeen: null }],
    [runners, scopedRunner, scope],
  )
  const knownRunnerIds = useMemo(() => knownRunners.map((runner) => runner.id), [knownRunners])
  const hasAnyUnread = useHasAnyUnread(knownRunnerIds)
  const markAllRead = () => {
    const saved = useSessionUnreadStore.getState().saved
    for (const runner of knownRunners) {
      if ((saved.get(runner.id)?.size ?? 0) > 0) {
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

  const lastProviderRefresh = useRef(refresh)
  useEffect(() => {
    const force = lastProviderRefresh.current !== refresh
    lastProviderRefresh.current = refresh
    setProviderError(null)
    if (!targetOnline) return
    let active = true
    void readProviderSnapshot(force, toolbarScope)
      .then(({ data }) => {
        if (active) setProviderLists((current) => ({ ...current, [toolbarScope]: data }))
      })
      .catch((error: Error) => {
        if (active) setProviderError(error.message)
      })
    return () => {
      active = false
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
      return fetching ? [...current, id] : current.filter((item) => item !== id)
    })
  }, [])

  const fetching = loadingScopes.length > 0
  const creationId = props.requestedTarget?.scope ?? creationTarget?.scope ?? toolbarScope
  const creationRunner = runners?.find((runner) => runner.id === creationId)

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden">
      <AgentSidebarToolbar
        searchInputRef={searchInput}
        query={query}
        filterSummary={filterSummary}
        showRunnerHeadings={showRunnerHeadings}
        knownRunners={knownRunners}
        runnerFilter={runnerFilter}
        providers={providers}
        filter={filter}
        projects={projects}
        selectedProjectPath={selectedProject?.path}
        showArchived={showArchived}
        hasAnyUnread={hasAnyUnread}
        fetching={fetching}
        canCreate={targetOnline && projects.length > 0}
        onQueryChange={(value) => {
          setQuery(value)
          if (!value.trim()) setSearch('')
        }}
        onClearSearch={clearSearch}
        onRunnerFilterChange={(value) => {
          setRunnerFilter(value)
          setProject('')
        }}
        onProviderFilterChange={setFilter}
        onProjectChange={setProject}
        onShowArchivedChange={setShowArchived}
        onMarkAllRead={markAllRead}
        onRefresh={() => setRefresh((value) => value + 1)}
        onCreate={() => createFor(toolbarScope)}
      />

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
                <MemoCountBadge
                  target={{ type: 'runner', runnerId: runner.id }}
                  label={runner.name}
                  onClick={() =>
                    useMemoStore
                      .getState()
                      .openTargetSheet({ type: 'runner', runnerId: runner.id }, { runnerName: runner.name })
                  }
                />
                <button
                  type="button"
                  title={`在 ${runner.name} 新建会话`}
                  aria-label={`在 ${runner.name} 新建会话`}
                  disabled={!runner.online}
                  className={AGENT_ROW_ACTION}
                  onClick={() => createFor(runner.id)}
                >
                  <Plus aria-hidden="true" className="size-3" />
                </button>
              </div>
            )
            return (
              <RunnerScopeContext.Provider key={runner.id} value={runner.id}>
                {showRunnerHeadings && (
                  <WorkbenchContextMenu label="Runner 操作" trigger={heading} container={props.menuContainer}>
                    <ContextMenu.Item
                      className={MENU_ITEM}
                      onSelect={() =>
                        useMemoStore
                          .getState()
                          .openTargetSheet({ type: 'runner', runnerId: runner.id }, { runnerName: runner.name })
                      }
                    >
                      <NotebookPen aria-hidden="true" className="size-3.5" />
                      机器备忘录
                    </ContextMenu.Item>
                    {(runner.managed || runner.id === defaultRunnerId) && (
                      <ContextMenu.Item className={MENU_ITEM} onSelect={() => setRenamingRunner(runner)}>
                        重命名 Runner
                      </ContextMenu.Item>
                    )}
                  </WorkbenchContextMenu>
                )}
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
          <SessionCreationSheet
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

export { SessionCreationSheet as DesktopSessionCreation }
