import type { Project, ProviderId, ProviderStatus, SessionSummary } from '@aiveos/protocol'
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { TAB_RESELECT_EVENT } from '../components/BottomNav'
import { SessionListSkeleton } from '../components/LoadingStates'
import NewSessionSheet from '../components/NewSessionSheet'
import PullToRefresh from '../components/PullToRefresh'
import SessionActions from '../components/SessionActions'
import SessionList from '../components/SessionList'
import SessionListEmpty from '../components/SessionListEmpty'
import UndoToast from '../components/UndoToast'
import { ApiError } from '../lib/api'
import { lastSessionProvider } from '../lib/newSessionDefaults'
import { getProviderSnapshot, readProviderSnapshot } from '../lib/providerSnapshot'
import { useRunnerId } from '../lib/runnerScope'
import { useRunnerSnapshot } from '../lib/runnerSnapshot'
import {
  cachedSessionList,
  clearSessionLists,
  loadSessionList,
  withSessionStatus,
  withSessionTitle,
} from '../lib/sessionLists'
import { useRunnerUnreadSet } from '../lib/sessionUnread'
import { useWorkspaceStore } from '../lib/workspace'
import { useRunnerSocket } from '../lib/ws'
import NewSessionFab from './sessions/NewSessionFab'
import { type SessionStatusFilter, SessionsHeader } from './sessions/SessionsHeader'
import { countSessionStatuses, filterAndSortSessions, mergeSearchResults } from './sessions/sessionFilters'
import {
  listKey,
  type ProviderFilter,
  persistFilter,
  readStoredFilter,
  SEARCH_DEBOUNCE_MS,
  SESSION_LIMIT,
} from './sessions/storage'
import { useSessionActionsController } from './sessions/useSessionActionsController'
import { useSessionsScroll } from './sessions/useSessionsScroll'

export interface SessionsProps {
  embedded?: boolean
  updateBadge?: ReactNode
  onSelectSession?: (session: SessionSummary) => void
  onSessionsChange?: (sessions: SessionSummary[]) => void
}

export default function Sessions({
  embedded = false,
  updateBadge,
  onSelectSession,
  onSessionsChange,
}: SessionsProps = {}) {
  const navigate = useNavigate()
  const runnerId = useRunnerId()
  const socket = useRunnerSocket()
  const unreadSet = useRunnerUnreadSet(runnerId)

  const projects = useWorkspaceStore((state) => state.projects)
  const defaultCwd = useWorkspaceStore((state) => state.defaultCwd)
  const runnerName = useRunnerSnapshot()?.data.find((r) => r.id === runnerId)?.name
  const lastSessionCwd = useWorkspaceStore((state) => state.lastSessionCwd)
  const setLastSessionCwd = useWorkspaceStore((state) => state.setLastSessionCwd)
  const [filter, setFilter] = useState<ProviderFilter>(readStoredFilter)
  const [initialSessions] = useState(() => cachedSessionList({ provider: filter, limit: SESSION_LIMIT }, runnerId))
  const [providers, setProviders] = useState<ProviderStatus[]>(() => getProviderSnapshot(runnerId)?.data ?? [])
  const [sessions, setSessions] = useState<SessionSummary[]>(() => initialSessions ?? [])
  const [activeProject, setActiveProject] = useState<Project | null>(null)
  const [statusFilter, setStatusFilter] = useState<SessionStatusFilter>('all')
  const [showArchived, setShowArchived] = useState(false)

  const [loading, setLoading] = useState(initialSessions === undefined)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  const [retryPending, setRetryPending] = useState(false)
  const [scrolledDown, setScrolledDown] = useState(false)
  const lastScrollTopRef = useRef(0)

  const discoveryFailed = useCallback((err: Error) => {
    if (
      err.name === 'TimeoutError' ||
      err instanceof TypeError ||
      (err instanceof ApiError && [502, 503, 504].includes(err.status)) ||
      err.message === 'runner_offline'
    ) {
      setRetryPending(true)
    } else setError(err.message)
  }, [])

  useEffect(() => {
    if (!retryPending) return
    const recover = () => {
      setRetryPending(false)
      setRetry((value) => value + 1)
    }
    const timer = window.setTimeout(recover, 5000)
    let previous = socket.state
    const unsubscribe = socket.onState((state) => {
      if (state === 'open' && previous !== 'open') recover()
      previous = state
    })
    return () => {
      window.clearTimeout(timer)
      unsubscribe()
    }
  }, [retryPending, socket])

  const [creating, setCreating] = useState(false)
  const [createInitialCwd, setCreateInitialCwd] = useState<string | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')

  const baseSessionsRef = useRef<{ key: string; rows: SessionSummary[] }>({
    key: '',
    rows: initialSessions ?? [],
  })

  function clearSearch() {
    setSearch('')
    setQuery('')
  }

  /** Only the filter is persisted. The rest of the page is deliberately fresh. */
  const chooseFilter = useCallback((next: ProviderFilter) => {
    persistFilter(next)
    setFilter(next)
  }, [])

  const scopeKey = JSON.stringify([runnerId, listKey(activeProject?.path, showArchived, filter)])
  const { listRef, rememberScroll } = useSessionsScroll(scopeKey, query, loading, sessions.length)

  const [newSessionProvider, setNewSessionProvider] = useState<ProviderId | null>(null)
  const usable = providers.filter((p) => p.available)
  const createWith = providers.find((p) => p.id === newSessionProvider) ?? usable[0] ?? providers[0]

  const names = useMemo(
    () => new Map<string, string>(providers.map((provider) => [provider.id, provider.displayName])),
    [providers],
  )
  const providerName = useCallback((id: string) => names.get(id) ?? id, [names])
  const openSession = useCallback(
    (session: SessionSummary) => {
      if (onSelectSession) onSelectSession(session)
      else navigate(`/chat/${session.id}`)
    },
    [navigate, onSelectSession],
  )

  useEffect(() => {
    if (providers.length === 0) return
    if (filter !== 'all' && !providers.some((p) => p.id === filter)) chooseFilter('all')
  }, [providers, filter, chooseFilter])

  const requestSeq = useRef(0)
  const invalidateSessionLists = useCallback(() => {
    requestSeq.current += 1
    clearSessionLists(runnerId)
  }, [runnerId])

  const loadSessions = useCallback(
    async (cwd: string | undefined, archived: boolean, provider: ProviderFilter, searchText: string, force = false) => {
      const seq = ++requestSeq.current
      const params = {
        provider,
        cwd,
        archived,
        limit: SESSION_LIMIT,
        search: searchText || undefined,
      }
      const key = JSON.stringify([runnerId, listKey(cwd, archived, provider)])
      const cached = cachedSessionList(params, runnerId)
      if (cached && !force) {
        setSessions(cached)
        if (!searchText) baseSessionsRef.current = { key, rows: cached }
        setLoading(false)
      }
      try {
        const data = await loadSessionList(params, force, runnerId)
        if (seq === requestSeq.current) {
          setSessions(data)
          if (!searchText) baseSessionsRef.current = { key, rows: data }
        }
      } catch (err) {
        if (seq === requestSeq.current) throw err
      }
    },
    [runnerId],
  )

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [search])

  useEffect(
    () =>
      socket.onEvent((event) => {
        if (event.kind === 'session.status') {
          setSessions((current) => withSessionStatus(current, event.threadId, event.status))
        } else if (event.kind === 'thread.title' && event.title !== null) {
          const { threadId, title } = event
          setSessions((current) => withSessionTitle(current, threadId, title))
        }
      }),
    [socket],
  )

  useEffect(() => {
    let cancelled = false
    if (retry < 0) return
    readProviderSnapshot(false, runnerId)
      .then((providerRes) => {
        if (cancelled) return
        setProviders(providerRes.data)
      })
      .catch((err) => !cancelled && discoveryFailed(err))
    return () => {
      cancelled = true
    }
  }, [discoveryFailed, retry, runnerId])

  useEffect(() => {
    let cancelled = false
    setError(null)
    if (retry) setLoading(true)
    loadSessions(activeProject?.path, showArchived, filter, query)
      .catch((err) => {
        if (cancelled) return
        discoveryFailed(err)
      })
      .finally(() => !cancelled && setLoading(false))
    return () => {
      cancelled = true
      requestSeq.current += 1
    }
  }, [activeProject, showArchived, loadSessions, filter, query, discoveryFailed, retry])

  const refresh = useCallback(async () => {
    setRefreshing(true)
    try {
      await loadSessions(activeProject?.path, showArchived, filter, query, true)
      setError(null)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setRefreshing(false)
    }
  }, [activeProject?.path, showArchived, filter, query, loadSessions])

  const actions = useSessionActionsController({
    runnerId,
    showArchived,
    setSessions,
    setError,
    invalidateSessionLists,
    refresh,
  })

  useEffect(() => {
    if (embedded) return
    const onTabReselect = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: string }>).detail
      if (detail?.path !== '/') return
      const el = listRef.current
      if (el && el.scrollTop > 12) {
        el.scrollTo({ top: 0, behavior: 'smooth' })
        setScrolledDown(false)
      } else {
        void refresh()
      }
    }
    window.addEventListener(TAB_RESELECT_EVENT, onTabReselect)
    return () => window.removeEventListener(TAB_RESELECT_EVENT, onTabReselect)
  }, [embedded, listRef, refresh])

  const handleScroll = useCallback(() => {
    rememberScroll()
    const el = listRef.current
    if (!el) return
    const top = el.scrollTop
    const delta = top - lastScrollTopRef.current
    lastScrollTopRef.current = top
    if (top <= 20) {
      setScrolledDown(false)
    } else if (delta > 14 && top > 56) {
      setScrolledDown(true)
    } else if (delta < -14) {
      setScrolledDown(false)
    }
  }, [listRef, rememberScroll])

  const openCreateSheet = useCallback(
    (explicitCwd?: string) => {
      const preferred = lastSessionProvider(runnerId)
      setNewSessionProvider(
        usable.find((p) => p.id === filter)?.id ?? usable.find((p) => p.id === preferred)?.id ?? null,
      )
      setCreateInitialCwd(explicitCwd ?? activeProject?.path ?? null)
      setCreating(true)
    },
    [runnerId, usable, filter, activeProject?.path],
  )

  async function handleCreated(session: SessionSummary) {
    setSessions((prev) => [session, ...prev.filter((s) => s.id !== session.id)])
    invalidateSessionLists()
    setLastSessionCwd(session.cwd)
    setCreating(false)
    navigate(`/chat/${session.id}`)
  }

  const activeSearch = search.trim()
  const searchedSessions = useMemo(
    () =>
      mergeSearchResults({
        activeSearch,
        settledQuery: query,
        serverSessions: sessions,
        baseSessions: baseSessionsRef.current.key === scopeKey ? baseSessionsRef.current.rows : [],
      }),
    [activeSearch, query, scopeKey, sessions],
  )

  const { attentionCount, workingCount, unreadCount } = useMemo(
    () => countSessionStatuses(searchedSessions, unreadSet),
    [searchedSessions, unreadSet],
  )

  const visible = useMemo(
    () => filterAndSortSessions(searchedSessions, statusFilter, unreadSet),
    [searchedSessions, statusFilter, unreadSet],
  )

  useEffect(() => {
    onSessionsChange?.(sessions)
  }, [sessions, onSessionsChange])

  const resolvedInitialCwd =
    createInitialCwd || activeProject?.path || lastSessionCwd || defaultCwd || projects[0]?.path || ''

  return (
    <div className="relative flex h-full flex-col overflow-hidden">
      <SessionsHeader
        updateBadge={updateBadge}
        providers={providers}
        filter={filter}
        onChooseFilter={chooseFilter}
        statusFilter={statusFilter}
        onStatusFilterChange={setStatusFilter}
        attentionCount={attentionCount}
        workingCount={workingCount}
        unreadCount={unreadCount}
        searchOpen={searchOpen}
        search={search}
        onToggleSearch={() => {
          if (searchOpen) clearSearch()
          setSearchOpen((v) => !v)
        }}
        onSearchChange={setSearch}
        onClearSearch={clearSearch}
        refreshing={refreshing}
        onRefresh={() => void refresh()}
        onClearAllUnread={() => void socket.clearAllSessionUnread()}
        showArchived={showArchived}
        onToggleArchived={() => setShowArchived((v) => !v)}
        projects={projects}
        activeProject={activeProject}
        onSelectProject={setActiveProject}
        filtersCollapsed={!embedded && scrolledDown}
      />

      <PullToRefresh
        scrollRef={listRef}
        onScroll={handleScroll}
        onRefresh={refresh}
        refreshing={refreshing}
        disabled={embedded}
        className="scroll-y min-h-0 flex-1 pb-24"
      >
        {error && (
          <div className="mx-4 mt-2.5 rounded-xl border border-destructive/40 bg-destructive/15 px-3.5 py-2 text-[12px] text-destructive">
            {error}
          </div>
        )}

        {retryPending && !visible.length ? (
          <div role="status" className="py-20 text-center text-sm text-muted-foreground">
            执行机暂时无响应，正在重试…
          </div>
        ) : loading ? (
          <SessionListSkeleton rows={6} />
        ) : visible.length === 0 ? (
          <SessionListEmpty
            query={activeSearch}
            showArchived={showArchived}
            filter={filter}
            statusFilter={statusFilter}
            providerName={providerName}
            onIncludeArchived={() => setShowArchived(true)}
            onResetFilters={() => {
              setStatusFilter('all')
              chooseFilter('all')
              setActiveProject(null)
            }}
          />
        ) : (
          <SessionList
            sessions={visible}
            providerName={providerName}
            highlightQuery={activeSearch}
            onOpen={openSession}
            onActions={actions.openActions}
            onQuickPin={(s) => void actions.handleQuickPin(s)}
            onQuickArchive={(s) => void actions.handleQuickArchive(s)}
            onQuickDelete={actions.openDeleteConfirm}
          />
        )}
      </PullToRefresh>

      <UndoToast toast={actions.undoToast} onDismiss={actions.dismissUndoToast} />

      <NewSessionFab
        embedded={embedded}
        compact={scrolledDown}
        disabled={projects.length === 0}
        projects={projects}
        activeProject={activeProject}
        onCreate={openCreateSheet}
      />

      {creating && (
        <NewSessionSheet
          mobile
          runnerName={runnerName}
          provider={createWith?.id ?? 'codex'}
          providers={providers}
          onProviderChange={setNewSessionProvider}
          onProvidersRefresh={setProviders}
          projects={projects}
          initialCwd={resolvedInitialCwd}
          onClose={() => {
            setCreating(false)
            setCreateInitialCwd(null)
          }}
          onCreated={handleCreated}
        />
      )}

      {actions.actionsState &&
        (() => {
          const sheetSession = actions.actionsState.session
          return (
            <SessionActions
              session={sheetSession}
              initialMode={actions.actionsState.initialMode}
              onClose={actions.closeActions}
              onRename={(name) => actions.handleRename(sheetSession, name)}
              onDelete={() => actions.handleDelete(sheetSession)}
              onArchived={(archived) => actions.handleArchivedFromSheet(sheetSession, archived)}
              onPinned={(pinned) => actions.handlePinnedFromSheet(sheetSession, pinned)}
            />
          )
        })()}
    </div>
  )
}
