import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Bot, ChevronRight, Folder, FolderOpen, Pencil, Plus, StickyNote } from 'lucide-react'
import { ContextMenu } from 'radix-ui'
import { useStore } from 'zustand'
import { getRunnerApi } from '../../../lib/api'
import { groupSessionsByWorkspace, type WorkspaceSessionGroup } from '../../../lib/desktopSessions'
import { useMemoStore } from '../../../lib/memos'
import { runnerStorageKey } from '../../../lib/runner'
import { useRunnerId } from '../../../lib/runnerScope'
import {
  cachedSessionList,
  clearSessionLists,
  loadSessionList,
  onSessionCreated,
  onSessionMutated,
  onSessionRenamed,
  updateSessionListsStatus,
  withSessionStatus,
} from '../../../lib/sessionLists'
import { useRunnerUnreadSet } from '../../../lib/sessionUnread'
import { getRunnerWorkspaceStore, isPathInside } from '../../../lib/workspace'
import { acquireRunnerSocket, getRunnerSocket } from '../../../lib/ws'
import { SessionListSkeleton } from '../../LoadingStates'
import { MemoCountBadge } from '../../memos/memoUiUtils'
import WorkbenchContextMenu, { MENU_ITEM } from '../WorkbenchContextMenu'
import { RenameProjectSheet } from './AgentRenameSheets'
import {
  type AgentSidebarProps,
  matchesTitle,
  type ProviderFilter,
  readGroupExpansion,
  type SessionListResult,
  type SessionTarget,
  type SessionUpdate,
} from './agentSidebarUtils'
import { DesktopSessionRow } from './DesktopSessionRow'

export function DesktopRunnerSessions({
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
}: Pick<AgentSidebarProps, 'menuContainer' | 'activeThreadId' | 'visibleThreadIds' | 'onSelectSession'> & {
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
                      {group.cwd && (
                        <MemoCountBadge
                          target={{ type: 'project', runnerId: scope, projectPath: group.cwd }}
                          label={group.name}
                        />
                      )}
                      <span
                        className={`shrink-0 text-[10px] tabular-nums ${group.attention ? 'text-warning' : group.working ? 'text-success' : unreadCount ? 'text-unread font-medium' : 'text-muted-foreground'}`}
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
                  <ContextMenu.Item
                    className={MENU_ITEM}
                    disabled={!group.cwd}
                    onSelect={() =>
                      useMemoStore
                        .getState()
                        .openTargetSheet(
                          { type: 'project', runnerId: scope, projectPath: group.cwd },
                          { projectName: group.name, projectPath: group.cwd },
                        )
                    }
                  >
                    <StickyNote aria-hidden="true" className="size-3.5" />
                    项目备忘录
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
