import type { Project, ProviderId, ProviderStatus, SessionSummary } from '@aiveos/protocol'
import { Archive, Plus } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { SessionListSkeleton } from '../components/LoadingStates'
import NewSessionSheet from '../components/NewSessionSheet'
import SessionActions from '../components/SessionActions'
import SessionList from '../components/SessionList'
import SessionListEmpty from '../components/SessionListEmpty'
import { ApiError, useRunnerApi } from '../lib/api'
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
import { SessionsHeader } from './sessions/SessionsHeader'
import {
  listKey,
  type ProviderFilter,
  persistFilter,
  readStoredFilter,
  SEARCH_DEBOUNCE_MS,
  SESSION_LIMIT,
} from './sessions/storage'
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
  const api = useRunnerApi()
  const socket = useRunnerSocket()
  const unreadSet = useRunnerUnreadSet(runnerId)

  const projects = useWorkspaceStore((state) => state.projects)
  const defaultCwd = useWorkspaceStore((state) => state.defaultCwd)
  // This preference belongs to the creation form, not to the global workspace
  // used by Files, Git diff, and Terminal.
  const runnerName = useRunnerSnapshot()?.data.find((r) => r.id === runnerId)?.name
  const lastSessionCwd = useWorkspaceStore((state) => state.lastSessionCwd)
  const setLastSessionCwd = useWorkspaceStore((state) => state.setLastSessionCwd)
  const [filter, setFilter] = useState<ProviderFilter>(readStoredFilter)
  const [initialSessions] = useState(() => cachedSessionList({ provider: filter, limit: SESSION_LIMIT }, runnerId))
  const [providers, setProviders] = useState<ProviderStatus[]>(() => getProviderSnapshot(runnerId)?.data ?? [])
  const [sessions, setSessions] = useState<SessionSummary[]>(() => initialSessions ?? [])
  const [activeProject, setActiveProject] = useState<Project | null>(null)
  const [showArchived, setShowArchived] = useState(false)

  const [loading, setLoading] = useState(initialSessions === undefined)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  const [retryPending, setRetryPending] = useState(false)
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
  const [actionsFor, setActionsFor] = useState<SessionSummary | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')

  function clearSearch() {
    setSearch('')
    setQuery('')
  }

  /** Only the filter is persisted. The rest of the page is deliberately fresh. */
  const chooseFilter = useCallback((next: ProviderFilter) => {
    persistFilter(next)
    setFilter(next)
  }, [])

  const queryKey = JSON.stringify([runnerId, listKey(activeProject?.path, showArchived, filter)])
  const { listRef, rememberScroll } = useSessionsScroll(queryKey, query, loading, sessions.length)

  const [newSessionProvider, setNewSessionProvider] = useState<ProviderId | null>(null)
  const usable = providers.filter((p) => p.available)
  const createWith = providers.find((p) => p.id === newSessionProvider) ?? usable[0] ?? providers[0]

  /** The label for a session's provider, falling back to the raw id. */
  const names = useMemo(
    () => new Map<string, string>(providers.map((provider) => [provider.id, provider.displayName])),
    [providers],
  )
  const providerName = useCallback((id: string) => names.get(id) ?? id, [names])
  const openSession = useCallback(
    (session: SessionSummary) => {
      if (onSelectSession) onSelectSession(session)
      else navigate('/chat/' + session.id)
    },
    [navigate, onSelectSession],
  )

  useEffect(() => {
    if (providers.length === 0) return
    if (filter !== 'all' && !providers.some((p) => p.id === filter)) chooseFilter('all')
  }, [providers, filter, chooseFilter])

  const requestSeq = useRef(0)

  function invalidateSessionLists() {
    requestSeq.current += 1
    clearSessionLists(runnerId)
  }

  const loadSessions = useCallback(
    async (cwd: string | undefined, archived: boolean, provider: ProviderFilter, search: string, force = false) => {
      const seq = ++requestSeq.current
      const params = {
        provider,
        cwd,
        archived,
        limit: SESSION_LIMIT,
        search: search || undefined,
      }
      const cached = cachedSessionList(params, runnerId)
      if (cached && !force) {
        setSessions(cached)
        setLoading(false)
      }
      try {
        const data = await loadSessionList(params, force, runnerId)
        if (seq === requestSeq.current) setSessions(data)
      } catch (error) {
        if (seq === requestSeq.current) throw error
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

  async function refresh() {
    setRefreshing(true)
    try {
      await loadSessions(activeProject?.path, showArchived, filter, query, true)
      setError(null)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setRefreshing(false)
    }
  }

  async function handleCreated(session: SessionSummary) {
    setSessions((prev) => [session, ...prev.filter((s) => s.id !== session.id)])
    invalidateSessionLists()
    setLastSessionCwd(session.cwd)
    setCreating(false)
    navigate(`/chat/${session.id}`)
  }

  async function handleRename(session: SessionSummary, name: string) {
    setActionsFor(null)
    invalidateSessionLists()
    setSessions((prev) => prev.map((s) => (s.id === session.id ? { ...s, title: name } : s)))
    try {
      await api.renameSession(session.id, name)
      clearSessionLists(runnerId)
    } catch (err) {
      setError((err as Error).message)
      void refresh()
    }
  }

  function handleArchived(session: SessionSummary) {
    invalidateSessionLists()
    setActionsFor(null)
    setSessions((prev) => prev.filter((s) => s.id !== session.id))
  }

  function handlePinned(session: SessionSummary, pinned: boolean) {
    invalidateSessionLists()
    setActionsFor(null)
    setSessions((prev) => prev.map((s) => (s.id === session.id ? { ...s, pinned } : s)))
  }

  async function handleDelete(session: SessionSummary) {
    setActionsFor(null)
    invalidateSessionLists()
    setSessions((prev) => prev.filter((s) => s.id !== session.id))
    try {
      await api.deleteSession(session.id)
      clearSessionLists(runnerId)
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        clearSessionLists(runnerId)
        return
      }
      setError((err as Error).message)
      void refresh()
    }
  }

  const visible = useMemo(
    () =>
      [...sessions].sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true) || b.updatedAt - a.updatedAt),
    [sessions],
  )

  const unavailable = providers.filter(
    (provider) => provider.id !== 'opencode' && !provider.available && (filter === 'all' || provider.id === filter),
  )

  useEffect(() => {
    onSessionsChange?.(sessions)
  }, [sessions, onSessionsChange])

  return (
    <div className="relative flex h-full flex-col overflow-hidden">
      <SessionsHeader
        updateBadge={updateBadge}
        providers={providers}
        filter={filter}
        onChooseFilter={chooseFilter}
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
        unreadCount={unreadSet.size}
        onClearAllUnread={() => void socket.clearAllSessionUnread()}
        showArchived={showArchived}
        onToggleArchived={() => setShowArchived((v) => !v)}
        projects={projects}
        activeProject={activeProject}
        onSelectProject={setActiveProject}
        unavailable={unavailable}
      />

      <div ref={listRef} onScroll={rememberScroll} className="scroll-y min-h-0 flex-1 pb-20">
        {error && (
          <div className="border-b border-destructive/50 bg-destructive/15 px-4 py-2 text-[12px] text-destructive">
            {error}
          </div>
        )}

        {showArchived && (
          <button
            type="button"
            className="tap gap-2 px-4 text-sm text-muted-foreground"
            onClick={() => setShowArchived(false)}
          >
            <Archive className="size-4" />
            已包含归档会话 · 隐藏
          </button>
        )}
        {retryPending && !visible.length ? (
          <div role="status" className="py-20 text-center text-sm text-muted-foreground">
            执行机暂时无响应，正在重试…
          </div>
        ) : loading ? (
          <SessionListSkeleton rows={6} />
        ) : visible.length === 0 ? (
          <SessionListEmpty query={query} showArchived={showArchived} filter={filter} providerName={providerName} />
        ) : (
          <SessionList sessions={visible} providerName={providerName} onOpen={openSession} onActions={setActionsFor} />
        )}
      </div>

      <button
        type="button"
        onClick={() => {
          const preferred = lastSessionProvider(runnerId)
          setNewSessionProvider(
            usable.find((p) => p.id === filter)?.id ?? usable.find((p) => p.id === preferred)?.id ?? null,
          )
          setCreating(true)
        }}
        disabled={projects.length === 0}
        className={`tap absolute right-4 bottom-3 z-10 rounded-full bg-primary text-primary-foreground shadow-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-40 ${embedded ? 'size-11' : 'size-14'}`}
        aria-label="新建会话"
        title="新建会话"
      >
        <Plus aria-hidden="true" className="size-6" strokeWidth={2.2} />
      </button>

      {creating && (
        <NewSessionSheet
          mobile
          runnerName={runnerName}
          provider={createWith?.id ?? 'codex'}
          providers={providers}
          onProviderChange={setNewSessionProvider}
          onProvidersRefresh={setProviders}
          projects={projects}
          initialCwd={lastSessionCwd || defaultCwd || projects[0]?.path || ''}
          onClose={() => setCreating(false)}
          onCreated={handleCreated}
        />
      )}

      {actionsFor && (
        <SessionActions
          session={actionsFor}
          onClose={() => setActionsFor(null)}
          onRename={(name) => handleRename(actionsFor, name)}
          onDelete={() => handleDelete(actionsFor)}
          onArchived={() => handleArchived(actionsFor)}
          onPinned={(pinned) => handlePinned(actionsFor, pinned)}
        />
      )}
    </div>
  )
}
