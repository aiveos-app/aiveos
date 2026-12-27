import { lazy, memo, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Navigate, Route, Routes, useLocation, useMatch, useNavigate } from 'react-router-dom'
import { RotateCcw, WifiOff } from 'lucide-react'
import type { SessionSummary } from '@aiveos/protocol'
import { api, ApiError } from './lib/api'
import { setWorkbenchNamespace, workbenchRuntime } from './lib/runtime'
import { acquireRunnerSocket, useRunnerSocket } from './lib/ws'
import Sessions from './pages/Sessions'
import BottomNav from './components/BottomNav'
import { AppBootSplash, PaneLoadingBar } from './components/LoadingStates'
import { useUpdateBadge } from './components/UpdateBadge'
import { Button } from './components/ui/button'
import { useWorkspaceStore } from './lib/workspace'
import { SwitchRunnerContext, useRunnerId } from './lib/runnerScope'
import { currentRouteLocation, pathAfterScope, runnerSwitchUrl } from './lib/runner'
import { routeTitle, useDocumentTitle } from './lib/title'
import { useIsDesktop } from './lib/viewport'
import { clearSessionLists, updateSessionListsStatus } from './lib/sessionLists'
import { clearFileSnapshots } from './lib/fileSnapshots'
import { clearFileUploads } from './lib/fileUploads'
import {
  clearRunnerSnapshot,
  preferredRunner,
  publishRunnerSnapshot,
  readRunnerSnapshot,
  useRunnerSnapshot,
} from './lib/runnerSnapshot'
import { clearProviderSnapshots } from './lib/providerSnapshot'
import { clearApprovalStores } from './lib/approvals'
import { clearSessionStatuses } from './lib/sessionStatus'
import { clearCommitRequests } from './lib/commitSuggestion'
import { clearPendingInserts } from './lib/composerBridge'
import { clearPreviewHistory } from './lib/preview'
import { gitDrafts, gitSelected, gitScroll } from './lib/gitReview'
import { clearChatDrafts } from './lib/chatDrafts'
import { clearSessionFavorites } from './lib/sessionFavorites'
import { clearSessionUnreadStores } from './lib/sessionUnread'

// The landing page stays eager; everything else is fetched when its route is
// opened. That keeps xterm (Terminal) and react-markdown (Chat / Files) out of
// the first load.
const PinLogin = lazy(() => import('./pages/Login'))
const MobilePreviewHost = lazy(() => import('./components/PortPreviewSheet'))
const Chat = lazy(() => import('./pages/Chat'))
const Bots = memo(lazy(() => import('./pages/Bots')))
const Files = memo(lazy(() => import('./pages/Files')))
const Terminal = memo(lazy(() => import('./pages/Terminal')))
const Settings = lazy(() => import('./pages/Settings'))
const DesktopWorkbenchShell = lazy(() => import('./components/desktop/DesktopWorkbenchShell'))

function PageFallback({ full = false, label }: { full?: boolean; label?: string }) {
  return full ? <AppBootSplash full label={label} /> : <PaneLoadingBar label={label} />
}

const MAX_MOBILE_CHATS = 2
const MOBILE_HOME_TAB_KEY = 'aiveos.mobileHomeTab'

function readMobileHomeTab(): '/' | '/bots' {
  try {
    return globalThis.localStorage?.getItem(MOBILE_HOME_TAB_KEY) === '/bots' ? '/bots' : '/'
  } catch {
    return '/'
  }
}

function saveMobileHomeTab(path: '/' | '/bots'): void {
  try {
    globalThis.localStorage?.setItem(MOBILE_HOME_TAB_KEY, path)
  } catch {
    // Locked-down WebViews may reject storage writes.
  }
}

function MobileSessions({ visible }: { visible: boolean }) {
  // Keep monitoring running updates without re-rendering open chats on every poll.
  const updateBadge = useUpdateBadge()
  return visible ? <Sessions updateBadge={updateBadge} /> : null
}

function MobilePages({ onLogout }: { onLogout: () => void }) {
  const location = useLocation()
  const pathname = location.pathname.replace(/\/+$/, '').toLowerCase() || '/'
  const settingsSection = pathname === '/settings' ? new URLSearchParams(location.search).get('section') : null
  const navigate = useNavigate()
  const threadId = useMatch('/chat/:threadId')?.params.threadId
  const navigateRef = useRef(navigate)
  useLayoutEffect(() => {
    navigateRef.current = navigate
  }, [navigate])
  const [recentChats, setRecentChats] = useState<string[]>([])
  const [botsVisited, setBotsVisited] = useState(pathname === '/bots')
  const [terminalVisited, setTerminalVisited] = useState(pathname === '/terminal')
  const [filesVisited, setFilesVisited] = useState(pathname === '/files')
  const [lastSettingsSection, setLastSettingsSection] = useState(settingsSection)
  const lastListPathRef = useRef<'/' | '/bots'>(pathname === '/bots' ? '/bots' : '/')
  const [restoreBotsHome, setRestoreBotsHome] = useState(() => pathname === '/' && readMobileHomeTab() === '/bots')
  const chatIds = [...new Set([...(threadId ? [threadId] : []), ...recentChats])].slice(0, MAX_MOBILE_CHATS)
  const exitChat = useCallback(() => navigateRef.current(lastListPathRef.current), [])
  const selectChat = useCallback(
    (session: SessionSummary) => navigateRef.current(`/chat/${encodeURIComponent(session.id)}`, { replace: true }),
    [],
  )

  useEffect(() => {
    if (restoreBotsHome && pathname !== '/') setRestoreBotsHome(false)
  }, [pathname, restoreBotsHome])

  useEffect(() => {
    if (threadId)
      setRecentChats((previous) =>
        previous[0] === threadId
          ? previous
          : [threadId, ...previous.filter((id) => id !== threadId)].slice(0, MAX_MOBILE_CHATS),
      )
  }, [threadId])
  useEffect(() => {
    if (pathname === '/bots') {
      setBotsVisited(true)
      lastListPathRef.current = '/bots'
    } else if (pathname === '/') {
      lastListPathRef.current = '/'
    }
    if (pathname === '/terminal') setTerminalVisited(true)
    if (pathname === '/files') setFilesVisited(true)
  }, [pathname])
  useLayoutEffect(() => {
    if (pathname === '/settings') setLastSettingsSection(settingsSection)
  }, [pathname, settingsSection])

  if (restoreBotsHome && pathname === '/') return <Navigate to="/bots" replace />
  if (!threadId && !['/', '/bots', '/files', '/terminal', '/settings'].includes(pathname))
    return <Navigate to="/" replace />

  return (
    <div className="app-height flex flex-col overflow-hidden">
      <main className="relative min-h-0 flex-1">
        {settingsSection !== 'updates' && <MobileSessions visible={pathname === '/'} />}
        {(botsVisited || pathname === '/bots') && (
          <div hidden={pathname !== '/bots'} inert={pathname !== '/bots'} className="h-full">
            <Suspense fallback={<PageFallback />}>
              <Bots visible={pathname === '/bots'} />
            </Suspense>
          </div>
        )}
        {chatIds.map((id) => (
          <div key={id} hidden={id !== threadId} inert={id !== threadId} className="h-full">
            <Suspense fallback={<PageFallback />}>
              <Chat threadId={id} visible={threadId === id} onExit={exitChat} onSelectSession={selectChat} />
            </Suspense>
          </div>
        ))}
        {(filesVisited || pathname === '/files') && (
          <div hidden={pathname !== '/files'} inert={pathname !== '/files'} className="h-full">
            <Suspense fallback={<PageFallback />}>
              <Files visible={pathname === '/files'} />
            </Suspense>
          </div>
        )}
        {(terminalVisited || pathname === '/terminal') && (
          <div hidden={pathname !== '/terminal'} inert={pathname !== '/terminal'} className="h-full">
            <Suspense fallback={<PageFallback />}>
              <Terminal visible={pathname === '/terminal'} autoFocus={!workbenchRuntime().onSwitchServer} />
            </Suspense>
          </div>
        )}
        {pathname === '/settings' && (
          <Suspense fallback={<PageFallback />}>
            <Settings onLogout={onLogout} />
          </Suspense>
        )}
      </main>
      <Suspense fallback={null}>
        <MobilePreviewHost />
      </Suspense>
      {!threadId && (
        <BottomNav
          settingsSection={pathname === '/settings' ? null : lastSettingsSection}
          onSelectPrimaryTab={saveMobileHomeTab}
        />
      )}
    </div>
  )
}

type AuthState = 'checking' | 'authed' | 'anonymous' | 'offline'

export default function App() {
  const runnerId = useRunnerId()
  const switchRunner = useContext(SwitchRunnerContext)
  const socket = useRunnerSocket()
  const {
    Login = PinLogin,
    Setup,
    preferUnifiedWorkbench,
    verifySession,
    offlineMessage,
    onSwitchServer,
  } = workbenchRuntime()
  const [auth, setAuth] = useState<AuthState>('checking')
  const [workbenchRunners, setWorkbenchRunners] = useState<Awaited<ReturnType<typeof readRunnerSnapshot>>>()
  const runnerSnapshot = useRunnerSnapshot()
  const hasRunnerSnapshot = Boolean(runnerSnapshot)
  const initialRoute = currentRouteLocation()
  const entryPath = useRef(initialRoute.pathname.replace(/\/+$/, '') || '/')
  const entrySearch = useRef(initialRoute.search)
  const navigateTopLevel = useCallback(
    (targetUrl: string) => {
      if (switchRunner) switchRunner(targetUrl)
      else window.location.replace(targetUrl)
    },
    [switchRunner],
  )
  const logout = useCallback(() => {
    setWorkbenchNamespace('')
    setWorkbenchRunners(undefined)
    clearSessionLists()
    clearFileSnapshots()
    clearFileUploads()
    clearRunnerSnapshot()
    clearProviderSnapshots()
    clearApprovalStores()
    clearSessionStatuses()
    clearChatDrafts()
    clearSessionFavorites()
    clearSessionUnreadStores()
    clearPendingInserts()
    clearCommitRequests()
    clearPreviewHistory()
    gitDrafts.clear()
    gitScroll.clear()
    gitSelected.clear()
    setAuth('anonymous')
  }, [])
  const [bootError, setBootError] = useState<string | null>(null)
  /** Bumped by the retry button; the effect below re-runs on it. */
  const [bootAttempt, setBootAttempt] = useState(0)
  const location = useLocation()
  const navigate = useNavigate()
  const isDesktop = useIsDesktop()
  // A runner prefix is part of every path under /r/<id>; the title is the same
  // page either way. Pages with real content override this below.
  const routePath = pathAfterScope(location.pathname).replace(/\/+$/, '').toLowerCase() || '/'
  useDocumentTitle(
    auth === 'authed' && (isDesktop || routePath.startsWith('/chat/') || routePath === '/files')
      ? null
      : routeTitle(routePath),
  )
  const loadWorkspace = useWorkspaceStore((state) => state.load)
  const fallbackRunner = runnerSnapshot && preferredRunner(runnerSnapshot)
  const scopeEnabled =
    !runnerSnapshot || runnerSnapshot.data.some((runner) => runner.id === runnerId && runner.workbenchEnabled !== false)
  const usesScopedWorkbench = scopeEnabled && (!workbenchRunners || !isDesktop)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        // Hub discovery is public, and can run while authentication is checked.
        const hubProbe = api.hubMode().then(
          () => ({ available: true as const }),
          (error: unknown) => ({ available: false as const, error }),
        )
        // The deployment's own flag first, because it is authoritative about
        // whether a PIN exists at all: with `authDisabled`, `requireAuth` lets
        // every request through, so a PIN form can only ever be a dead end —
        // and anything that answers 401 for `/api/auth/me` on such a server is
        // a proxy or a stale cookie talking, not this server's policy. Asking
        // is one cheap unauthenticated GET.
        const { authDisabled } = await api.authMode()
        if (cancelled) return
        if (!authDisabled) {
          const namespace = verifySession ? await verifySession() : (await api.me(), '')
          if (cancelled) return
          setWorkbenchNamespace(namespace)
        }
        // The old standalone server has no Hub endpoint; preserve that mode.
        const hub = await hubProbe
        if (cancelled) return
        if (!hub.available && !(hub.error instanceof ApiError && hub.error.status === 404)) {
          throw hub.error
        }
        if (hub.available) {
          const runners = await readRunnerSnapshot()
          if (cancelled) return
          const validScope = !runnerId || runners.data.some((runner) => runner.id === runnerId)
          if (preferUnifiedWorkbench && !validScope) {
            navigateTopLevel('/workbench')
            return
          }
          if (
            preferUnifiedWorkbench ||
            (validScope && (runners.data.length > 1 || (!runnerId && entryPath.current === '/workbench')))
          ) {
            setWorkbenchRunners(runners)
          } else if (!runners.data.some((runner) => runner.id === runnerId)) {
            const fallback = preferredRunner(runners)
            if (fallback) {
              navigateTopLevel(
                runnerId || currentRouteLocation().pathname.replace(/\/+$/, '').toLowerCase() === '/settings'
                  ? runnerSwitchUrl(fallback.id)
                  : `/r/${encodeURIComponent(fallback.id)}/`,
              )
              return
            }
          }
        }
        if (!cancelled) setAuth('authed')
      } catch (err) {
        if (cancelled) return
        // Three outcomes, and they used to be one: a 401 is the only one that
        // means "type your PIN". A server that is down, unreachable, or
        // broken is not a login problem, and dropping the user on the PIN page
        // for it is what made "the app is asking for my PIN again" the
        // reported symptom of a server that was merely restarting.
        if (err instanceof ApiError && err.status === 401) {
          logout()
          return
        }
        setBootError(err instanceof Error ? err.message : String(err))
        setAuth('offline')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [bootAttempt, logout, preferUnifiedWorkbench, verifySession])

  useEffect(() => {
    if (auth !== 'authed' || !usesScopedWorkbench) return
    const unsubscribe = socket.onEvent((event) => {
      if (event.kind === 'session.status') updateSessionListsStatus(event.threadId, event.status, runnerId)
    })
    const release = acquireRunnerSocket(runnerId)
    return () => {
      unsubscribe()
      release()
    }
  }, [auth, usesScopedWorkbench, runnerId, socket])

  useEffect(() => {
    if (auth !== 'authed' || !usesScopedWorkbench) return
    void loadWorkspace()
    return socket.onState((state) => {
      if (state === 'open') void loadWorkspace()
    })
  }, [auth, loadWorkspace, usesScopedWorkbench, socket])

  useEffect(() => {
    if (auth !== 'authed' || !hasRunnerSnapshot) return
    let active = true
    const refresh = () => {
      if (document.visibilityState === 'hidden') return
      void readRunnerSnapshot().catch((error: unknown) => {
        if (active && error instanceof ApiError && error.status === 401) logout()
      })
    }
    const timer = window.setInterval(refresh, 5000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      active = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [auth, hasRunnerSnapshot, logout])

  useEffect(() => {
    if (auth !== 'authed' || !fallbackRunner || scopeEnabled || (isDesktop && workbenchRunners)) return
    if ((runnerId && routePath === '/settings') || (Setup && routePath === '/setup')) return
    const params = new URLSearchParams(location.search || entrySearch.current)
    const requestedScope = params.get('runner') || runnerSnapshot?.default
    const requestedRunner =
      !runnerId &&
      runnerSnapshot?.data.find((runner) => runner.id === requestedScope && runner.workbenchEnabled !== false)
    const scope = (requestedRunner || fallbackRunner).id
    const thread = requestedRunner && params.get('thread')
    const followsRunner =
      ['/bots', '/files', '/terminal', '/settings'].includes(routePath) ||
      (requestedRunner && routePath.startsWith('/chat/'))
    const settingsSection = routePath === '/settings' && params.get('section')
    const settingsSearch = settingsSection ? `?${new URLSearchParams({ section: settingsSection })}` : ''
    const page = !runnerId && followsRunner ? pathAfterScope(location.pathname, settingsSearch) : '/'
    navigateTopLevel(`/r/${encodeURIComponent(scope)}${thread ? `/chat/${encodeURIComponent(thread)}` : page}`)
  }, [
    auth,
    fallbackRunner,
    isDesktop,
    workbenchRunners,
    location.pathname,
    location.search,
    navigateTopLevel,
    routePath,
    runnerSnapshot,
    scopeEnabled,
    Setup,
  ])

  if (auth === 'checking') {
    return <AppBootSplash full label="正在连接执行机…" delayMs={0} />
  }

  if (auth === 'offline') {
    // Deliberately not the PIN page and deliberately not a spinner: a phone
    // that was asleep when the server restarted lands here, and the only thing
    // it can be told is the truth plus a way to try again.
    return (
      <main className="app-height safe-top safe-bottom flex flex-col items-center justify-center gap-5 px-6 text-center">
        <div className="max-w-sm">
          <span className="mx-auto mb-5 grid size-14 place-items-center rounded-2xl bg-secondary text-muted-foreground">
            <WifiOff aria-hidden="true" className="size-7" strokeWidth={1.6} />
          </span>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">连不上服务器</h1>
          <p className="mt-3 text-sm leading-6 text-muted-foreground">
            {offlineMessage ?? '检查网络连接，确认开发机上的服务已启动，然后重试。'}
          </p>
          <p className="mt-3 break-all font-mono text-xs text-muted-foreground">{window.location.host}</p>
          {bootError && !offlineMessage && (
            <p role="status" className="mt-1 wrap-break-word text-xs text-muted-foreground">
              {bootError}
            </p>
          )}
        </div>
        <Button
          type="button"
          size="lg"
          onClick={() => {
            setBootError(null)
            setAuth('checking')
            setBootAttempt((attempt) => attempt + 1)
          }}
          className="h-12 w-full max-w-xs rounded-xl text-sm"
        >
          <RotateCcw aria-hidden="true" className="size-4" /> 重试
        </Button>
        {/* The escape hatch for the one case the flag cannot cover: a server
            that reports a PIN but will not accept the session it is holding. */}
        <div className="flex items-center gap-4">
          {onSwitchServer && (
            <button
              type="button"
              onClick={onSwitchServer}
              className="tap rounded-lg px-4 text-sm text-primary hover:opacity-85 focus-visible:outline-2 focus-visible:outline-ring"
            >
              切换服务器
            </button>
          )}
          <button
            type="button"
            onClick={logout}
            className="tap rounded-lg px-4 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            去登录页
          </button>
        </div>
      </main>
    )
  }

  if (auth === 'anonymous') {
    return (
      <Suspense fallback={<PageFallback full />}>
        <Routes>
          <Route
            path="/login"
            element={
              <Login
                onSuccess={() => {
                  setAuth('checking')
                  setBootAttempt((attempt) => attempt + 1)
                }}
              />
            }
          />
          <Route path="*" element={<Navigate to="/login" replace />} />
        </Routes>
      </Suspense>
    )
  }

  if (Setup && runnerSnapshot && (routePath === '/setup' || runnerSnapshot.data.length === 0)) {
    if (routePath !== '/setup') return <Navigate to="/setup" replace />
    return (
      <Suspense fallback={<PageFallback full />}>
        <Setup
          initialRunners={runnerSnapshot}
          onContinue={(runners) => {
            publishRunnerSnapshot(runners)
            setWorkbenchRunners(runners)
            navigate('/workbench', { replace: true })
          }}
          onLogout={logout}
        />
      </Suspense>
    )
  }

  if (runnerSnapshot && (!fallbackRunner || (!scopeEnabled && (!isDesktop || !workbenchRunners)))) {
    if (routePath === '/settings') {
      return (
        <div className="app-height overflow-hidden">
          <Suspense fallback={<PageFallback full />}>
            <Settings onLogout={logout} runnersOnly onBack={() => navigate('/', { replace: true })} />
          </Suspense>
        </div>
      )
    }
    if (fallbackRunner) return <AppBootSplash full label="正在切换执行机…" delayMs={0} />
    return (
      <main className="app-height flex flex-col items-center justify-center gap-4 px-6 text-center">
        <h1 className="text-lg font-semibold">工作台没有已启用的执行机</h1>
        <Button onClick={() => navigate('/settings?section=runners')}>管理执行机</Button>
      </main>
    )
  }

  if (isDesktop) {
    if (workbenchRunners && !runnerId && (routePath === '/' || routePath === '/login')) {
      return <Navigate to={`/workbench${entrySearch.current}`} replace />
    }
    return (
      <Suspense fallback={<PageFallback full />}>
        <DesktopWorkbenchShell onLogout={logout} initialRunners={workbenchRunners} />
      </Suspense>
    )
  }

  if (workbenchRunners && !runnerId) return <AppBootSplash full label="正在恢复工作区…" delayMs={0} />
  return <MobilePages key={runnerId} onLogout={logout} />
}
