import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from 'zustand'
import { scopeFromPath } from '../../../lib/runner'
import {
  getRunnerSnapshot,
  preferredRunner,
  publishRunnerSnapshot,
  useRunnerSnapshot,
} from '../../../lib/runnerSnapshot'
import { useRunnerConnectionRevision, workbenchRuntime, type WorkbenchRunnerSnapshot } from '../../../lib/runtime'
import { useHasAnyUnread } from '../../../lib/sessionUnread'
import { MAX_PANES, useWorkbenchStore } from '../../../lib/workbench'
import { PANE_STATUS_LABEL, paneEngine, paneWorkingDirectory } from '../../../lib/workbenchContext'
import {
  useWorkbenchApprovals,
  useWorkbenchRunnerConnections,
  useWorkbenchSessions,
} from '../../../lib/workbenchRunners'
import { getRunnerWorkspaceStore } from '../../../lib/workspace'
import { getRunnerSocket } from '../../../lib/ws'

// Keep recently visited panes warm without retaining every transcript and file DOM.
const MAX_MOUNTED_CHATS = 5
const MAX_MOUNTED_FILES = 3

export function useWorkbenchLayoutState(initialRunners?: WorkbenchRunnerSnapshot) {
  const urlRunnerId = scopeFromPath(window.location.pathname)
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
        ? savedTabs.filter(
            (tab) =>
              tab.kind === 'settings' || tab.kind === 'memo' || knownRunnerIds.has(tab.runnerId ?? primaryRunner),
          )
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
  const sidebarOpen = useWorkbenchStore((s) => s.sidebarOpen)
  const sidebarTab = useWorkbenchStore((s) => s.sidebarTab)
  const explorerFollowSession = useWorkbenchStore((s) => s.explorerFollowSession)
  const explorerLocation = useWorkbenchStore((s) => s.explorerLocation)
  const setExplorerLocation = useWorkbenchStore((s) => s.setExplorerLocation)
  const inspectorOpen = useWorkbenchStore((s) => s.inspectorOpen)
  const commandPaletteOpen = useWorkbenchStore((s) => s.commandPaletteOpen)
  const switchSettingsRunner = useWorkbenchStore((s) => s.switchSettingsRunner)
  const removeRunnerSettings = useWorkbenchStore((s) => s.removeRunnerSettings)
  const splitRatio = useWorkbenchStore((s) => s.splitRatio)
  const agentSplitRatio = useWorkbenchStore((s) => s.agentSplitRatio)
  const gridColumnRatio = useWorkbenchStore((s) => s.gridColumnRatio)
  const gridRowRatio = useWorkbenchStore((s) => s.gridRowRatio)
  const splitDirection = useWorkbenchStore((s) => s.splitDirection)
  const columnWidths = useWorkbenchStore((s) => s.columnWidths)

  const [recentPaneIds, setRecentPaneIds] = useState<string[]>([])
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
  const columnCount: 3 | 4 | null =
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

  const paneTabsByIndex = useMemo(
    () => visibleTabs.map((_, idx) => tabs.filter((item) => paneHistory[idx]?.includes(item.id))),
    [paneHistory, tabs, visibleTabs],
  )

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

  return {
    urlRunnerId,
    snapshot,
    runnerSnapshot,
    scopedRunnerName,
    enabledRunners,
    knownRunnerIds,
    primaryRunner,
    isRunnerOnline,
    approvals,
    pendingApprovals,
    hasUnreadSessions,
    tabs,
    savedPaneIds,
    paneIds,
    activeTabId,
    activeTab,
    focusedPane,
    sidebarOpen,
    sidebarTab,
    explorerFollowSession,
    explorerLocation,
    inspectorOpen,
    gridColumnRatio,
    gridRowRatio,
    splitDirection,
    onRunnerRenamed,
    settingsTarget,
    focusRunnerId,
    workspace,
    projects,
    connection,
    runnerName,
    focusConnectionText,
    focusCwd,
    terminalContextTab,
    terminalRunnerId,
    terminalCwd,
    focusEngine,
    focusSessionStatus,
    visibleTabs,
    visibleSessions,
    visibleThreadIds,
    canAddPane,
    columnCount,
    widths,
    visibleAgent,
    explorerAgent,
    explorerRunnerId,
    explorerDefaultCwd,
    lastExplorerPath,
    explorerRoot,
    explorerTabRunner,
    paneTabsByIndex,
    mixedSplit,
    agentFirst,
    savedRatio,
    collapsedPanes,
    cachedTabs,
    activeFile,
    sessions,
    setSessions,
    sessionsLoading,
    sessionsError,
  }
}
