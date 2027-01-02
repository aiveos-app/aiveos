import {
  type ComponentType,
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { Navigate, useLocation, useMatch, useNavigate } from 'react-router-dom'
import type { SessionSummary } from '@aiveos/protocol'
import BottomNav from '../components/BottomNav'
import { PaneLoadingBar, SessionListSkeleton } from '../components/LoadingStates'
import { useUpdateBadge } from '../components/UpdateBadge'
import { useMemoStore } from '../lib/memos'
import { workbenchRuntime } from '../lib/runtime'
import type { SessionsProps } from './Sessions'
import type { FilesNavigationTarget } from './files/viewState'

let loadedSessions: ComponentType<SessionsProps> | null = null
let sessionsLoadPromise: Promise<{ default: ComponentType<SessionsProps> }> | null = null

function loadSessionsModule() {
  sessionsLoadPromise ??= import('./Sessions').then((mod) => {
    loadedSessions = mod.default
    return mod
  })
  return sessionsLoadPromise
}

export function preloadMobileSessions(): Promise<void> {
  if (loadedSessions) return Promise.resolve()
  return loadSessionsModule().then(
    () => undefined,
    () => {
      sessionsLoadPromise = null
    },
  )
}

const LazySessions = lazy(loadSessionsModule)
const MobilePreviewHost = lazy(() => import('../components/PortPreviewSheet'))
const MemoSheetHost = lazy(() => import('../components/memos/MemoSheetHost'))
const Chat = lazy(() => import('./Chat'))
const Bots = memo(lazy(() => import('./Bots')))
const Files = memo(lazy(() => import('./Files')))
const Terminal = memo(lazy(() => import('./Terminal')))
const Settings = lazy(() => import('./Settings'))

const MAX_MOBILE_CHATS = 2

function MobileSessionsFallback() {
  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="safe-top shrink-0 border-b border-border/80 bg-background/92">
        <div className="flex min-h-13 items-center px-4 py-1">
          <span className="text-[22px] leading-7 font-semibold tracking-tight">会话</span>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        <SessionListSkeleton rows={6} delayMs={240} />
      </div>
    </div>
  )
}

function MobileSessions({ visible }: { visible: boolean }) {
  // Keep monitoring running updates without re-rendering open chats on every poll.
  const updateBadge = useUpdateBadge()
  if (!visible) return null
  if (loadedSessions) {
    const SessionsComponent = loadedSessions
    return <SessionsComponent updateBadge={updateBadge} />
  }
  return (
    <Suspense fallback={<MobileSessionsFallback />}>
      <LazySessions updateBadge={updateBadge} />
    </Suspense>
  )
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
  const [filesTarget, setFilesTarget] = useState<FilesNavigationTarget>()
  const filesTargetSeqRef = useRef(0)
  const [lastSettingsSection, setLastSettingsSection] = useState(settingsSection)
  const lastListPathRef = useRef<'/' | '/bots'>(pathname === '/bots' ? '/bots' : '/')
  const chatIds = [...new Set([...(threadId ? [threadId] : []), ...recentChats])].slice(0, MAX_MOBILE_CHATS)
  const exitChat = useCallback(() => navigateRef.current(lastListPathRef.current), [])
  const selectChat = useCallback(
    (session: SessionSummary) => navigateRef.current(`/chat/${encodeURIComponent(session.id)}`, { replace: true }),
    [],
  )
  const openProjectArea = useCallback((cwd: string, area: 'files' | 'git') => {
    filesTargetSeqRef.current += 1
    setFilesTarget({ seq: filesTargetSeqRef.current, path: cwd, tool: area === 'git' ? 'git' : 'none' })
    navigateRef.current('/files')
  }, [])

  useEffect(() => {
    if (threadId)
      setRecentChats((previous) =>
        previous[0] === threadId
          ? previous
          : [threadId, ...previous.filter((id) => id !== threadId)].slice(0, MAX_MOBILE_CHATS),
      )
  }, [threadId])
  useEffect(() => {
    void useMemoStore.getState().loadIndex()
  }, [])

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
              <Chat
                threadId={id}
                visible={threadId === id}
                onExit={exitChat}
                onSelectSession={selectChat}
                onOpenProjectArea={openProjectArea}
              />
            </Suspense>
          </div>
        ))}
        {(filesVisited || pathname === '/files') && (
          <div hidden={pathname !== '/files'} inert={pathname !== '/files'} className="h-full">
            <Suspense fallback={<PaneLoadingBar />}>
              <Files visible={pathname === '/files'} navigationTarget={filesTarget} />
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
      <Suspense fallback={null}>
        <MemoSheetHost
          onNavigateTarget={(item) => {
            if (item.target.type === 'session') {
              navigateRef.current(`/chat/${encodeURIComponent(item.target.sessionId)}`)
            }
          }}
        />
      </Suspense>
      {!threadId && <BottomNav settingsSection={pathname === '/settings' ? null : lastSettingsSection} />}
    </div>
  )
}
