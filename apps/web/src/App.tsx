import { lazy, memo, Suspense, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { RotateCcw, WifiOff } from 'lucide-react'
import { api, ApiError } from './lib/api'
import { runLogoutCleanups, setWorkbenchNamespace, workbenchRuntime } from './lib/runtime'
import { acquireRunnerSocket, useRunnerSocket } from './lib/ws'
import { AppBootSplash, PaneLoadingBar } from './components/LoadingStates'
import { Button } from './components/ui/button'
import { useWorkspaceStore } from './lib/workspace'
import { SwitchRunnerContext, useRunnerId } from './lib/runnerScope'
import { currentRouteLocation, pathAfterScope, runnerSwitchUrl } from './lib/runner'
import { routeTitle, useDocumentTitle } from './lib/title'
import { useIsDesktop } from './lib/viewport'
import { updateSessionListsStatus } from './lib/sessionLists'
import { preferredRunner, publishRunnerSnapshot, readRunnerSnapshot, useRunnerSnapshot } from './lib/runnerSnapshot'
import { setNotificationFocusResolver, subscribeNotificationNavigate } from './lib/notifications'
import MobilePages, { preloadMobileSessions } from './pages/MobilePages'

// Lazy-load pages so desktop never downloads mobile Sessions and neither
// pulls xterm (Terminal) or react-markdown (Chat / Files) into the initial chunk.
const PinLogin = lazy(() => import('./pages/Login'))
const Chat = lazy(() => import('./pages/Chat'))
const Files = memo(lazy(() => import('./pages/Files')))
const Terminal = memo(lazy(() => import('./pages/Terminal')))
const Settings = lazy(() => import('./pages/Settings'))
const DesktopWorkbenchShell = lazy(() => import('./components/desktop/DesktopWorkbenchShell'))
const DESKTOP_WORKBENCH_PAGES = { Chat, Files, Settings, Terminal }

function PageFallback({ full = false, label }: { full?: boolean; label?: string }) {
  return full ? <AppBootSplash full label={label} /> : <PaneLoadingBar label={label} />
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
    runLogoutCleanups()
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
  const initialMobileSessionsRef = useRef(!isDesktop && routePath === '/')

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        // Warm up the mobile Sessions chunk in parallel with auth/runner checks
        // so mobile refreshes mount Sessions synchronously with zero Suspense flash.
        const preloadSessions = initialMobileSessionsRef.current ? preloadMobileSessions() : undefined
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
            if (!switchRunner) return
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
              if (!switchRunner) return
            }
          }
        }
        if (preloadSessions) await preloadSessions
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
    if (auth !== 'authed' || isDesktop) return
    setNotificationFocusResolver(() => {
      const match = /^\/chat\/([^/]+)$/.exec(routePath)
      if (!match) return null
      return { runnerId: runnerId || undefined, threadId: decodeURIComponent(match[1]) }
    })
    return () => setNotificationFocusResolver(null)
  }, [auth, isDesktop, routePath, runnerId])

  useEffect(() => {
    if (auth !== 'authed' || isDesktop) return
    return subscribeNotificationNavigate((target) => {
      if (!target.threadId) return
      const targetRunner = target.runnerId
      if (targetRunner && runnerId && targetRunner !== runnerId) {
        navigateTopLevel(`/r/${encodeURIComponent(targetRunner)}/chat/${encodeURIComponent(target.threadId)}`)
        return
      }
      navigate(`/chat/${encodeURIComponent(target.threadId)}`)
    })
  }, [auth, isDesktop, navigate, navigateTopLevel, runnerId])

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
        <DesktopWorkbenchShell onLogout={logout} initialRunners={workbenchRunners} pages={DESKTOP_WORKBENCH_PAGES} />
      </Suspense>
    )
  }

  if (workbenchRunners && !runnerId) return <AppBootSplash full label="正在恢复工作区…" delayMs={0} />
  return <MobilePages key={runnerId} onLogout={logout} />
}
