import { type ComponentType, lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { setNotificationFocusResolver, subscribeNotificationNavigate } from '../../lib/notifications'
import { useMemoStore } from '../../lib/memos'
import type { SettingsRunnerTarget, TerminalPageProps } from '../../lib/pageContracts'
import { RunnerScopeContext } from '../../lib/runnerScope'
import { workbenchNamespace, type WorkbenchRunnerSnapshot } from '../../lib/runtime'
import { useDocumentTitle } from '../../lib/title'
import {
  getUnifiedWorkbenchStore,
  useWorkbenchStore,
  useWorkbenchStoreApi,
  WorkbenchStoreContext,
} from '../../lib/workbench'
import { WorkbenchRecordingProvider } from '../WorkbenchRecording'
import CommandPalette from './CommandPalette'
import { DesktopSessionActionsProvider } from './DesktopSessionActions'
import TerminalDrawer from './TerminalDrawer'
import { WorkbenchHeader, WorkbenchStatusBar } from './shell/WorkbenchChrome'
import { WorkbenchNavRail } from './shell/WorkbenchNavRail'
import type { WorkbenchPanePages } from './shell/WorkbenchPane'
import { WorkbenchPaneGrid } from './shell/WorkbenchPaneGrid'
import { WorkbenchSidebarHost } from './shell/WorkbenchSidebarHost'
import { useWorkbenchLayoutState } from './shell/useWorkbenchLayoutState'
import { useWorkbenchRouteSync, useWorkbenchShortcuts } from './shell/useWorkbenchRouteSync'
import { useWorkbenchShellActions } from './shell/useWorkbenchShellActions'
import './workbench.css'

const InspectorPane = lazy(() => import('./InspectorPane'))
const MemoSheetHost = lazy(() => import('../memos/MemoSheetHost'))

export interface DesktopWorkbenchPages extends WorkbenchPanePages {
  Terminal: ComponentType<TerminalPageProps>
}

export default function DesktopWorkbenchShell({
  onLogout,
  initialRunners,
  pages,
}: {
  onLogout: () => void
  initialRunners?: WorkbenchRunnerSnapshot
  pages: DesktopWorkbenchPages
}) {
  const shell = (
    <WorkbenchRecordingProvider key={workbenchNamespace()}>
      <WorkbenchShell onLogout={onLogout} initialRunners={initialRunners} pages={pages} />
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
  pages,
}: {
  onLogout: () => void
  initialRunners?: WorkbenchRunnerSnapshot
  pages: DesktopWorkbenchPages
}) {
  const workbenchStore = useWorkbenchStoreApi()
  const layout = useWorkbenchLayoutState(initialRunners)
  const settingsTarget: SettingsRunnerTarget | undefined = layout.settingsTarget

  const focusPane = useWorkbenchStore((s) => s.focusPane)
  const showTabInPane = useWorkbenchStore((s) => s.showTabInPane)
  const splitTab = useWorkbenchStore((s) => s.splitTab)
  const sidebarWidth = useWorkbenchStore((s) => s.sidebarWidth)
  const setExplorerLocation = useWorkbenchStore((s) => s.setExplorerLocation)
  const terminalOpen = useWorkbenchStore((s) => s.terminalOpen)
  const openChatTab = useWorkbenchStore((s) => s.openChatTab)
  const openFileTab = useWorkbenchStore((s) => s.openFileTab)
  const openDiffTab = useWorkbenchStore((s) => s.openDiffTab)
  const openPreviewTab = useWorkbenchStore((s) => s.openPreviewTab)
  const openSettingsTab = useWorkbenchStore((s) => s.openSettingsTab)
  const updateChatTabMeta = useWorkbenchStore((s) => s.updateChatTabMeta)
  const closeTab = useWorkbenchStore((s) => s.closeTab)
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
  const setSplitRatio = useWorkbenchStore((s) => s.setSplitRatio)
  const setGridRatio = useWorkbenchStore((s) => s.setGridRatio)
  const setColumnRatio = useWorkbenchStore((s) => s.setColumnRatio)

  const [portalContainer, setPortalContainer] = useState<HTMLDivElement | null>(null)
  const editorRef = useRef<HTMLElement>(null)
  const tabScrollOffsets = useRef<number[]>([])

  const mod = /Mac|iPhone|iPad/i.test(navigator.platform) ? '⌘' : 'Ctrl+'
  useDocumentTitle(layout.activeTab?.title || '工作台')

  const actions = useWorkbenchShellActions({
    editorRef,
    initialRunners,
    primaryRunner: layout.primaryRunner,
    focusRunnerId: layout.focusRunnerId,
    explorerRunnerId: layout.explorerRunnerId,
    explorerRoot: layout.explorerRoot,
    focusedPane: layout.focusedPane,
    sidebarOpen: layout.sidebarOpen,
    sidebarTab: layout.sidebarTab,
    savedPaneIds: layout.savedPaneIds,
    tabs: layout.tabs,
    projects: layout.projects,
    setSessions: layout.setSessions,
  })

  useWorkbenchRouteSync({
    activeTab: layout.activeTab,
    activeTabId: layout.activeTabId,
    urlRunnerId: layout.urlRunnerId,
    initialRunners,
    runnerSnapshot: layout.runnerSnapshot,
    knownRunnerIds: layout.knownRunnerIds,
    openChatTab,
    openSettingsTab,
    setSidebarTab,
    setTerminalOpen,
  })

  useWorkbenchShortcuts({
    activeTabId: layout.activeTabId,
    tabs: layout.tabs,
    setCommandPaletteOpen,
    toggleSidebar,
    toggleTerminal,
    toggleSplit,
    toggleInspector,
    closeTab,
    setActiveTab,
    focusComposer: actions.focusComposer,
  })

  const activeSessions = useMemo(() => layout.sessions.filter((session) => !session.archived), [layout.sessions])
  const openMemosCount = useMemoStore((s) => s.open)

  useEffect(() => {
    void useMemoStore.getState().loadIndex()
    return useMemoStore.subscribe((current, previous) => {
      if (!current.vault.locked || previous.vault.locked) return
      const { tabs } = workbenchStore.getState()
      if (tabs.some((tab) => tab.kind === 'memo')) {
        workbenchStore.setState({ tabs: tabs.map((tab) => (tab.kind === 'memo' ? { ...tab, title: '备忘录' } : tab)) })
      }
    })
  }, [workbenchStore])

  useEffect(() => {
    setNotificationFocusResolver(() => {
      const tab = layout.activeTab
      if (tab?.kind !== 'chat') return null
      return { runnerId: tab.runnerId ?? layout.focusRunnerId, threadId: tab.threadId }
    })
    return () => setNotificationFocusResolver(null)
  }, [layout.activeTab, layout.focusRunnerId])

  useEffect(() => {
    return subscribeNotificationNavigate((target) => {
      if (!target.threadId) return
      openChatTab({
        threadId: target.threadId,
        runnerId: target.runnerId || layout.primaryRunner || undefined,
      })
    })
  }, [layout.primaryRunner, openChatTab])

  return (
    <div
      ref={setPortalContainer}
      className="desktop-workbench app-height flex flex-col overflow-hidden bg-background text-foreground"
    >
      <DesktopSessionActionsProvider
        key={workbenchNamespace()}
        canSplit={layout.canAddPane}
        container={portalContainer}
        isOnline={layout.isRunnerOnline}
        split={actions.handleSplitSession}
        reveal={(session, scope) => {
          actions.handleSelectSession(session, scope)
          actions.revealSession(session.id, scope)
        }}
        onDeleted={actions.handleSessionDeleted}
      >
        <WorkbenchHeader
          sidebarOpen={layout.sidebarOpen}
          terminalOpen={terminalOpen}
          inspectorOpen={layout.inspectorOpen}
          focusRunnerId={layout.focusRunnerId}
          unified={Boolean(layout.runnerSnapshot)}
          runnerOnline={layout.isRunnerOnline(layout.focusRunnerId)}
          mod={mod}
          portalContainer={portalContainer}
          onToggleSidebar={toggleSidebar}
          onOpenPalette={actions.openPalette}
          onToggleTerminal={toggleTerminal}
          onToggleInspector={toggleInspector}
        />

        <div className="flex min-h-0 flex-1 overflow-hidden">
          <WorkbenchNavRail
            sidebarOpen={layout.sidebarOpen}
            sidebarTab={layout.sidebarTab}
            activeTab={layout.activeTab}
            pendingApprovals={layout.pendingApprovals}
            hasUnreadSessions={layout.hasUnreadSessions}
            openMemosCount={openMemosCount}
            explorerRoot={layout.explorerRoot}
            gitCount={actions.gitCount}
            onSelectSidebarTab={setSidebarTab}
            onShowFiles={actions.showFiles}
            onOpenGit={() => {
              setSidebarTab('git')
              if (layout.activeTab?.kind !== 'diff')
                openDiffTab(
                  {
                    path: layout.explorerRoot,
                    directory: true,
                    git: {
                      repo: layout.explorerRoot,
                      cwd: layout.explorerRoot,
                      threadId:
                        layout.explorerAgent?.kind === 'chat' &&
                        layout.explorerAgent.cwd === layout.explorerRoot &&
                        (layout.explorerAgent.runnerId ?? layout.primaryRunner) === layout.explorerRunnerId
                          ? layout.explorerAgent.threadId
                          : undefined,
                    },
                    runnerId: layout.explorerTabRunner,
                  },
                  { inSecondary: true },
                )
            }}
            onOpenPreview={() =>
              openPreviewTab(
                {
                  runnerId:
                    layout.explorerAgent?.kind === 'chat'
                      ? (layout.explorerAgent.runnerId ?? layout.primaryRunner)
                      : layout.explorerRunnerId,
                  cwd: layout.explorerAgent?.kind === 'chat' ? layout.explorerAgent.cwd : layout.explorerRoot,
                  threadId: layout.explorerAgent?.kind === 'chat' ? layout.explorerAgent.threadId : undefined,
                },
                { inSecondary: true },
              )
            }
            onOpenSettings={() => openSettingsTab(layout.runnerSnapshot ? layout.focusRunnerId : undefined)}
          />

          <WorkbenchSidebarHost
            sidebarOpen={layout.sidebarOpen}
            sidebarTab={layout.sidebarTab}
            sidebarWidth={sidebarWidth}
            workspace={layout.workspace}
            portalContainer={portalContainer}
            enabledRunners={layout.enabledRunners}
            runnerSnapshot={layout.runnerSnapshot}
            snapshot={layout.snapshot}
            primaryRunner={layout.primaryRunner}
            focusRunnerId={layout.focusRunnerId}
            scopedRunnerName={layout.scopedRunnerName}
            activeTab={layout.activeTab}
            activeFile={layout.activeFile}
            visibleThreadIds={layout.visibleThreadIds}
            visibleSessions={layout.visibleSessions}
            canAddPane={layout.canAddPane}
            creatingSession={actions.creatingSession}
            requestedTarget={actions.requestedTarget}
            revealTarget={actions.revealTarget}
            botRevealTarget={actions.botRevealTarget}
            fileRevealTarget={actions.fileRevealTarget}
            filesVisited={actions.filesVisited}
            botsVisited={actions.botsVisited}
            memosVisited={actions.memosVisited}
            explorerFollowSession={layout.explorerFollowSession}
            explorerRunnerId={layout.explorerRunnerId}
            explorerRoot={layout.explorerRoot}
            explorerAgent={layout.explorerAgent}
            explorerTabRunner={layout.explorerTabRunner}
            lastExplorerPath={layout.lastExplorerPath}
            explorerDefaultCwd={layout.explorerDefaultCwd}
            sessions={layout.sessions}
            approvals={layout.approvals}
            runnerName={layout.runnerName}
            setSidebarWidth={setSidebarWidth}
            setSidebarTab={setSidebarTab}
            setExplorerLocation={setExplorerLocation}
            setCreatingSession={actions.setCreatingSession}
            setRequestedTarget={actions.setRequestedTarget}
            setGitCount={actions.setGitCount}
            openFileTab={openFileTab}
            openDiffTab={openDiffTab}
            openChatTab={openChatTab}
            updateChatTabMeta={updateChatTabMeta}
            closeChatTab={closeChatTab}
            onSelectSession={actions.handleSelectSession}
            onRunnerRenamed={layout.onRunnerRenamed}
            onOpenExplorerFile={(path, name, line) =>
              actions.handleOpenExplorerFile(path, name, line, layout.explorerTabRunner)
            }
            onOpenMemoTab={actions.handleOpenMemoTab}
            onNavigateMemoTarget={actions.handleNavigateMemoTarget}
          />

          <div className="workbench-editor flex min-w-0 flex-1 flex-col overflow-hidden">
            <WorkbenchPaneGrid
              editorRef={editorRef}
              paneIds={layout.paneIds}
              splitDirection={layout.splitDirection}
              mixedSplit={layout.mixedSplit}
              agentFirst={layout.agentFirst}
              savedRatio={layout.savedRatio}
              gridColumnRatio={layout.gridColumnRatio}
              gridRowRatio={layout.gridRowRatio}
              columnCount={layout.columnCount}
              widths={layout.widths}
              visibleTabs={layout.visibleTabs}
              cachedTabs={layout.cachedTabs}
              paneTabsByIndex={layout.paneTabsByIndex}
              collapsedPanes={layout.collapsedPanes}
              focusedPane={layout.focusedPane}
              tabs={layout.tabs}
              tabScrollOffsets={tabScrollOffsets}
              knownRunnerIds={layout.knownRunnerIds}
              primaryRunner={layout.primaryRunner}
              hasRunnerSnapshot={Boolean(layout.runnerSnapshot)}
              scopedRunnerName={layout.scopedRunnerName}
              runnerName={layout.runnerName}
              workspace={layout.workspace}
              projects={layout.projects}
              canAddPane={layout.canAddPane}
              portalContainer={portalContainer}
              terminalOpen={terminalOpen}
              mod={mod}
              pages={pages}
              settingsTarget={settingsTarget}
              onFocusPane={focusPane}
              onClosePane={closePane}
              onBrowseForPane={actions.browseForPane}
              onSelectTab={setActiveTab}
              onShowTabInPane={showTabInPane}
              onCloseTab={closeTab}
              onCloseTabs={actions.handleCloseTabs}
              onRevealSession={actions.revealSession}
              onRevealFile={actions.revealFile}
              onCloseAllTabs={actions.handleCloseAllTabs}
              onSplitTab={splitTab}
              onCreateSession={actions.createSession}
              onShowFiles={actions.showFiles}
              onToggleTerminal={toggleTerminal}
              onLogout={onLogout}
              onSelectSession={actions.handleSelectSession}
              onSetSplitRatio={setSplitRatio}
              onSetColumnRatio={setColumnRatio}
              onSetGridRatio={setGridRatio}
            />
            <TerminalDrawer
              TerminalPage={pages.Terminal}
              contextCwd={layout.terminalCwd}
              contextRunnerId={layout.terminalRunnerId}
              contextPending={
                Boolean(layout.runnerSnapshot) && layout.terminalContextTab?.kind === 'chat' && !layout.terminalCwd
              }
              runners={layout.enabledRunners}
            />
          </div>

          {layout.inspectorOpen && (
            <RunnerScopeContext.Provider value={layout.visibleAgent?.runnerId ?? layout.focusRunnerId}>
              <Suspense fallback={null}>
                <InspectorPane
                  sessions={layout.sessions}
                  approvals={layout.approvals}
                  runnerName={layout.runnerName}
                  diffRunnerId={layout.explorerTabRunner}
                  diffRoot={layout.explorerRoot}
                  loading={layout.sessionsLoading}
                  error={layout.sessionsError}
                  threadId={layout.visibleAgent?.threadId}
                  visibleSessions={layout.visibleSessions}
                  onSelectSession={actions.handleSelectInspectorSession}
                  onSelectSessionId={actions.handleSelectInspectorSessionId}
                />
              </Suspense>
            </RunnerScopeContext.Provider>
          )}
        </div>

        <WorkbenchStatusBar
          activeTab={layout.activeTab}
          paneCount={layout.paneIds.length}
          focusedPane={layout.focusedPane}
          connection={layout.connection}
          focusConnectionText={layout.focusConnectionText}
          focusRunnerId={layout.focusRunnerId}
          focusEngine={layout.focusEngine}
          focusSessionStatus={layout.focusSessionStatus}
          focusCwd={layout.focusCwd}
          pendingApprovals={layout.pendingApprovals}
          onOpenInspector={() => workbenchStore.getState().setInspectorOpen(true)}
        />

        <CommandPalette
          sessions={activeSessions}
          sessionsLoading={layout.sessionsLoading}
          sessionsError={layout.sessionsError}
          runners={layout.enabledRunners}
          runnerId={layout.runnerSnapshot ? layout.focusRunnerId : undefined}
          terminalCwd={layout.runnerSnapshot ? layout.focusCwd : undefined}
          diffRunnerId={layout.explorerTabRunner}
          diffRoot={layout.explorerRoot}
          onSelectSession={actions.handleSelectSession}
          onCreateSession={layout.projects.length ? actions.createSession : undefined}
          onFocusComposer={layout.visibleAgent ? actions.focusComposer : undefined}
          mod={mod}
          container={portalContainer}
        />

        <Suspense fallback={null}>
          <MemoSheetHost
            desktop
            runnerName={(id) => layout.runnerName(id) || layout.scopedRunnerName}
            activeContext={{
              runnerId: layout.focusRunnerId,
              cwd: layout.focusCwd,
              threadId: layout.visibleAgent?.threadId,
            }}
            onOpenMemoTab={actions.handleOpenMemoTab}
            onNavigateTarget={actions.handleNavigateMemoTarget}
          />
        </Suspense>
      </DesktopSessionActionsProvider>
    </div>
  )
}
