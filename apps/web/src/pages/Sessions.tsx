import { Archive, CheckCheck, Ellipsis, RefreshCw, ChevronDown, Plus, TriangleAlert } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from '../components/ui/dropdown-menu'
import { useRunnerSnapshot } from '../lib/runnerSnapshot'
import { useRunnerId } from '../lib/runnerScope'
import ToolbarRow from '../components/ToolbarRow'
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type {
  ApprovalPolicy,
  ModelInfo,
  Project,
  ProviderId,
  ProviderStatus,
  SandboxMode,
  SessionSummary,
} from '@aiveos/protocol'
import { useRunnerApi, ApiError } from '../lib/api'
import {
  cachedSessionList,
  clearSessionLists,
  loadSessionList,
  withSessionStatus,
  withSessionTitle,
} from '../lib/sessionLists'
import { getProviderSnapshot, readProviderSnapshot } from '../lib/providerSnapshot'
import { useRunnerSocket } from '../lib/ws'
import { useRunnerUnreadSet } from '../lib/sessionUnread'
import { useWorkspaceStore } from '../lib/workspace'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger } from '../components/ui/select'
import RunnerSelector from '../components/RunnerSelector'
import NewSessionSheet from '../components/NewSessionSheet'
import { lastSessionProvider } from '../lib/newSessionDefaults'
import SessionActions from '../components/SessionActions'
import SessionList from '../components/SessionList'
import SessionListEmpty from '../components/SessionListEmpty'
import { SessionListSkeleton } from '../components/LoadingStates'
import ProviderIcon from '../components/ProviderIcon'

/** `'all'` is a first-class value, not "no provider selected". */
type ProviderFilter = 'all' | ProviderId

const FILTER_STORAGE_KEY = 'aiveos.sessionProviderFilter'

// Read at module scope, not in an effect, so the first paint already shows the
// remembered filter. Reading it after mount would render "全部" and then swap
// to the real selection on the next frame.
function readStoredFilter(): ProviderFilter {
  try {
    return (globalThis.localStorage?.getItem(FILTER_STORAGE_KEY) as ProviderFilter) || 'all'
  } catch {
    // Private browsing and locked-down WebViews may reject storage reads.
    return 'all'
  }
}

function persistFilter(filter: ProviderFilter): void {
  try {
    globalThis.localStorage?.setItem(FILTER_STORAGE_KEY, filter)
  } catch {
    // …and writes. A filter that does not survive a reload is not worth an error.
  }
}

/**
 * How long typing settles before the list is refetched.
 *
 * The request is a round trip to a backend that, for Claude, walks every
 * session the CLI knows about, so a keystroke-per-request would put the list
 * behind the typing. Short enough that the result feels like it followed the
 * keystroke, long enough that a word is one request.
 */
const SEARCH_DEBOUNCE_MS = 250
const SESSION_LIMIT = 60

/** Which list this position belongs to — the rows only mean the same thing
 *  under the same filter and the same project. */
function listKey(cwd: string | undefined, archived: boolean, provider: ProviderFilter): string {
  return `${cwd ?? ''}|${archived}|${provider}`
}

/**
 * Where the list was scrolled to, remembered across a detour into a chat.
 *
 * In memory rather than in storage: the case this exists for is "tapped a
 * session, came back", which is a remount inside one page load — the client
 * side router replaces the element, so the browser's own scroll restoration
 * (which only knows about the window) never sees this container at all.
 *
 * The anchor is a session ID, not just a pixel offset, because the list is
 * sorted by "recently touched": the session you just visited can be at the top
 * when you come back, so every row above the fold shifts by one and the same
 * `scrollTop` then frames the wrong conversation. `offset` is how far that row
 * was scrolled past the top edge (0 or a little negative), which is what makes
 * the restore land on the same pixel instead of on the row's edge. `top` is
 * only the fallback for when that row is gone from the (60-row) page.
 */
type ListScroll = { key: string; id: string | null; offset: number; top: number }

let listScroll: ListScroll | null = null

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

  // `searchOpen` and `search` are deliberately NOT persisted and deliberately
  // NOT part of the remembered scroll position's key, even though typing does
  // re-query the list. A search is a temporary look-up on top of a list, and it
  // dies with the page (navigate into a chat and back and the box is gone), so
  // the position worth remembering is the one the list has without it. That is
  // also why `rememberScroll` refuses to record anything while a query is
  // active — see there.
  const [searchOpen, setSearchOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')

  /**
   * Clearing is immediate where typing is debounced, and the asymmetry is the
   * point: waiting out the debounce is what keeps the list from chasing a
   * keystroke, but nobody types "empty". Left debounced, closing the box would
   * leave the list filtered for a quarter of a second with nothing on screen
   * saying why.
   *
   * Setting both is not a race — the effect that runs afterwards schedules the
   * same value 250 ms later, which by then changes nothing.
   */
  function clearSearch() {
    setSearch('')
    setQuery('')
  }

  /** Only the filter is persisted. The rest of the page is deliberately fresh. */
  function chooseFilter(next: ProviderFilter) {
    persistFilter(next)
    setFilter(next)
  }

  const listRef = useRef<HTMLDivElement>(null)
  const queryKey = JSON.stringify([runnerId, listKey(activeProject?.path, showArchived, filter)])
  // Read once, on mount: a position belonging to another filter/project is not
  // a position in this list, so it is dropped rather than clamped into it.
  const pendingScroll = useRef(listScroll?.key === queryKey ? listScroll : null)

  function rememberScroll() {
    const el = listRef.current
    if (!el) return
    // Refused while a search is narrowing the list, and this is the same trap as
    // the one in Files.tsx: a shorter list is clamped by the browser to its own
    // new height, which fires a scroll event and would write that clamped
    // position — usually 0 — as "where the user was". The row they were actually
    // looking at is gone from the results, so the position cannot be expressed
    // in this list at all; the one worth keeping is the one the unfiltered list
    // has, and not recording here is what leaves it intact.
    if (query) return
    const box = el.getBoundingClientRect().top
    // The first row still (even partly) below the top edge is the one the user
    // sees first, so that is what "the position" means.
    const rows = el.querySelectorAll<HTMLElement>('[data-session-id]')
    let start = 0
    let end = rows.length
    while (start < end) {
      const index = Math.floor((start + end) / 2)
      if (rows[index].getBoundingClientRect().bottom > box) end = index
      else start = index + 1
    }
    const row = rows[start]
    listScroll = {
      key: queryKey,
      id: row?.dataset.sessionId ?? null,
      offset: row ? row.getBoundingClientRect().top - box : 0,
      top: el.scrollTop,
    }
  }

  // Laid out, not painted: the rows only exist after the fetch has answered, and
  // restoring in an effect would show the top of the list for one frame first.
  useLayoutEffect(() => {
    const el = listRef.current
    const target = pendingScroll.current
    if (!el || !target || loading) return
    pendingScroll.current = null
    if (target.id !== null) {
      for (const row of el.querySelectorAll<HTMLElement>('[data-session-id]')) {
        if (row.dataset.sessionId !== target.id) continue
        // Put that row back where it was on screen, not merely at the top edge.
        el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - target.offset
        return
      }
    }
    el.scrollTop = target.top
  }, [loading, sessions])

  // Which provider new sessions go to. The LIST shows every provider's
  // sessions at once — the page is "my coding agents", not "one agent" — but
  // creating still needs a single answer, so it defaults to the first provider
  // that is actually usable. Deliberately NOT coupled to the filter: narrowing
  // the list to read old Claude work should not quietly change where the next
  // session goes, and the sheet already offers an explicit choice.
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

  // The browser remembers a filter across deploys; the server does not. A
  // stored id that no longer exists would otherwise pin the list to a provider
  // that will never answer, so drop it once we know what actually exists.
  useEffect(() => {
    if (providers.length === 0) return
    if (filter !== 'all' && !providers.some((p) => p.id === filter)) chooseFilter('all')
  }, [providers, filter])

  /**
   * Answers are only allowed to land in the order they were asked for.
   *
   * Two callers can now be in flight at once (a debounced keystroke and a
   * refresh, or two keystrokes whose round trips cross), and the list is
   * unconditionally replaced by whatever comes back — so without this the older
   * answer wins whenever it is the slower one, and the list settles on results
   * for a query the user has already changed. Counting rather than aborting:
   * the request has already been sent, and a bounced response is cheaper to
   * discard here than to cancel.
   */
  const requestSeq = useRef(0)

  function invalidateSessionLists() {
    requestSeq.current += 1
    clearSessionLists(runnerId)
  }

  const loadSessions = useCallback(
    async (cwd: string | undefined, archived: boolean, provider: ProviderFilter, search: string, force = false) => {
      // ONE request, not one per provider: 'all' asks the server to merge and
      // sort them ("recently touched" is the useful order, and interleaving
      // Codex and Claude by time is the point of 全部 being the default).
      //
      // Fanning out here is what made this page slow. It could not name the
      // providers to fan out to until /api/providers had answered, and probing
      // is the expensive part — Claude's spawns a ~230 MB native CLI binary —
      // so the page sat on 加载中 for as long as the slowest provider took to
      // probe. Nothing about listing sessions needs to know whether a provider
      // is healthy.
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

  // Debounced so the list follows the typing rather than racing it. Note what
  // this effect does NOT do: set `loading`. `正在加载会话…` is a short block, so
  // putting it up on every keystroke would collapse the scroll container to its
  // new height on each one — see the note in `rememberScroll`.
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

  // Provider status changes rarely, so it is fetched once; only the session
  // list is re-fetched on filter changes. The default workspace is deliberately
  // not a filter: changing it must not hide sessions from other directories.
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

  // Fires on mount and on every filter change, and deliberately does NOT wait
  // for /api/providers: the filter already names the provider it wants, and
  // 'all' is a complete answer the server can act on by itself.
  useEffect(() => {
    let cancelled = false
    setError(null)
    if (retry) setLoading(true)
    loadSessions(activeProject?.path, showArchived, filter, query)
      .catch((err) => {
        if (cancelled) return
        // No special case for a remembered filter naming a provider this server
        // no longer has: an unknown `provider` is answered with the DEFAULT
        // provider's sessions (200), not a 404 — verified against the running
        // server. So the worst case is the wrong list for as long as the effect
        // above takes to notice and correct the filter, not an error to show.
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
    // Inserted rather than re-fetched: a brand-new session has no history for
    // the server to return yet, so a reload here would show an empty list.
    setSessions((prev) => [session, ...prev.filter((s) => s.id !== session.id)])
    invalidateSessionLists()
    setLastSessionCwd(session.cwd)
    setCreating(false)
    navigate(`/chat/${session.id}`)
  }

  async function handleRename(session: SessionSummary, name: string) {
    setActionsFor(null)
    invalidateSessionLists()
    // Optimistic — the list is cheap to reload if the server disagrees.
    setSessions((prev) => prev.map((s) => (s.id === session.id ? { ...s, title: name } : s)))
    try {
      await api.renameSession(session.id, name)
      clearSessionLists(runnerId)
    } catch (err) {
      setError((err as Error).message)
      void refresh()
    }
  }

  /**
   * A row changes hands between two lists, and neither direction is a no-op
   * here: archiving removes it from view (this is not the archive) and so does
   * unarchiving from the archive view. Both are removals, because the page
   * shows one of the two sets at a time and the row now belongs to the other.
   *
   * Which of the two happened is not needed to draw the result, so it is not
   * taken: the row leaves either way.
   */
  function handleArchived(session: SessionSummary) {
    invalidateSessionLists()
    setActionsFor(null)
    setSessions((prev) => prev.filter((s) => s.id !== session.id))
  }

  function handlePinned(session: SessionSummary, pinned: boolean) {
    invalidateSessionLists()
    setActionsFor(null)
    // Optimistic, and applied here rather than by refetching: the sort below is
    // what puts the row at the top, so a pin that worked is visible immediately.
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
      // A 404 means it was already gone — the list was stale, and what the user
      // asked for is true now. The row is off the screen already; reporting an
      // error and refreshing would put a red banner on a successful outcome.
      if (err instanceof ApiError && err.status === 404) {
        clearSessionLists(runnerId)
        return
      }
      setError((err as Error).message)
      void refresh()
    }
  }

  /**
   * Pinned first, then "recently touched".
   *
   * Sorted here rather than by the server, and that is a decision rather than
   * laziness: `updatedAt` ordering is produced in three places (each provider's
   * own listing, plus the merge in `routes/sessions.ts` for `provider=all`), and
   * a fourth rule spread across them is three chances to disagree. The pin is
   * the page's own presentation, so it is applied where the rows are drawn.
   *
   * `sort` is stable, so rows that tie keep the order the server sent — which is
   * the recency order, unchanged.
   */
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
            <Select
              value={filter}
              // Radix only ever reports a value that exists as an item below,
              // and those are exactly 'all' and the provider ids.
              onValueChange={(next) => chooseFilter(next as ProviderFilter)}
            >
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
            onClick={() => {
              // Closing also clears: leaving a query behind a hidden box would
              // have the next open silently show a filtered list with nothing on
              // screen explaining why.
              if (searchOpen) clearSearch()
              setSearchOpen((v) => !v)
            }}
            className={`tap ml-auto rounded-xl active:bg-white/5 ${
              searchOpen ? 'text-foreground' : 'text-muted-foreground'
            }`}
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
              <DropdownMenuItem className="min-h-11" disabled={refreshing} onSelect={() => void refresh()}>
                <RefreshCw />
                刷新
              </DropdownMenuItem>
              {unreadSet.size > 0 && (
                <DropdownMenuItem className="min-h-11" onSelect={() => void socket.clearAllSessionUnread()}>
                  <CheckCheck />
                  全部标为已读
                </DropdownMenuItem>
              )}
              <DropdownMenuItem className="min-h-11" onSelect={() => setShowArchived((v) => !v)}>
                <Archive />
                {showArchived ? '隐藏已归档会话' : '显示已归档会话'}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </ToolbarRow>

        {/* Second row, only while searching: this is the field the magnifier
            button above opens. It has its own row because the first one has no
            room left for it (see there), and because a search is a mode — one
            that should be visible as one for as long as it is narrowing the
            list, which a collapsed field with a query in it would not be. */}
        {searchOpen && (
          <div className="flex items-center gap-2 px-4 pb-2">
            <input
              // biome-ignore lint/a11y/noAutofocus: the field is opened by an explicit tap and should be ready to type
              autoFocus
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索标题…"
              aria-label="搜索会话标题"
              className="h-11 min-w-0 flex-1 rounded-xl border border-border bg-secondary px-3 text-[15px] text-foreground placeholder:text-muted-foreground/60 focus:border-primary/60 focus:outline-none"
            />
            {search && (
              <button
                type="button"
                onClick={clearSearch}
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
            <Chip active={activeProject === null} onClick={() => setActiveProject(null)}>
              全部项目
            </Chip>
            {projects.map((project) => (
              <Chip
                key={project.id}
                active={activeProject?.id === project.id}
                onClick={() => setActiveProject(project)}
              >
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
                {unavailable.length === 1
                  ? `${unavailable[0].displayName} 不可用`
                  : `${unavailable.length} 个代理不可用`}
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

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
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
