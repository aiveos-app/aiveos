import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Navigate, useLocation, useMatch, useNavigate } from 'react-router-dom'
import type { SessionSummary } from '@aiveos/protocol'
import BottomNav from '../components/BottomNav'
import { PaneLoadingBar } from '../components/LoadingStates'
import { useUpdateBadge } from '../components/UpdateBadge'
import { workbenchRuntime } from '../lib/runtime'

const Sessions = lazy(() => import('./Sessions'))
const MobilePreviewHost = lazy(() => import('../components/PortPreviewSheet'))
const Chat = lazy(() => import('./Chat'))
const Bots = memo(lazy(() => import('./Bots')))
const Files = memo(lazy(() => import('./Files')))
const Terminal = memo(lazy(() => import('./Terminal')))
const Settings = lazy(() => import('./Settings'))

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
  return visible ? (
    <Suspense fallback={<PaneLoadingBar />}>
      <Sessions updateBadge={updateBadge} />
    </Suspense>
  ) : null
}

export default function MobilePages({ onLogout }: { onLogout: () => void }) {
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
            <Suspense fallback={<PaneLoadingBar />}>
              <Bots visible={pathname === '/bots'} />
            </Suspense>
          </div>
        )}
        {chatIds.map((id) => (
          <div key={id} hidden={id !== threadId} inert={id !== threadId} className="h-full">
            <Suspense fallback={<PaneLoadingBar />}>
              <Chat threadId={id} visible={threadId === id} onExit={exitChat} onSelectSession={selectChat} />
            </Suspense>
          </div>
        ))}
        {(filesVisited || pathname === '/files') && (
          <div hidden={pathname !== '/files'} inert={pathname !== '/files'} className="h-full">
            <Suspense fallback={<PaneLoadingBar />}>
              <Files visible={pathname === '/files'} />
            </Suspense>
          </div>
        )}
        {(terminalVisited || pathname === '/terminal') && (
          <div hidden={pathname !== '/terminal'} inert={pathname !== '/terminal'} className="h-full">
            <Suspense fallback={<PaneLoadingBar />}>
              <Terminal visible={pathname === '/terminal'} autoFocus={!workbenchRuntime().onSwitchServer} />
            </Suspense>
          </div>
        )}
        {pathname === '/settings' && (
          <Suspense fallback={<PaneLoadingBar />}>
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
