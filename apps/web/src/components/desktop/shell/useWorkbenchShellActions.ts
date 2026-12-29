import { type Dispatch, type RefObject, type SetStateAction, useCallback, useEffect, useRef, useState } from 'react'
import { deriveMemoTitle, type MemoItem, type MemoSummary, type Project, type SessionSummary } from '@aiveos/protocol'
import { matchesFilePath } from '../../../lib/fileLink'
import type { WorkbenchRunnerSnapshot } from '../../../lib/runtime'
import { type SidebarTab, useWorkbenchStore, type WorkbenchTab } from '../../../lib/workbench'
import type { WorkbenchSession } from '../../../lib/workbenchRunners'
import { parentPath } from '../../../lib/workspace'
import { isBotChatTab } from '../../BotIcon'

export function useWorkbenchShellActions({
  editorRef,
  initialRunners,
  primaryRunner,
  focusRunnerId,
  explorerRunnerId,
  explorerRoot,
  focusedPane,
  sidebarOpen,
  sidebarTab,
  savedPaneIds,
  tabs,
  projects,
  setSessions,
}: {
  editorRef: RefObject<HTMLElement | null>
  initialRunners?: WorkbenchRunnerSnapshot
  primaryRunner: string
  focusRunnerId: string
  explorerRunnerId: string
  explorerRoot: string
  focusedPane: number
  sidebarOpen: boolean
  sidebarTab: SidebarTab
  savedPaneIds: (string | null)[]
  tabs: WorkbenchTab[]
  projects: Project[]
  setSessions: Dispatch<SetStateAction<WorkbenchSession[]>>
}) {
  const openChatTab = useWorkbenchStore((s) => s.openChatTab)
  const openFileTab = useWorkbenchStore((s) => s.openFileTab)
  const openMemoTab = useWorkbenchStore((s) => s.openMemoTab)
  const closeTabs = useWorkbenchStore((s) => s.closeTabs)
  const closeChatTab = useWorkbenchStore((s) => s.closeChatTab)
  const setSidebarTab = useWorkbenchStore((s) => s.setSidebarTab)
  const setExplorerLocation = useWorkbenchStore((s) => s.setExplorerLocation)
  const setCommandPaletteOpen = useWorkbenchStore((s) => s.setCommandPaletteOpen)

  const [gitCount, setGitCount] = useState(0)
  const [requestedTarget, setRequestedTarget] = useState<{ scope: string; cwd: string }>()
  const [creatingSession, setCreatingSession] = useState(false)
  const [filesVisited, setFilesVisited] = useState(sidebarTab === 'files')
  const [botsVisited, setBotsVisited] = useState(sidebarTab === 'bots')
  const [memosVisited, setMemosVisited] = useState(sidebarTab === 'memos')
  const [revealTarget, setRevealTarget] = useState<{ runnerId: string; threadId: string }>()
  const [botRevealTarget, setBotRevealTarget] = useState<{ threadId: string; seq: number }>()
  const [fileRevealTarget, setFileRevealTarget] = useState<{ runnerId: string; path: string; seq: number }>()

  const browsePane = useRef<{ index: number; kind: 'agents' | 'files'; panes: (string | null)[] } | undefined>(
    undefined,
  )

  useEffect(() => {
    setGitCount(0)
  }, [explorerRunnerId, explorerRoot])

  useEffect(() => {
    const target = browsePane.current
    if (
      target &&
      (target.index !== focusedPane || target.kind !== sidebarTab || target.panes !== savedPaneIds || !sidebarOpen)
    ) {
      browsePane.current = undefined
    }
  }, [focusedPane, sidebarTab, savedPaneIds, sidebarOpen])

  useEffect(() => {
    if (sidebarTab === 'files') setFilesVisited(true)
    if (sidebarTab === 'bots') setBotsVisited(true)
    if (sidebarTab === 'memos') setMemosVisited(true)
  }, [sidebarTab])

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
  }, [editorRef])

  const handleCloseTabs = useCallback(
    (ids: string[]) => {
      closeTabs(ids)
      requestAnimationFrame(() => editorRef.current?.focus({ preventScroll: true }))
    },
    [closeTabs, editorRef],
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

  const handleSelectInspectorSession = useCallback(
    (session: WorkbenchSession, sourceRunner?: string) => {
      const runnerId = initialRunners ? (sourceRunner ?? session.runnerId ?? focusRunnerId) : undefined
      setSessions((current) =>
        current.some((item) => item.id === session.id && item.runnerId === runnerId)
          ? current
          : [...current, { ...session, runnerId }],
      )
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
        { targetPane: savedPaneIds.length > 1 ? focusedPane : undefined },
      )
    },
    [focusRunnerId, focusedPane, initialRunners, openChatTab, savedPaneIds.length, setSessions],
  )

  const handleSelectInspectorSessionId = useCallback(
    (id: string, runnerId?: string) =>
      openChatTab(
        { threadId: id, runnerId: initialRunners ? (runnerId ?? focusRunnerId) : undefined },
        { targetPane: savedPaneIds.length > 1 ? focusedPane : undefined },
      ),
    [focusRunnerId, focusedPane, initialRunners, openChatTab, savedPaneIds.length],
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
        { split: true },
      )
    },
    [focusRunnerId, initialRunners, openChatTab],
  )

  const handleSessionDeleted = useCallback(
    (session: SessionSummary, scope: string) => closeChatTab(session.id, initialRunners ? scope : undefined),
    [closeChatTab, initialRunners],
  )

  const handleOpenExplorerFile = useCallback(
    (path: string, name: string, line?: number, explorerTabRunner?: string) => {
      const targetPane = browsePane.current?.index
      browsePane.current = undefined
      openFileTab({ path, title: name, line, runnerId: explorerTabRunner }, { targetPane })
    },
    [openFileTab],
  )

  const handleOpenMemoTab = useCallback(
    (item: MemoItem | MemoSummary, split = false) => {
      openMemoTab(
        { memoId: item.id, title: 'content' in item ? deriveMemoTitle(item.content, item.title) : item.title },
        split ? { split: true } : undefined,
      )
    },
    [openMemoTab],
  )

  const handleNavigateMemoTarget = useCallback(
    (item: MemoItem | MemoSummary) => {
      if (item.target.type === 'session') {
        openChatTab({
          threadId: item.target.sessionId,
          title: item.targetSnapshot?.sessionTitle || '会话',
          cwd: item.targetSnapshot?.projectPath,
          runnerId: initialRunners ? item.target.runnerId : undefined,
        })
        revealSession(item.target.sessionId, item.target.runnerId)
      } else if (item.target.type === 'project') {
        setExplorerLocation(false, item.target.runnerId, item.target.projectPath)
        setFilesVisited(true)
        setSidebarTab('files')
      } else if (item.target.type === 'runner') {
        setSidebarTab('agents')
      }
    },
    [initialRunners, openChatTab, revealSession, setExplorerLocation, setSidebarTab],
  )

  return {
    gitCount,
    setGitCount,
    requestedTarget,
    setRequestedTarget,
    creatingSession,
    setCreatingSession,
    filesVisited,
    botsVisited,
    memosVisited,
    revealTarget,
    botRevealTarget,
    fileRevealTarget,
    revealSession,
    revealFile,
    openPalette,
    browseForPane,
    showFiles,
    createSession,
    focusComposer,
    handleCloseTabs,
    handleCloseAllTabs,
    handleSelectSession,
    handleSelectSessionId,
    handleSelectInspectorSession,
    handleSelectInspectorSessionId,
    handleSplitSession,
    handleSessionDeleted,
    handleOpenExplorerFile,
    handleOpenMemoTab,
    handleNavigateMemoTarget,
  }
}
