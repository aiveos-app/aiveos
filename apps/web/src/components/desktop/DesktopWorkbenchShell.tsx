import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react'
import { ContextMenu } from 'radix-ui'
import { useLocation, useNavigate } from 'react-router-dom'
import { useStore } from 'zustand'
import {
  ArrowRight,
  BrainCircuit,
  Files as FilesIcon,
  FolderOpen,
  Focus,
  GitBranch,
  Globe,
  Link2,
  MessagesSquare,
  Unlink2,
  PanelLeft,
  PanelRight,
  Plus,
  Search,
  Settings as SettingsIcon,
  Star,
  Terminal as TerminalIcon,
} from 'lucide-react'
import type { SessionStatus, SessionSummary } from '@aiveos/protocol'
import { useUpdateBadge } from '../UpdateBadge'
import { RunnerConnectionDetails } from '../RunnerConnectionStatus'
import {
  getUnifiedWorkbenchStore,
  MAX_PANES,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  useWorkbenchStore,
  useWorkbenchStoreApi,
  WorkbenchStoreContext,
  type WorkbenchTab,
} from '../../lib/workbench'
import { pathAfterScope, scopeFromPath } from '../../lib/runner'
import { RunnerScopeContext } from '../../lib/runnerScope'
import { getRunnerSnapshot, preferredRunner, publishRunnerSnapshot, useRunnerSnapshot } from '../../lib/runnerSnapshot'
import { getRunnerSocket } from '../../lib/ws'
import { useHasAnyUnread } from '../../lib/sessionUnread'
import {
  useRunnerConnectionRevision,
  workbenchNamespace,
  workbenchRuntime,
  type WorkbenchRunnerSnapshot,
} from '../../lib/runtime'
import { useDocumentTitle } from '../../lib/title'
import { shortPath } from '../../lib/format'
import { getRunnerWorkspaceStore, parentPath, useWorkspaceStore } from '../../lib/workspace'
import { paneWorkingDirectory, paneEngine, PANE_STATUS_LABEL } from '../../lib/workbenchContext'
import {
  useWorkbenchApprovals,
  useWorkbenchRunnerConnections,
  useWorkbenchSessions,
  type WorkbenchSession,
} from '../../lib/workbenchRunners'
import { matchesFilePath, type FileRef } from '../../lib/fileLink'
import type { SettingsRunnerTarget } from '../../pages/Settings'
import WorkbenchTabs from './WorkbenchTabs'
import WorkbenchContextMenu, { MENU_ITEM } from './WorkbenchContextMenu'
import { PaneLoadingBar } from '../LoadingStates'
import WorkbenchSplitDivider, { columnTracks } from './WorkbenchSplitDivider'
import { PaneContentMenu, WorkbenchLayoutMenu } from './WorkbenchLayoutMenu'
import TerminalDrawer from './TerminalDrawer'
import { BotIcon, isBotChatTab } from '../BotIcon'
import ProviderIcon from '../ProviderIcon'
import CommandPalette from './CommandPalette'
import DesktopAgentSidebar from './DesktopAgentSidebar'
import { DesktopSessionActionsProvider, useDesktopSessionActions } from './DesktopSessionActions'
import CompactSessionRow from './CompactSessionRow'
import FileUploadQueue from '../FileUploadQueue'
import { WorkbenchRecordingProvider } from '../WorkbenchRecording'
import './workbench.css'

const Chat = lazy(() => import('../../pages/Chat'))
const Files = lazy(() => import('../../pages/Files'))
const Settings = lazy(() => import('../../pages/Settings'))
const GitPanel = lazy(() => import('../GitPanel'))
const PreviewPane = lazy(() => import('../PortPreviewSheet').then((mod) => ({ default: mod.PreviewPane })))
const DesktopFileSidebar = lazy(() => import('./DesktopFileSidebar'))
const InspectorPane = lazy(() => import('./InspectorPane'))
const DesktopBotsSidebar = lazy(() => import('./DesktopBotsSidebar'))
const SIDEBAR_LABELS = {
  agents: '会话',
  files: '资源管理器',
  favorites: '收藏',
  git: '源代码管理',
  bots: 'Bots',
}
// Keep recently visited panes warm without retaining every transcript and file DOM.
const MAX_MOUNTED_CHATS = 5
const MAX_MOUNTED_FILES = 3
const EMPTY_PANE_TABS: WorkbenchTab[] = []

function PaneFallback() {
  return <PaneLoadingBar label="正在加载面板…" />
}

function WorkbenchBrand({ unified, runnerOnline }: { unified: boolean; runnerOnline: boolean }) {
  const badge = useUpdateBadge({ unified, runnerOnline })
  return (
    <div className="flex shrink-0 items-center gap-2 px-1">
      <img src="/icon-192.png" alt="" className="size-[19px] rounded-[5px]" />
      <span className="text-[13px] leading-4 font-semibold tracking-tight">AiveOS</span>
      {badge}
    </div>
  )
}

function EmptyWorkbench({
  workspace,
  actions,
}: {
  workspace: string
  actions: { label: string; icon: ReactNode; run: () => void; key?: string; disabled?: boolean }[]
}) {
  return (
    <div className="workbench-empty grid h-full min-w-0 place-items-center overflow-y-auto px-7 py-10">
      <div className="w-full min-w-0 max-w-[380px]">
        <div className="mb-6 flex items-center gap-3.5">
          <div className="grid size-11 shrink-0 place-items-center rounded-[12px] border border-primary/20 bg-primary/8 text-primary">
            <FolderOpen className="size-5" strokeWidth={1.6} />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-[22px] leading-tight font-semibold tracking-tight">
              {workspace.split(/[\\/]/).filter(Boolean).at(-1) || 'AiveOS'}
            </h1>
            {workspace && (
              <p title={workspace} className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
                {shortPath(workspace, 3)}
              </p>
            )}
          </div>
        </div>
        <div className="divide-y divide-border rounded-xl border border-border bg-card/55">
          {actions.map(({ label, icon, run, key, disabled }) => (
            <button
              type="button"
              onClick={run}
              disabled={disabled}
              key={label}
              className="flex min-h-11 w-full items-center gap-3 px-3.5 text-left text-[13px] first:rounded-t-xl last:rounded-b-xl hover:bg-secondary focus-visible:bg-secondary disabled:opacity-45"
            >
              <span className="text-primary">{icon}</span>
              <span className="flex-1">{label}</span>
              {key ? (
                <kbd className="workbench-key">{key}</kbd>
              ) : (
                <ArrowRight className="size-3.5 text-muted-foreground" />
              )}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

function ChromeButton({
  label,
  shortcut,
  active,
  onClick,
  disabled,
  children,
}: {
  label: string
  shortcut?: string
  active?: boolean
  onClick: () => void
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      title={shortcut ? `${label} (${shortcut})` : label}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      disabled={disabled}
      className="workbench-icon"
    >
      {children}
    </button>
  )
}

const WorkbenchPane = memo(function WorkbenchPane({
  tab,
  visible,
  showHeader,
  paneIndex,
  paneCount,
  tabs,
  paneTabs,
  scrollOffsets,
  contextPath,
  contextRunner,
  defaultScope,
  runnerName,
  canAddPane,
  menuContainer,
  focused,
  onSelectTab,
  onShowTabInPane,
  onCloseTab,
  onCloseTabs,
  onRevealSession,
  onRevealFile,
  onCloseAllTabs,
  onClosePane,
  onSplitTab,
  onBrowseForPane,
  onLogout,
  onSelectSession,
  settingsTarget,
}: {
  tab: WorkbenchTab
  visible: boolean
  showHeader: boolean
  paneIndex: number
  paneCount: number
  tabs: WorkbenchTab[]
  paneTabs: WorkbenchTab[]
  scrollOffsets: RefObject<number[]>
  contextPath?: string
  contextRunner?: string
  defaultScope: string
  runnerName: (id?: string) => string | undefined
  canAddPane: boolean
  menuContainer: HTMLElement | null
  focused: boolean
  onSelectTab: (id: string) => void
  onShowTabInPane: (index: number, id: string) => void
  onCloseTab: (id: string) => void
  onCloseTabs: (ids: string[]) => void
  onRevealSession: (threadId: string, runnerId?: string) => void
  onRevealFile: (path: string, runnerId?: string) => void
  onCloseAllTabs: (id: string) => void
  onClosePane: (index: number) => void
  onSplitTab: (id: string) => void
  onBrowseForPane: (kind: 'agents' | 'files', index: number) => void
  onLogout: () => void
  onSelectSession: (session: SessionSummary, runnerId?: string) => void
  settingsTarget?: SettingsRunnerTarget
}) {
  const openFileTab = useWorkbenchStore((s) => s.openFileTab)
  const openDiffTab = useWorkbenchStore((s) => s.openDiffTab)
  const updatePreview = useWorkbenchStore((s) => s.updatePreview)
  const onPreviewAddress = useCallback((address: string) => updatePreview(tab.id, address), [updatePreview, tab.id])
  const updateChatTabMeta = useWorkbenchStore((s) => s.updateChatTabMeta)
  const closeTab = useWorkbenchStore((s) => s.closeTab)
  const setSidebarTab = useWorkbenchStore((s) => s.setSidebarTab)
  const [toolbarHost, setToolbarHost] = useState<HTMLDivElement | null>(null)
  const runnerId = tab.runnerId
  const loadWorkspace = useWorkspaceStore((state) => state.load)
  useEffect(() => {
    if (tab.kind !== 'chat') void loadWorkspace()
  }, [loadWorkspace, tab.kind])
  const threadId = tab.kind === 'chat' ? tab.threadId : undefined
  const path = tab.kind === 'file' || tab.kind === 'diff' ? tab.path : undefined
  const fileName = tab.kind === 'file' ? tab.title : undefined
  const git = tab.kind === 'diff' ? tab.git : undefined
  const directory = tab.kind === 'diff' ? tab.directory : undefined
  const fixedView = useMemo(() => {
    if (path !== undefined && fileName !== undefined) return { kind: 'file' as const, path, name: fileName }
    if (tab.kind === 'diff') return { kind: 'diff' as const, path, directory, git }
    return undefined
  }, [path, fileName, tab.kind, directory, git])
  const handleViewState = useCallback(
    (viewState: 'loading' | 'ready' | 'readOnly' | 'error') => {
      if (threadId) updateChatTabMeta(threadId, { viewState }, runnerId)
    },
    [threadId, runnerId, updateChatTabMeta],
  )
  const handleSessionMeta = useCallback(
    (session: SessionSummary, status: SessionStatus) => {
      updateChatTabMeta(
        session.id,
        {
          title: session.title || '对话',
          provider: session.provider,
          status,
          cwd: session.cwd,
        },
        runnerId,
      )
    },
    [runnerId, updateChatTabMeta],
  )
  const openChatFile = useCallback(
    (ref: FileRef) => openFileTab({ path: ref.path, line: ref.line ?? undefined, runnerId }, { inSecondary: true }),
    [openFileTab, runnerId],
  )
  const handleSelectChatSession = useCallback(
    (session: SessionSummary) => onSelectSession(session, runnerId),
    [onSelectSession, runnerId],
  )
  const handleOpenFileTab = useCallback(
    (filePath: string, title: string, line?: number) => openFileTab({ path: filePath, title, line, runnerId }),
    [openFileTab, runnerId],
  )
  const handleOpenDiffTab = useCallback(
    (filePath?: string, isDirectory?: boolean) => openDiffTab({ path: filePath, directory: isDirectory, runnerId }),
    [openDiffTab, runnerId],
  )
  const exitChat = useCallback(() => {
    closeTab(tab.id)
    setSidebarTab('agents')
  }, [closeTab, setSidebarTab, tab.id])
  const handleSelectPaneTab = useCallback(
    (id: string) => (paneCount === 1 ? onSelectTab(id) : onShowTabInPane(paneIndex, id)),
    [paneCount, paneIndex, onSelectTab, onShowTabInPane],
  )
  const handleCloseThisPane = useCallback(() => onClosePane(paneIndex), [onClosePane, paneIndex])

  return (
    <>
      {showHeader && (
        <div
          data-focused={focused}
          className="workbench-pane-header flex min-h-10 shrink-0 flex-wrap items-center gap-x-1 border-b border-border bg-[var(--workbench-toolbar)] pr-1"
        >
          <WorkbenchTabs
            tabs={paneCount === 1 ? tabs : paneTabs}
            paneIndex={paneIndex}
            scrollOffsets={scrollOffsets}
            compact={paneCount > 1 && paneTabs.length === 1}
            contextPath={contextPath}
            contextRunner={tab.kind === 'chat' ? contextRunner : undefined}
            defaultScope={defaultScope}
            runnerName={runnerName}
            label={
              paneTabs.some((item) => (item.kind === 'chat') !== (tab.kind === 'chat'))
                ? '分屏标签'
                : tab.kind === 'chat'
                  ? 'Agent 会话标签'
                  : '文件标签'
            }
            activeTabId={tab.id}
            secondaryTabId={null}
            onSelect={handleSelectPaneTab}
            onClose={onCloseTab}
            onCloseTabs={onCloseTabs}
            onRevealSession={onRevealSession}
            onRevealFile={onRevealFile}
            onCloseAll={onCloseAllTabs}
            onClosePane={paneCount > 1 ? handleCloseThisPane : undefined}
            onSplit={canAddPane ? onSplitTab : undefined}
            menuContainer={menuContainer}
          />
          {paneCount > 1 && (
            <PaneContentMenu
              index={paneIndex}
              tabs={tabs}
              current={tab.id}
              container={menuContainer}
              onBrowse={onBrowseForPane}
            />
          )}
          {tab.kind !== 'settings' && (
            <div
              ref={setToolbarHost}
              className="workbench-pane-tools flex min-w-0 shrink-0 items-center justify-end gap-1"
            />
          )}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-hidden">
        <Suspense fallback={<PaneFallback />}>
          {threadId ? (
            <Chat
              threadId={threadId}
              embedded
              visible={visible}
              toolbarHost={toolbarHost}
              onViewState={handleViewState}
              onSessionMeta={handleSessionMeta}
              onOpenFileTab={openChatFile}
              onSelectSession={handleSelectChatSession}
              onExit={exitChat}
            />
          ) : tab.kind === 'preview' ? (
            <PreviewPane
              key={tab.revision}
              onAddress={onPreviewAddress}
              target={tab.target}
              cwd={tab.cwd}
              threadId={tab.threadId}
            />
          ) : fixedView ? (
            <Files
              embedded
              visible={visible}
              toolbarHost={toolbarHost}
              fixedView={fixedView}
              line={tab.kind === 'file' ? tab.line : undefined}
              onOpenFileTab={handleOpenFileTab}
              onOpenDiffTab={handleOpenDiffTab}
            />
          ) : (
            <Settings onLogout={onLogout} embedded target={settingsTarget} />
          )}
        </Suspense>
      </div>
    </>
  )
})

export default function DesktopWorkbenchShell({
  onLogout,
  initialRunners,
}: {
  onLogout: () => void
  initialRunners?: WorkbenchRunnerSnapshot
}) {
  const shell = (
    <WorkbenchRecordingProvider key={workbenchNamespace()}>
      <WorkbenchShell onLogout={onLogout} initialRunners={initialRunners} />
    </WorkbenchRecordingProvider>
  )
  if (!initialRunners) return shell
  return (
    <WorkbenchStoreContext.Provider value={getUnifiedWorkbenchStore(initialRunners.default)}>
      <RunnerScopeContext.Provider value={initialRunners.default}>{shell}</RunnerScopeContext.Provider>
    </WorkbenchStoreContext.Provider>
  )
}

function WorkbenchShell({
  onLogout,
  initialRunners,
}: {
  onLogout: () => void
  initialRunners?: WorkbenchRunnerSnapshot
}) {
  const location = useLocation()
  const urlRunnerId = scopeFromPath(window.location.pathname)
  const navigate = useNavigate()
  const workbenchStore = useWorkbenchStoreApi()
  const snapshot = useRunnerSnapshot()
  const runnerSnapshot = initialRunners && (snapshot ?? initialRunners)
  const scopedRunnerName = snapshot?.data.find((runner) => runner.id === urlRunnerId)?.name ?? (urlRunnerId || '本机')
  const connectionRevision = useRunnerConnectionRevision()
  // biome-ignore lint/correctness/useExhaustiveDependencies: peer changes affect availability even when the Hub snapshot is unchanged.
  const enabledRunners = useMemo(
    () =>
      runnerSnapshot?.data
        .filter((runner) => runner.workbenchEnabled !== false)
        .map((runner) =>
          !runner.online && workbenchRuntime().transport?.hasLeasedPeer?.(runner.id)
            ? { ...runner, online: true }
            : runner,
        ),
    [runnerSnapshot, connectionRevision],
  )
  const knownRunnerIds = useMemo(
    () => enabledRunners && new Set(enabledRunners.map((runner) => runner.id)),
    [enabledRunners],
  )
  const primaryRunner = (runnerSnapshot && preferredRunner(runnerSnapshot)?.id) || urlRunnerId
  const isRunnerOnline = useCallback(
    (id: string) =>
      enabledRunners ? enabledRunners.some((runner) => runner.id === id && runner.online) : id === primaryRunner,
    [enabledRunners, primaryRunner],
  )
  const onlineScopes = enabledRunners
    ? enabledRunners.filter((runner) => runner.online).map((runner) => runner.id)
    : [primaryRunner]
  useWorkbenchRunnerConnections(runnerSnapshot ? onlineScopes : [])
  const approvals = useWorkbenchApprovals(enabledRunners ? enabledRunners.map((runner) => runner.id) : [primaryRunner])
  const pendingApprovals = approvals.length
  const unreadScopes = useMemo(
    () => (enabledRunners ? enabledRunners.map((runner) => runner.id) : [primaryRunner]),
    [enabledRunners, primaryRunner],
  )
  const hasUnreadSessions = useHasAnyUnread(unreadScopes)

  const savedTabs = useWorkbenchStore((s) => s.tabs)
  const tabs = useMemo(
    () =>
      knownRunnerIds
        ? savedTabs.filter((tab) => tab.kind === 'settings' || knownRunnerIds.has(tab.runnerId ?? primaryRunner))
        : savedTabs,
    [knownRunnerIds, primaryRunner, savedTabs],
  )
  const settingsReturn = useWorkbenchStore((s) => s.settingsReturn)
  const savedActiveTabId = useWorkbenchStore((s) => s.activeTabId)
  const paneHistory = useWorkbenchStore((s) => s.paneHistory)
  const savedPaneIds = useWorkbenchStore((s) => s.paneIds)
  const paneIds = useMemo(
    () => savedPaneIds.map((id) => (tabs.some((tab) => tab.id === id) ? id : null)),
    [savedPaneIds, tabs],
  )
  const activeTabId = savedActiveTabId && tabs.some((tab) => tab.id === savedActiveTabId) ? savedActiveTabId : null
  const focusedPane = useWorkbenchStore((s) => s.focusedPane)
  const focusPane = useWorkbenchStore((s) => s.focusPane)
  const showTabInPane = useWorkbenchStore((s) => s.showTabInPane)
  const splitTab = useWorkbenchStore((s) => s.splitTab)
  const sidebarOpen = useWorkbenchStore((s) => s.sidebarOpen)
  const sidebarTab = useWorkbenchStore((s) => s.sidebarTab)
  const sidebarWidth = useWorkbenchStore((s) => s.sidebarWidth)
  const explorerFollowSession = useWorkbenchStore((s) => s.explorerFollowSession)
  const explorerLocation = useWorkbenchStore((s) => s.explorerLocation)
  const setExplorerLocation = useWorkbenchStore((s) => s.setExplorerLocation)
  const terminalOpen = useWorkbenchStore((s) => s.terminalOpen)
  const inspectorOpen = useWorkbenchStore((s) => s.inspectorOpen)
  const commandPaletteOpen = useWorkbenchStore((s) => s.commandPaletteOpen)

  const openChatTab = useWorkbenchStore((s) => s.openChatTab)
  const openFileTab = useWorkbenchStore((s) => s.openFileTab)
  const openDiffTab = useWorkbenchStore((s) => s.openDiffTab)
  const openSettingsTab = useWorkbenchStore((s) => s.openSettingsTab)
  const switchSettingsRunner = useWorkbenchStore((s) => s.switchSettingsRunner)
  const removeRunnerSettings = useWorkbenchStore((s) => s.removeRunnerSettings)
  const closeTab = useWorkbenchStore((s) => s.closeTab)
  const closeTabs = useWorkbenchStore((s) => s.closeTabs)
  const closeChatTab = useWorkbenchStore((s) => s.closeChatTab)
  const closePane = useWorkbenchStore((s) => s.closePane)
  const setActiveTab = useWorkbenchStore((s) => s.setActiveTab)
  const toggleSplit = useWorkbenchStore((s) => s.toggleSplit)
  const toggleSidebar = useWorkbenchStore((s) => s.toggleSidebar)
  const setSidebarTab = useWorkbenchStore((s) => s.setSidebarTab)
  const setSidebarWidth = useWorkbenchStore((s) => s.setSidebarWidth)
  const toggleTerminal = useWorkbenchStore((s) => s.toggleTerminal)
  const setTerminalOpen = useWorkbenchStore((s) => s.setTerminalOpen)
  const toggleInspector = useWorkbenchStore((s) => s.toggleInspector)
  const setCommandPaletteOpen = useWorkbenchStore((s) => s.setCommandPaletteOpen)
  const splitRatio = useWorkbenchStore((s) => s.splitRatio)
  const agentSplitRatio = useWorkbenchStore((s) => s.agentSplitRatio)
  const setSplitRatio = useWorkbenchStore((s) => s.setSplitRatio)
  const gridColumnRatio = useWorkbenchStore((s) => s.gridColumnRatio)
  const gridRowRatio = useWorkbenchStore((s) => s.gridRowRatio)
  const splitDirection = useWorkbenchStore((s) => s.splitDirection)
  const setGridRatio = useWorkbenchStore((s) => s.setGridRatio)
  const columnWidths = useWorkbenchStore((s) => s.columnWidths)
  const setColumnRatio = useWorkbenchStore((s) => s.setColumnRatio)

  const [gitCount, setGitCount] = useState(0)
  const [requestedTarget, setRequestedTarget] = useState<{ scope: string; cwd: string }>()
  const openPreviewTab = useWorkbenchStore((s) => s.openPreviewTab)
  const [creatingSession, setCreatingSession] = useState(false)
  const [portalContainer, setPortalContainer] = useState<HTMLDivElement | null>(null)
  const [filesVisited, setFilesVisited] = useState(sidebarTab === 'files')
  const [botsVisited, setBotsVisited] = useState(sidebarTab === 'bots')
  const [revealTarget, setRevealTarget] = useState<{ runnerId: string; threadId: string }>()
  const [botRevealTarget, setBotRevealTarget] = useState<{ threadId: string; seq: number }>()
  const [fileRevealTarget, setFileRevealTarget] = useState<{ runnerId: string; path: string; seq: number }>()
  const updateChatTabMeta = useWorkbenchStore((s) => s.updateChatTabMeta)
  const revealSession = useCallback(
    (threadId: string, runnerId = primaryRunner) => {
      const matchedTab = tabs.find(
        (tab) => tab.kind === 'chat' && tab.threadId === threadId && (tab.runnerId ?? primaryRunner) === runnerId,
      )
      if (isBotChatTab(matchedTab)) {
        setBotsVisited(true)
        setSidebarTab('bots')
        setBotRevealTarget({ threadId, seq: Date.now() })
        return
      }
      setSidebarTab('agents')
      setRevealTarget({ runnerId, threadId })
    },
    [primaryRunner, setSidebarTab, tabs],
  )
  const [recentPaneIds, setRecentPaneIds] = useState<string[]>([])
  const sidebarRef = useRef<HTMLElement>(null)
  const sidebarDrag = useRef<{ x: number; width: number; next: number } | null>(null)
  const sidebarDragFrame = useRef<number | null>(null)
  const editorRef = useRef<HTMLElement>(null)
  const tabScrollOffsets = useRef<number[]>([])
  const handledLocation = useRef<string | null>(null)
  const pendingPath = useRef<string | null>(null)
  const browsePane = useRef<{ index: number; kind: 'agents' | 'files'; panes: (string | null)[] } | undefined>(
    undefined,
  )
  const previousTabId = useRef(activeTabId)
  const lastExplorerAgentId = useRef<string | null>(null)
  const activeTab = tabs.find((tab) => tab.id === activeTabId)
  const onRunnerRenamed = useCallback((id: string, name: string) => {
    const current = getRunnerSnapshot()
    if (current) {
      publishRunnerSnapshot({
        ...current,
        data: current.data.map((runner) => (runner.id === id ? { ...runner, name } : runner)),
      })
    }
  }, [])
  const onRunnerRemoved = useCallback(
    (id: string) => {
      removeRunnerSettings(id, primaryRunner)
      const current = getRunnerSnapshot()
      if (current) publishRunnerSnapshot({ ...current, data: current.data.filter((runner) => runner.id !== id) })
    },
    [primaryRunner, removeRunnerSettings],
  )
  const settingsTarget = useMemo(
    () =>
      runnerSnapshot && {
        runners: runnerSnapshot.data,
        onSelectRunner: switchSettingsRunner,
        onRunnerRemoved,
      },
    [runnerSnapshot, switchSettingsRunner, onRunnerRemoved],
  )
  const activeRunnerId =
    activeTab?.runnerId ?? (explorerFollowSession ? explorerLocation?.runnerId : undefined) ?? primaryRunner
  const focusRunnerId = !knownRunnerIds || knownRunnerIds.has(activeRunnerId) ? activeRunnerId : primaryRunner
  const focusWorkspace = getRunnerWorkspaceStore(focusRunnerId)
  const workspace = useStore(focusWorkspace, (state) => state.defaultCwd)
  const projects = useStore(focusWorkspace, (state) => state.projects)
  const focusSocket = getRunnerSocket(focusRunnerId)
  const [connection, setConnection] = useState(focusSocket.state)
  const runnerName = useCallback(
    (id?: string) => runnerSnapshot?.data.find((runner) => runner.id === (id ?? primaryRunner))?.name ?? id,
    [runnerSnapshot, primaryRunner],
  )
  const focusRunnerName = (runnerSnapshot ? runnerName(focusRunnerId) : scopedRunnerName) || 'Runner'
  const focusConnectionText = `${focusRunnerName} ${connection === 'open' ? '已连接' : connection === 'connecting' ? '连接中' : '连接中断'}`
  const focusCwd = paneWorkingDirectory(activeTab, workspace, projects)
  // Runner selection within Settings is an administrative action, independent of the workbench's terminal target.
  const terminalContextTab =
    activeTab?.kind === 'settings' ? tabs.find((tab) => tab.id === settingsReturn?.activeTabId) : activeTab
  const terminalRunnerId = terminalContextTab?.runnerId ?? primaryRunner
  const terminalWorkspace = getRunnerWorkspaceStore(terminalRunnerId).getState()
  const terminalCwd = paneWorkingDirectory(terminalContextTab, terminalWorkspace.defaultCwd, terminalWorkspace.projects)
  const focusEngine = paneEngine(activeTab)
  const focusSessionStatus =
    activeTab?.kind === 'chat'
      ? activeTab.viewState === 'loading'
        ? '加载中'
        : activeTab.viewState === 'error'
          ? '会话加载失败'
          : activeTab.viewState === 'readOnly'
            ? '只读'
            : activeTab.status
              ? PANE_STATUS_LABEL[activeTab.status]
              : undefined
      : undefined
  const visibleTabs = paneIds.map((id) => tabs.find((tab) => tab.id === id))
  const visibleSessions = visibleTabs.flatMap((tab) =>
    tab?.kind === 'chat' ? [{ threadId: tab.threadId, runnerId: tab.runnerId ?? primaryRunner }] : [],
  )
  const visibleThreadIds = visibleSessions.map((item) => item.threadId)
  const canAddPane = paneIds.length < MAX_PANES || paneIds.includes(null)
  const columnCount =
    splitDirection === 'horizontal' && (paneIds.length === 3 || paneIds.length === 4) ? paneIds.length : null
  const widths = columnCount ? columnWidths[columnCount] : null
  const visibleAgent = activeTab?.kind === 'chat' ? activeTab : visibleTabs.find((tab) => tab?.kind === 'chat')
  const sameRunnerAgent = visibleTabs.find(
    (tab) =>
      tab?.kind === 'chat' &&
      tab.id === lastExplorerAgentId.current &&
      (tab.runnerId ?? primaryRunner) === focusRunnerId,
  )
  const explorerAgent =
    activeTab?.kind === 'chat'
      ? activeTab
      : sameRunnerAgent?.kind === 'chat'
        ? sameRunnerAgent
        : visibleTabs.find((tab) => tab?.kind === 'chat' && (tab.runnerId ?? primaryRunner) === focusRunnerId)
  const explorerUnavailable = explorerLocation && knownRunnerIds && !knownRunnerIds.has(explorerLocation.runnerId)
  const lockedExplorer = !explorerFollowSession && explorerLocation && !explorerUnavailable
  const explorerRunnerId = lockedExplorer ? explorerLocation.runnerId : (explorerAgent?.runnerId ?? focusRunnerId)
  const explorerWorkspace = getRunnerWorkspaceStore(explorerRunnerId)
  const explorerDefaultCwd = useStore(explorerWorkspace, (state) => state.defaultCwd)
  const lastExplorerPath = explorerLocation?.runnerId === explorerRunnerId ? explorerLocation.path : ''
  const explorerRoot =
    explorerFollowSession && explorerAgent?.kind === 'chat'
      ? explorerAgent.cwd || ''
      : lastExplorerPath || explorerDefaultCwd
  const explorerTabRunner = runnerSnapshot ? explorerRunnerId : undefined
  const revealFile = useCallback(
    (filePath: string, runnerId = primaryRunner) => {
      const insideCurrentRoot =
        explorerRunnerId === runnerId &&
        Boolean(explorerRoot) &&
        !matchesFilePath(filePath, explorerRoot, false) &&
        matchesFilePath(filePath, explorerRoot, true)
      if (!insideCurrentRoot) {
        setExplorerLocation(false, runnerId, parentPath(filePath))
      }
      setFilesVisited(true)
      setSidebarTab('files')
      setFileRevealTarget({ runnerId, path: filePath, seq: Date.now() })
    },
    [explorerRoot, explorerRunnerId, primaryRunner, setExplorerLocation, setSidebarTab],
  )
  const paneTabsByIndex = useMemo(
    () => visibleTabs.map((_, idx) => tabs.filter((item) => paneHistory[idx]?.includes(item.id))),
    [paneHistory, tabs, visibleTabs],
  )
  useEffect(() => {
    setGitCount(0)
  }, [explorerRunnerId, explorerRoot])

  useEffect(() => {
    void explorerWorkspace.getState().load()
  }, [explorerWorkspace, connection])

  useEffect(() => {
    lastExplorerAgentId.current = explorerAgent?.id ?? null
    if (
      !explorerUnavailable &&
      explorerRoot &&
      (explorerLocation?.runnerId !== explorerRunnerId || explorerLocation.path !== explorerRoot)
    ) {
      setExplorerLocation(explorerFollowSession, explorerRunnerId, explorerRoot)
    }
  }, [
    explorerAgent?.id,
    explorerRoot,
    explorerLocation,
    explorerRunnerId,
    explorerFollowSession,
    explorerUnavailable,
    setExplorerLocation,
  ])
  const mixedSplit =
    paneIds.length === 2 &&
    visibleTabs.every(Boolean) &&
    (visibleTabs[0]?.kind === 'chat') !== (visibleTabs[1]?.kind === 'chat')
  const agentFirst = visibleTabs[0]?.kind === 'chat'
  const savedRatio = mixedSplit
    ? agentSplitRatio === null
      ? null
      : agentFirst
        ? agentSplitRatio
        : 1 - agentSplitRatio
    : splitRatio === null
      ? null
      : 1 - splitRatio
  const collapsedPanes = paneIds.map((_, index) =>
    paneIds.length === 2
      ? savedRatio === (index === 0 ? 0 : 1)
      : widths
        ? widths[index] === 0
        : paneIds.length >= 3 &&
          (gridColumnRatio === (index === 0 || (paneIds.length === 4 && index === 2) ? 0 : 1) ||
            ((paneIds.length === 4 || index !== 0) && gridRowRatio === (index < 2 ? 0 : 1))),
  )
  const nextVisibleFocus = collapsedPanes[focusedPane] ? collapsedPanes.indexOf(false) : focusedPane
  const retainedPaneIds = useMemo(() => {
    const open = new Map(tabs.map((tab) => [tab.id, tab.kind]))
    const retained = paneIds.filter((id): id is string => id !== null)
    let chats = 0
    let files = 0
    for (const id of retained) {
      if (open.get(id) === 'chat') chats += 1
      if (open.get(id) === 'file') files += 1
    }
    for (const id of recentPaneIds) {
      if (retained.includes(id)) continue
      const kind = open.get(id)
      if (kind === 'chat' && chats < MAX_MOUNTED_CHATS) {
        retained.push(id)
        chats += 1
      } else if ((kind === 'file' || kind === 'preview' || kind === 'diff') && files < MAX_MOUNTED_FILES) {
        retained.push(id)
        files += 1
      }
    }
    return retained
  }, [paneIds, recentPaneIds, tabs])
  const cachedTabs = tabs.filter((tab) => retainedPaneIds.includes(tab.id) && !paneIds.includes(tab.id))
  const activeFile = activeTab?.kind === 'file' ? activeTab : visibleTabs.find((tab) => tab?.kind === 'file')
  const needsSessions = commandPaletteOpen || inspectorOpen || (sidebarOpen && sidebarTab === 'bots')
  const {
    sessions: runnerSessions,
    setSessions,
    loading: sessionsLoading,
    error: sessionsError,
  } = useWorkbenchSessions(onlineScopes, needsSessions, Boolean(runnerSnapshot))
  const sessions = knownRunnerIds
    ? runnerSessions.filter((session) => knownRunnerIds.has(session.runnerId ?? primaryRunner))
    : runnerSessions
  const mod = /Mac|iPhone|iPad/i.test(navigator.platform) ? '⌘' : 'Ctrl+'
  useDocumentTitle(activeTab?.title || '工作台')

  useEffect(() => {
    if (!runnerSnapshot) return
    for (const tab of tabs) {
      if (
        tab.kind === 'settings' &&
        tab.runnerId &&
        !runnerSnapshot.data.some((runner) => runner.id === tab.runnerId)
      ) {
        removeRunnerSettings(tab.runnerId, runnerSnapshot.default)
      }
    }
  }, [removeRunnerSettings, runnerSnapshot, tabs])

  useEffect(() => focusSocket.onState(setConnection), [focusSocket])
  useEffect(() => {
    void focusWorkspace.getState().load()
  }, [focusWorkspace, connection])
  useEffect(() => {
    if (nextVisibleFocus >= 0 && nextVisibleFocus !== focusedPane) focusPane(nextVisibleFocus)
  }, [nextVisibleFocus, focusedPane, focusPane])

  useEffect(() => {
    if (
      retainedPaneIds.length !== recentPaneIds.length ||
      retainedPaneIds.some((id, index) => id !== recentPaneIds[index])
    ) {
      setRecentPaneIds(retainedPaneIds)
    }
  }, [recentPaneIds, retainedPaneIds])

  useEffect(() => {
    const target = browsePane.current
    if (
      target &&
      (target.index !== focusedPane || target.kind !== sidebarTab || target.panes !== savedPaneIds || !sidebarOpen)
    ) {
      browsePane.current = undefined
    }
  }, [focusedPane, sidebarTab, savedPaneIds, sidebarOpen])

  const openPalette = useCallback(() => setCommandPaletteOpen(true), [setCommandPaletteOpen])
  const browseForPane = useCallback(
    (kind: 'agents' | 'files', index: number) => {
      browsePane.current = { index, kind, panes: savedPaneIds }
      setSidebarTab(kind)
    },
    [savedPaneIds, setSidebarTab],
  )
  const showFiles = useCallback(() => setSidebarTab('files'), [setSidebarTab])
  const createSession = useCallback(() => {
    if (!projects.length) return
    setSidebarTab('agents')
    setCreatingSession(true)
  }, [projects.length, setSidebarTab])
  const focusComposer = useCallback(() => {
    const editor = editorRef.current
    const focused = editor?.querySelector<HTMLTextAreaElement>(
      'section[data-focused="true"][data-pane="agent"] [data-workbench-composer]',
    )
    const first = editor?.querySelector<HTMLTextAreaElement>(
      'section[data-pane="agent"]:not([hidden]):not([inert]) [data-workbench-composer]',
    )
    ;(focused ?? first)?.focus()
  }, [])

  const finishSidebarDrag = useCallback(
    (save: boolean) => {
      const drag = sidebarDrag.current
      sidebarDrag.current = null
      if (sidebarDragFrame.current !== null) cancelAnimationFrame(sidebarDragFrame.current)
      sidebarDragFrame.current = null
      if (drag && save && drag.next !== sidebarWidth) setSidebarWidth(drag.next)
      sidebarRef.current?.style.removeProperty('--workbench-live-sidebar-width')
    },
    [setSidebarWidth, sidebarWidth],
  )

  useEffect(
    () => () => {
      if (sidebarDragFrame.current !== null) cancelAnimationFrame(sidebarDragFrame.current)
    },
    [],
  )
  const handleCloseTabs = useCallback(
    (ids: string[]) => {
      closeTabs(ids)
      requestAnimationFrame(() => editorRef.current?.focus({ preventScroll: true }))
    },
    [closeTabs],
  )
  const handleCloseAllTabs = useCallback(
    (id: string) => {
      const target = tabs.find((tab) => tab.id === id)
      if (!target || target.kind === 'settings') return
      const related = tabs.filter(
        (tab) => tab.kind !== 'settings' && (tab.kind === 'chat') === (target.kind === 'chat'),
      )
      handleCloseTabs(related.map((tab) => tab.id))
    },
    [handleCloseTabs, tabs],
  )

  useEffect(() => {
    const path = pathAfterScope(location.pathname)
    const route = `${path}${location.search}`
    const params = new URLSearchParams(location.search)
    const requestedRunner = params.get('runner')
    const targetRunner = runnerSnapshot
      ? runnerSnapshot.data.find((runner) => runner.id === requestedRunner)?.id || urlRunnerId || runnerSnapshot.default
      : undefined
    const tabChanged = previousTabId.current !== activeTabId
    previousTabId.current = activeTabId

    if (handledLocation.current !== location.key) {
      handledLocation.current = location.key
      const fromWorkbench = pendingPath.current === route
      pendingPath.current = null
      if (fromWorkbench) return

      const chatPath = /^\/chat\/([^/]+)\/?$/.exec(path)
      const workbenchThread = path === '/workbench' ? params.get('thread') : null
      if (targetRunner && knownRunnerIds && !knownRunnerIds.has(targetRunner) && (workbenchThread || chatPath)) {
        pendingPath.current = '/workbench'
        navigate('/workbench', { replace: true })
        return
      }
      if (workbenchThread) {
        openChatTab({ threadId: workbenchThread, runnerId: targetRunner })
      } else if (chatPath) {
        try {
          openChatTab({ threadId: decodeURIComponent(chatPath[1]), runnerId: targetRunner })
        } catch {
          openChatTab({ threadId: chatPath[1], runnerId: targetRunner })
        }
      } else if (path === '/files') {
        setSidebarTab('files')
      } else if (path === '/terminal') {
        setTerminalOpen(true)
      } else if (path === '/settings') {
        openSettingsTab(targetRunner)
      }
      return
    }

    if (!tabChanged) return
    let nextPath = initialRunners && !urlRunnerId ? '/workbench' : '/'
    if (activeTab?.kind === 'chat') nextPath = `/chat/${encodeURIComponent(activeTab.threadId)}`
    else if (activeTab?.kind === 'settings') nextPath = '/settings'
    else if (activeTab) nextPath = '/files'
    const nextParams = new URLSearchParams(
      nextPath === '/settings' && path === '/settings' && targetRunner === activeTab?.runnerId ? params : undefined,
    )
    if (initialRunners && activeTab?.runnerId) {
      nextParams.set('runner', activeTab.runnerId)
      if (!urlRunnerId && activeTab.kind === 'chat') {
        nextPath = '/workbench'
        nextParams.set('thread', activeTab.threadId)
      }
    }
    const nextSearch = nextParams.toString()
    if (nextSearch) nextPath += `?${nextSearch}`
    if (nextPath === route) return
    pendingPath.current = nextPath
    navigate(nextPath, { replace: true })
  }, [
    activeTab,
    activeTabId,
    location.key,
    location.pathname,
    location.search,
    initialRunners,
    runnerSnapshot,
    knownRunnerIds,
    navigate,
    openChatTab,
    openSettingsTab,
    setSidebarTab,
    setTerminalOpen,
  ])

  useEffect(() => {
    if (sidebarTab === 'files') setFilesVisited(true)
    if (sidebarTab === 'bots') setBotsVisited(true)
  }, [sidebarTab])

  // Global macOS / IDE keyboard shortcuts.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey
      if (!mod || event.defaultPrevented || event.isComposing || event.altKey) return
      // The terminal needs native Ctrl+B, Ctrl+K and other shell editing keys.
      if (event.ctrlKey && event.target instanceof Element && event.target.closest('.xterm')) return

      const key = event.key.toLowerCase()
      if (key === 'k') {
        event.preventDefault()
        setCommandPaletteOpen(!workbenchStore.getState().commandPaletteOpen)
      } else if (key === 'l' && event.shiftKey) {
        event.preventDefault()
        focusComposer()
      } else if (key === 'b') {
        event.preventDefault()
        toggleSidebar()
      } else if (key === 'j') {
        event.preventDefault()
        toggleTerminal()
      } else if (key === '\\') {
        event.preventDefault()
        toggleSplit()
      } else if (key === 'i' && !event.shiftKey && !event.altKey) {
        event.preventDefault()
        toggleInspector()
      } else if (key === 'w' && !event.shiftKey) {
        const current = activeTabId
        if (current) {
          event.preventDefault()
          closeTab(current)
        }
      } else if (key >= '1' && key <= '9') {
        const idx = Number(key) - 1
        const target = tabs[idx]
        if (target) {
          event.preventDefault()
          setActiveTab(target.id)
        }
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    activeTabId,
    tabs,
    setCommandPaletteOpen,
    toggleSidebar,
    toggleTerminal,
    toggleSplit,
    toggleInspector,
    closeTab,
    setActiveTab,
    focusComposer,
    workbenchStore,
  ])

  const handleSelectSession = useCallback(
    (session: WorkbenchSession, sourceRunner?: string) => {
      const runnerId = initialRunners ? (sourceRunner ?? session.runnerId ?? focusRunnerId) : undefined
      setSessions((current) =>
        current.some((item) => item.id === session.id && item.runnerId === runnerId)
          ? current
          : [...current, { ...session, runnerId }],
      )
      const targetPane = browsePane.current?.index
      browsePane.current = undefined
      openChatTab(
        {
          threadId: session.id,
          title: session.title || '对话',
          provider: session.provider,
          status: session.status,
          cwd: session.cwd,
          runnerId,
        },
        { targetPane },
      )
    },
    [focusRunnerId, initialRunners, openChatTab, setSessions],
  )

  const handleSelectSessionId = useCallback(
    (id: string, runnerId?: string) =>
      openChatTab({ threadId: id, runnerId: initialRunners ? (runnerId ?? focusRunnerId) : undefined }),
    [focusRunnerId, initialRunners, openChatTab],
  )

  const handleSplitSession = useCallback(
    (session: WorkbenchSession, sourceRunner?: string) => {
      openChatTab(
        {
          threadId: session.id,
          title: session.title,
          provider: session.provider,
          status: session.status,
          cwd: session.cwd,
          runnerId: initialRunners ? (sourceRunner ?? session.runnerId ?? focusRunnerId) : undefined,
        },
        {
          split: true,
        },
      )
    },
    [focusRunnerId, initialRunners, openChatTab],
  )

  const handleSessionDeleted = useCallback(
    (session: SessionSummary, scope: string) => closeChatTab(session.id, initialRunners ? scope : undefined),
    [closeChatTab, initialRunners],
  )

  return (
    <div
      ref={setPortalContainer}
      className="desktop-workbench app-height flex flex-col overflow-hidden bg-background text-foreground"
    >
      <DesktopSessionActionsProvider
        key={workbenchNamespace()}
        canSplit={canAddPane}
        container={portalContainer}
        isOnline={isRunnerOnline}
        split={handleSplitSession}
        reveal={(session, scope) => {
          handleSelectSession(session, scope)
          revealSession(session.id, scope)
        }}
        onDeleted={handleSessionDeleted}
      >
        <header className="grid h-[47px] shrink-0 grid-cols-[minmax(0,1fr)_minmax(230px,410px)_minmax(0,1fr)] items-center gap-3 border-b border-border bg-[var(--workbench-toolbar)] px-3">
          <div className="flex min-w-0 items-center gap-2">
            <ChromeButton label="切换侧边栏" active={sidebarOpen} shortcut={mod + 'B'} onClick={toggleSidebar}>
              <PanelLeft className="size-4" strokeWidth={1.7} />
            </ChromeButton>
            <RunnerScopeContext.Provider value={focusRunnerId}>
              <WorkbenchBrand unified={Boolean(runnerSnapshot)} runnerOnline={isRunnerOnline(focusRunnerId)} />
            </RunnerScopeContext.Provider>
          </div>
          <button
            type="button"
            onClick={openPalette}
            aria-label="命令面板"
            className="flex h-[30px] min-w-0 items-center gap-2 rounded-lg border border-border bg-background/70 px-2.5 text-left text-xs text-muted-foreground transition-colors hover:border-input hover:text-foreground"
          >
            <Search aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={1.7} />
            <span className="flex-1 truncate">搜索会话或输入命令</span>
            <kbd className="workbench-key">{mod}K</kbd>
          </button>
          <div className="flex items-center justify-end gap-1">
            <WorkbenchLayoutMenu container={portalContainer} />
            <ChromeButton label="终端抽屉" active={terminalOpen} shortcut={mod + 'J'} onClick={toggleTerminal}>
              <TerminalIcon className="size-4" strokeWidth={1.7} />
            </ChromeButton>
            <ChromeButton label="右侧检查器" active={inspectorOpen} shortcut={mod + 'I'} onClick={toggleInspector}>
              <PanelRight className="size-4" strokeWidth={1.7} />
            </ChromeButton>
          </div>
        </header>

        <div className="flex min-h-0 flex-1 overflow-hidden">
          <nav
            aria-label="工作区导航"
            className="flex w-[47px] shrink-0 flex-col items-center gap-2 border-r border-border bg-[var(--workbench-rail)] py-2"
          >
            <div className="relative">
              <ChromeButton
                label="Bots"
                active={sidebarOpen && sidebarTab === 'bots'}
                onClick={() => setSidebarTab('bots')}
              >
                <BrainCircuit className="size-[18px]" strokeWidth={1.65} />
              </ChromeButton>
              {pendingApprovals > 0 && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute top-0 right-0 size-1.5 rounded-full bg-warning"
                />
              )}
            </div>
            <div className="relative">
              <ChromeButton
                label="会话"
                active={sidebarOpen && sidebarTab === 'agents'}
                onClick={() => setSidebarTab('agents')}
              >
                <MessagesSquare className="size-[18px]" strokeWidth={1.65} />
              </ChromeButton>
              {pendingApprovals > 0 ? (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute top-0 right-0 size-1.5 rounded-full bg-warning"
                />
              ) : hasUnreadSessions ? (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute top-0 right-0 size-1.5 rounded-full bg-primary"
                />
              ) : null}
            </div>
            <ChromeButton label="文件" active={sidebarOpen && sidebarTab === 'files'} onClick={showFiles}>
              <FilesIcon className="size-[18px]" strokeWidth={1.65} />
            </ChromeButton>
            <ChromeButton
              label="源代码管理"
              active={sidebarOpen && sidebarTab === 'git'}
              disabled={!explorerRoot}
              onClick={() => {
                setSidebarTab('git')
                if (activeTab?.kind !== 'diff')
                  openDiffTab(
                    {
                      path: explorerRoot,
                      directory: true,
                      git: {
                        repo: explorerRoot,
                        cwd: explorerRoot,
                        threadId:
                          explorerAgent?.kind === 'chat' &&
                          explorerAgent.cwd === explorerRoot &&
                          (explorerAgent.runnerId ?? primaryRunner) === explorerRunnerId
                            ? explorerAgent.threadId
                            : undefined,
                      },
                      runnerId: explorerTabRunner,
                    },
                    { inSecondary: true },
                  )
              }}
            >
              <span className="relative">
                <GitBranch className="size-[17px]" strokeWidth={1.65} />
                {gitCount > 0 && (
                  <span className="absolute -right-2 -top-2 rounded-full bg-primary px-1 text-[10px] font-medium leading-4 text-primary-foreground">
                    {gitCount}
                  </span>
                )}
              </span>
            </ChromeButton>
            <ChromeButton
              label="应用预览"
              active={activeTab?.kind === 'preview'}
              onClick={() =>
                openPreviewTab(
                  {
                    runnerId:
                      explorerAgent?.kind === 'chat' ? (explorerAgent.runnerId ?? primaryRunner) : explorerRunnerId,
                    cwd: explorerAgent?.kind === 'chat' ? explorerAgent.cwd : explorerRoot,
                    threadId: explorerAgent?.kind === 'chat' ? explorerAgent.threadId : undefined,
                  },
                  { inSecondary: true },
                )
              }
            >
              <Globe className="size-[17px]" />
            </ChromeButton>
            <ChromeButton
              label="收藏"
              active={sidebarOpen && sidebarTab === 'favorites'}
              onClick={() => setSidebarTab('favorites')}
            >
              <Star className="size-[18px]" strokeWidth={1.65} />
            </ChromeButton>
            <div className="mt-auto">
              <ChromeButton
                label="设置"
                active={activeTab?.kind === 'settings'}
                onClick={() => openSettingsTab(runnerSnapshot ? focusRunnerId : undefined)}
              >
                <SettingsIcon className="size-[18px]" strokeWidth={1.65} />
              </ChromeButton>
            </div>
          </nav>

          <aside
            ref={sidebarRef}
            aria-label="工作区侧边栏"
            style={{ width: `var(--workbench-live-sidebar-width, ${sidebarWidth}px)` }}
            className={`${sidebarOpen ? 'flex' : 'hidden'} relative shrink-0 flex-col border-r border-border bg-[var(--workbench-sidebar)]`}
          >
            <div className="flex h-[38px] shrink-0 items-center justify-between gap-2 px-3">
              <h2 className="text-xs font-semibold">{SIDEBAR_LABELS[sidebarTab]}</h2>
              {sidebarTab === 'agents' && (
                <span title={workspace} className="truncate font-mono text-[10px] text-muted-foreground">
                  {workspace.split(/[\\/]/).filter(Boolean).at(-1)}
                </span>
              )}
              {sidebarTab === 'files' && (
                <div className="flex shrink-0 items-center">
                  <FileUploadQueue
                    onLocate={(job) => {
                      if (!job.entry) return
                      const directory = job.entry.type === 'directory' ? job.entry.path : parentPath(job.entry.path)
                      setExplorerLocation(false, job.runnerId, directory)
                      setSidebarTab('files')
                      if (job.entry.type === 'file') {
                        openFileTab({
                          path: job.entry.path,
                          title: job.entry.name,
                          runnerId: runnerSnapshot ? job.runnerId : undefined,
                        })
                      }
                    }}
                  />
                  <button
                    type="button"
                    aria-pressed={explorerFollowSession}
                    title={explorerFollowSession ? '取消跟随会话目录' : '跟随当前会话目录'}
                    onClick={() =>
                      setExplorerLocation(
                        !explorerFollowSession,
                        explorerRunnerId,
                        explorerRoot || lastExplorerPath || explorerDefaultCwd,
                      )
                    }
                    className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-primary/10 aria-pressed:text-primary"
                  >
                    {explorerFollowSession ? <Link2 className="size-3.5" /> : <Unlink2 className="size-3.5" />}
                    跟随会话
                  </button>
                </div>
              )}
            </div>
            <div hidden={sidebarTab !== 'agents'} className="min-h-0 flex-1 overflow-hidden">
              <DesktopAgentSidebar
                revealTarget={revealTarget}
                menuContainer={portalContainer}
                runners={enabledRunners}
                defaultRunnerId={primaryRunner}
                activeRunnerId={focusRunnerId}
                activeThreadId={activeTab?.kind === 'chat' ? activeTab.threadId : null}
                visibleThreadIds={visibleThreadIds}
                visibleSessions={visibleSessions}
                creating={creatingSession}
                requestedTarget={requestedTarget}
                setCreating={(value) => {
                  if (!value) setRequestedTarget(undefined)
                  setCreatingSession(value)
                }}
                onSelectSession={handleSelectSession}
                onRunnerRenamed={onRunnerRenamed}
              />
            </div>
            {sidebarTab === 'git' && (
              <div className="min-h-0 flex-1">
                <RunnerScopeContext.Provider value={explorerRunnerId}>
                  <Suspense fallback={<PaneFallback />}>
                    <GitPanel
                      key={JSON.stringify([explorerRunnerId, explorerRoot])}
                      root={explorerRoot}
                      runnerName={runnerName(explorerRunnerId) || scopedRunnerName}
                      onCount={setGitCount}
                      threadId={
                        explorerAgent?.kind === 'chat' &&
                        explorerAgent.cwd === explorerRoot &&
                        (explorerAgent.runnerId ?? primaryRunner) === explorerRunnerId
                          ? explorerAgent.threadId
                          : undefined
                      }
                      onOpenDiff={(path, directory, git) =>
                        openDiffTab({ path, directory, git, runnerId: explorerTabRunner }, { inSecondary: true })
                      }
                      onCreateSessionInDir={(cwd) => {
                        setRequestedTarget({ scope: explorerRunnerId, cwd })
                        setSidebarTab('agents')
                        setCreatingSession(true)
                      }}
                    />
                  </Suspense>
                </RunnerScopeContext.Provider>
              </div>
            )}
            <div hidden={sidebarTab !== 'bots'} className="min-h-0 flex-1 overflow-hidden">
              {(botsVisited || sidebarTab === 'bots') && (
                <Suspense fallback={<PaneFallback />}>
                  <DesktopBotsSidebar
                    visible={sidebarOpen && sidebarTab === 'bots'}
                    runners={
                      enabledRunners ?? snapshot?.data.filter((runner) => runner.workbenchEnabled !== false) ?? []
                    }
                    defaultRunnerId={primaryRunner}
                    activeThreadId={activeTab?.kind === 'chat' ? activeTab.threadId : null}
                    revealTarget={botRevealTarget}
                    sessions={sessions}
                    approvals={approvals}
                    runnerName={(id) =>
                      (runnerSnapshot ?? snapshot)?.data.find((runner) => runner.id === (id ?? primaryRunner))?.name ??
                      id
                    }
                    onSyncBotTab={(chat) =>
                      updateChatTabMeta(
                        chat.sessionId,
                        { title: chat.title, botIcon: chat.icon ?? '', isBot: true },
                        runnerSnapshot ? chat.runnerId : undefined,
                      )
                    }
                    onCloseBotTab={(chat) => closeChatTab(chat.sessionId, runnerSnapshot ? chat.runnerId : undefined)}
                    onSelectSessionId={(id, rId) => {
                      const matched = sessions.find(
                        (session) =>
                          session.id === id && (session.runnerId ?? primaryRunner) === (rId ?? primaryRunner),
                      )
                      if (matched) handleSelectSession(matched)
                      else
                        openChatTab({
                          threadId: id,
                          title: '会话',
                          runnerId: runnerSnapshot ? (rId ?? primaryRunner) : undefined,
                        })
                    }}
                    onOpenBotChat={(chat) =>
                      openChatTab({
                        threadId: chat.sessionId,
                        title: chat.title,
                        provider: chat.provider,
                        cwd: chat.cwd,
                        status: chat.status,
                        isBot: true,
                        botIcon: chat.icon,
                        runnerId: runnerSnapshot ? chat.runnerId : undefined,
                      })
                    }
                  />
                </Suspense>
              )}
            </div>
            {sidebarTab === 'favorites' && (
              <DesktopFavoritesSidebar
                activeTab={activeTab}
                primaryRunner={primaryRunner}
                runnerName={(scope) => runnerName(scope) || scopedRunnerName}
                onSelectSession={handleSelectSession}
              />
            )}
            <div hidden={sidebarTab !== 'files'} className="min-h-0 flex-1 overflow-hidden">
              {(filesVisited || sidebarTab === 'files') && (
                <RunnerScopeContext.Provider value={explorerRunnerId}>
                  <Suspense fallback={<PaneFallback />}>
                    <DesktopFileSidebar
                      rootPath={explorerRoot}
                      runnerName={runnerName(explorerRunnerId) || scopedRunnerName}
                      waitingForSession={explorerFollowSession && Boolean(explorerAgent) && !explorerRoot}
                      onChangeRoot={(path) => setExplorerLocation(false, explorerRunnerId, path)}
                      visible={sidebarOpen && sidebarTab === 'files'}
                      revealTarget={fileRevealTarget?.runnerId === explorerRunnerId ? fileRevealTarget : undefined}
                      canSplit={canAddPane}
                      activeFilePath={
                        activeFile && (activeFile.runnerId ?? primaryRunner) === explorerRunnerId
                          ? activeFile.path
                          : null
                      }
                      onOpenFile={(path, name, line) => {
                        const targetPane = browsePane.current?.index
                        browsePane.current = undefined
                        openFileTab({ path, title: name, line, runnerId: explorerTabRunner }, { targetPane })
                      }}
                      onSplitFile={(path, name) =>
                        openFileTab({ path, title: name, runnerId: explorerTabRunner }, { split: true })
                      }
                      onOpenDiff={(path, directory) => {
                        setSidebarTab('git')
                        openDiffTab(
                          { path, directory, runnerId: explorerTabRunner, git: { repo: explorerRoot } },
                          { inSecondary: true },
                        )
                      }}
                    />
                  </Suspense>
                </RunnerScopeContext.Provider>
              )}
            </div>
            <hr
              tabIndex={0}
              aria-orientation="vertical"
              aria-label="调整侧边栏宽度"
              aria-valuemin={SIDEBAR_MIN}
              aria-valuemax={SIDEBAR_MAX}
              aria-valuenow={sidebarWidth}
              onPointerDown={(event) => {
                if (event.button !== 0) return
                sidebarDrag.current = { x: event.clientX, width: sidebarWidth, next: sidebarWidth }
                event.currentTarget.setPointerCapture(event.pointerId)
              }}
              onPointerMove={(event) => {
                const drag = sidebarDrag.current
                if (!drag) return
                drag.next = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, drag.width + event.clientX - drag.x))
                if (sidebarDragFrame.current !== null) return
                sidebarDragFrame.current = requestAnimationFrame(() => {
                  sidebarDragFrame.current = null
                  sidebarRef.current?.style.setProperty('--workbench-live-sidebar-width', `${drag.next}px`)
                })
              }}
              onPointerUp={() => finishSidebarDrag(true)}
              onPointerCancel={() => finishSidebarDrag(false)}
              onLostPointerCapture={() => finishSidebarDrag(false)}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                event.preventDefault()
                setSidebarWidth(sidebarWidth + (event.key === 'ArrowRight' ? 16 : -16))
              }}
              className="absolute inset-y-0 -right-1 z-20 h-full w-2 touch-none cursor-col-resize border-0 hover:bg-primary/25 focus-visible:bg-primary/25"
            />
          </aside>

          <div className="workbench-editor flex min-w-0 flex-1 flex-col overflow-hidden">
            <main
              ref={editorRef}
              tabIndex={-1}
              className="workbench-panes min-h-0 flex-1 overflow-hidden"
              data-count={paneIds.length}
              data-direction={splitDirection}
              data-mixed={mixedSplit}
              data-agent-first={agentFirst}
              style={
                {
                  '--workbench-saved-ratio': savedRatio ?? undefined,
                  '--workbench-saved-column': gridColumnRatio ?? undefined,
                  '--workbench-saved-row': gridRowRatio ?? undefined,
                  '--workbench-saved-columns': widths ? columnTracks(widths) : undefined,
                } as CSSProperties
              }
            >
              {visibleTabs.map(
                (tab, index) =>
                  !tab && (
                    <section
                      key={'empty-' + index}
                      aria-label={'空白分屏 ' + (index + 1)}
                      data-slot={index}
                      data-focused={focusedPane === index}
                      inert={collapsedPanes[index]}
                      onPointerDownCapture={() => focusPane(index)}
                      onFocusCapture={() => focusPane(index)}
                      className="workbench-pane flex min-h-0 min-w-0 flex-col overflow-hidden"
                    >
                      {paneIds.length > 1 && (
                        <WorkbenchContextMenu
                          label="分屏操作"
                          container={portalContainer}
                          trigger={
                            <div
                              data-focused={focusedPane === index}
                              className="workbench-pane-header flex h-[38px] shrink-0 items-center justify-end gap-1 border-b border-border bg-[var(--workbench-toolbar)] px-1.5"
                            >
                              <span className="mr-auto pl-2 text-xs text-muted-foreground">空白分屏</span>
                              <PaneContentMenu
                                index={index}
                                tabs={tabs}
                                current={null}
                                container={portalContainer}
                                onBrowse={browseForPane}
                              />
                            </div>
                          }
                        >
                          <ContextMenu.Item className={MENU_ITEM} onSelect={() => closePane(index)}>
                            收起此分屏
                          </ContextMenu.Item>
                        </WorkbenchContextMenu>
                      )}
                      {paneIds.length === 1 && tabs.length > 0 && (
                        <div className="workbench-pane-header flex min-h-10 shrink-0 items-center border-b border-border bg-[var(--workbench-toolbar)]">
                          <WorkbenchTabs
                            tabs={tabs}
                            paneIndex={index}
                            scrollOffsets={tabScrollOffsets}
                            activeTabId={null}
                            secondaryTabId={null}
                            onSelect={setActiveTab}
                            onClose={closeTab}
                            onCloseTabs={handleCloseTabs}
                            onRevealSession={revealSession}
                            onRevealFile={revealFile}
                            onCloseAll={handleCloseAllTabs}
                            onSplit={canAddPane ? splitTab : undefined}
                            menuContainer={portalContainer}
                          />
                        </div>
                      )}
                      <div className="min-h-0 flex-1 overflow-hidden">
                        <EmptyWorkbench
                          workspace={workspace}
                          actions={[
                            {
                              label: '新建会话',
                              icon: <Plus className="size-4" />,
                              run: createSession,
                              disabled: !projects.length,
                            },
                            { label: '浏览工作区文件', icon: <FolderOpen className="size-4" />, run: showFiles },
                            {
                              label: terminalOpen ? '收起终端' : '打开终端',
                              icon: <TerminalIcon className="size-4" />,
                              run: toggleTerminal,
                              key: mod + 'J',
                            },
                          ]}
                        />
                      </div>
                    </section>
                  ),
              )}
              {[...visibleTabs, ...cachedTabs].map((tab, index) => {
                if (!tab) return null
                if (tab.kind === 'settings' && tab.runnerId && knownRunnerIds && !knownRunnerIds.has(tab.runnerId)) {
                  return null
                }
                const visible = index < visibleTabs.length
                const collapsed = visible && collapsedPanes[index]
                const paneTabs = visible ? (paneTabsByIndex[index] ?? EMPTY_PANE_TABS) : EMPTY_PANE_TABS
                const paneRunnerName = runnerSnapshot ? runnerName(tab.runnerId ?? primaryRunner) : scopedRunnerName
                return (
                  <section
                    key={tab.id}
                    aria-label={[tab.title, tab.runnerId && runnerName(tab.runnerId)].filter(Boolean).join(' · ')}
                    data-slot={visible ? index : undefined}
                    data-focused={visible && focusedPane === index}
                    data-pane={tab.kind === 'chat' ? 'agent' : 'editor'}
                    hidden={!visible}
                    inert={!visible || collapsed}
                    className="workbench-pane flex min-h-0 min-w-0 flex-col overflow-hidden"
                    onFocusCapture={() => {
                      if (visible) focusPane(index)
                    }}
                    onPointerDownCapture={() => {
                      if (visible) focusPane(index)
                    }}
                  >
                    <RunnerScopeContext.Provider value={tab.runnerId ?? primaryRunner}>
                      <WorkbenchPane
                        tab={tab}
                        visible={visible && !collapsed}
                        showHeader={visible}
                        paneIndex={index}
                        paneCount={paneIds.length}
                        tabs={tabs}
                        paneTabs={paneTabs}
                        scrollOffsets={tabScrollOffsets}
                        contextPath={paneWorkingDirectory(tab, workspace, projects)}
                        contextRunner={paneRunnerName}
                        defaultScope={primaryRunner}
                        runnerName={runnerName}
                        canAddPane={canAddPane}
                        menuContainer={portalContainer}
                        focused={visible && focusedPane === index}
                        onSelectTab={setActiveTab}
                        onShowTabInPane={showTabInPane}
                        onCloseTab={closeTab}
                        onCloseTabs={handleCloseTabs}
                        onRevealSession={revealSession}
                        onRevealFile={revealFile}
                        onCloseAllTabs={handleCloseAllTabs}
                        onClosePane={closePane}
                        onSplitTab={splitTab}
                        onBrowseForPane={browseForPane}
                        onLogout={onLogout}
                        onSelectSession={handleSelectSession}
                        settingsTarget={tab.kind === 'settings' ? settingsTarget : undefined}
                      />
                    </RunnerScopeContext.Provider>
                  </section>
                )
              })}
              {paneIds.length === 2 && (
                <WorkbenchSplitDivider
                  key="two-pane-divider"
                  axis="auto"
                  onSave={(ratio) =>
                    setSplitRatio(ratio === null ? null : mixedSplit && agentFirst ? ratio : 1 - ratio, mixedSplit)
                  }
                />
              )}
              {columnCount &&
                widths &&
                widths
                  .slice(0, -1)
                  .map((_, index) => (
                    <WorkbenchSplitDivider
                      key={`columns-${columnCount}-${index}`}
                      axis="column"
                      column={{ index, widths }}
                      onSave={(ratio) => setColumnRatio(columnCount, index, ratio)}
                    />
                  ))}
              {paneIds.length >= 3 && !columnCount && (
                <>
                  <WorkbenchSplitDivider axis="column" onSave={(ratio) => setGridRatio('column', ratio)} />
                  <WorkbenchSplitDivider axis="row" onSave={(ratio) => setGridRatio('row', ratio)} />
                </>
              )}
            </main>
            <TerminalDrawer
              contextCwd={terminalCwd}
              contextRunnerId={terminalRunnerId}
              contextPending={Boolean(runnerSnapshot) && terminalContextTab?.kind === 'chat' && !terminalCwd}
              runners={enabledRunners}
            />
          </div>

          {inspectorOpen && (
            <RunnerScopeContext.Provider value={visibleAgent?.runnerId ?? focusRunnerId}>
              <Suspense fallback={null}>
                <InspectorPane
                  sessions={sessions}
                  approvals={approvals}
                  runnerName={runnerName}
                  diffRunnerId={explorerTabRunner}
                  diffRoot={explorerRoot}
                  loading={sessionsLoading}
                  error={sessionsError}
                  threadId={visibleAgent?.threadId}
                  onSelectSession={handleSelectSession}
                  onSelectSessionId={handleSelectSessionId}
                />
              </Suspense>
            </RunnerScopeContext.Provider>
          )}
        </div>

        <footer
          role="contentinfo"
          aria-label="焦点分屏状态栏"
          className="flex h-7 shrink-0 items-center gap-3 border-t border-border bg-[var(--workbench-rail)] px-3 text-[11px] text-muted-foreground"
        >
          <span
            className="flex shrink-0 items-center gap-1.5 text-[var(--workbench-focus)]"
            title={activeTab?.title || '空白分屏'}
          >
            <Focus className="size-3.5" strokeWidth={1.6} />
            {paneIds.length > 1 ? `分屏 ${focusedPane + 1}` : '焦点'}
          </span>
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              aria-hidden="true"
              className={`size-1.5 shrink-0 rounded-full ${connection === 'open' ? 'bg-success' : connection === 'connecting' ? 'bg-warning' : 'bg-destructive'}`}
            />
            <span className="truncate" title={focusConnectionText}>
              {focusConnectionText}
            </span>
            {connection === 'open' && <RunnerConnectionDetails key={focusRunnerId} scope={focusRunnerId} />}
          </span>
          <span className="flex shrink-0 items-center gap-1.5 font-medium text-foreground/90" title="焦点分屏引擎">
            {activeTab?.kind === 'chat' &&
              (isBotChatTab(activeTab) ? (
                <BotIcon icon={activeTab.botIcon} className="size-3.5" />
              ) : (
                <ProviderIcon provider={activeTab.provider} className="size-3.5" />
              ))}
            {focusEngine}
          </span>
          {focusSessionStatus && (
            <span className="shrink-0" title="焦点会话状态">
              {focusSessionStatus}
            </span>
          )}
          {focusCwd && (
            <span title={focusCwd} className="min-w-0 flex-1 truncate font-mono">
              {focusCwd}
            </span>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-3">
            {pendingApprovals > 0 && (
              <button
                type="button"
                onClick={() => workbenchStore.getState().setInspectorOpen(true)}
                className="rounded px-1 text-warning hover:bg-secondary"
              >
                {pendingApprovals} 项待审批
              </button>
            )}
          </div>
        </footer>

        <CommandPalette
          sessions={sessions.filter((session) => !session.archived)}
          sessionsLoading={sessionsLoading}
          sessionsError={sessionsError}
          runners={enabledRunners}
          runnerId={runnerSnapshot ? focusRunnerId : undefined}
          terminalCwd={runnerSnapshot ? focusCwd : undefined}
          diffRunnerId={explorerTabRunner}
          diffRoot={explorerRoot}
          onSelectSession={handleSelectSession}
          onCreateSession={projects.length ? createSession : undefined}
          onFocusComposer={visibleAgent ? focusComposer : undefined}
          mod={mod}
          container={portalContainer}
        />
      </DesktopSessionActionsProvider>
    </div>
  )
}

function DesktopFavoritesSidebar({
  activeTab,
  primaryRunner,
  runnerName,
  onSelectSession,
}: {
  activeTab?: WorkbenchTab
  primaryRunner: string
  runnerName: (scope: string) => string | undefined
  onSelectSession: (session: SessionSummary, scope: string) => void
}) {
  const { favorites } = useDesktopSessionActions()
  return (
    <section aria-label="收藏会话" className="scroll-y min-h-0 flex-1 px-2 py-1">
      {favorites.length === 0 ? (
        <p className="px-2 py-8 text-center text-xs text-muted-foreground">在会话右键菜单中选择「收藏」</p>
      ) : (
        <ul className="space-y-0.5">
          {favorites.map(({ scope, session }) => (
            <CompactSessionRow
              key={JSON.stringify([scope, session.id])}
              scope={scope}
              session={session}
              selected={
                activeTab?.kind === 'chat' &&
                activeTab.threadId === session.id &&
                (activeTab.runnerId ?? primaryRunner) === scope
              }
              runnerName={runnerName(scope)}
              showDirectory
              onSelect={() => onSelectSession(session, scope)}
            />
          ))}
        </ul>
      )}
    </section>
  )
}
