import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { pathAfterScope } from '../../../lib/runner'
import type { WorkbenchRunnerSnapshot } from '../../../lib/runtime'
import { useWorkbenchStoreApi, type SidebarTab, type WorkbenchTab } from '../../../lib/workbench'

export function useWorkbenchRouteSync({
  activeTab,
  activeTabId,
  urlRunnerId,
  initialRunners,
  runnerSnapshot,
  knownRunnerIds,
  openChatTab,
  openSettingsTab,
  setSidebarTab,
  setTerminalOpen,
}: {
  activeTab?: WorkbenchTab
  activeTabId: string | null
  urlRunnerId: string
  initialRunners?: WorkbenchRunnerSnapshot
  runnerSnapshot?: WorkbenchRunnerSnapshot
  knownRunnerIds?: Set<string>
  openChatTab: (chat: { threadId: string; runnerId?: string }) => void
  openSettingsTab: (runnerId?: string) => void
  setSidebarTab: (tab: SidebarTab) => void
  setTerminalOpen: (open: boolean) => void
}) {
  const location = useLocation()
  const navigate = useNavigate()
  const handledLocation = useRef<string | null>(null)
  const pendingPath = useRef<string | null>(null)
  const previousTabId = useRef(activeTabId)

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
    urlRunnerId,
    runnerSnapshot,
    knownRunnerIds,
    navigate,
    openChatTab,
    openSettingsTab,
    setSidebarTab,
    setTerminalOpen,
  ])
}

export function useWorkbenchShortcuts({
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
}: {
  activeTabId: string | null
  tabs: WorkbenchTab[]
  setCommandPaletteOpen: (open: boolean) => void
  toggleSidebar: () => void
  toggleTerminal: () => void
  toggleSplit: () => void
  toggleInspector: () => void
  closeTab: (id: string) => void
  setActiveTab: (id: string) => void
  focusComposer: () => void
}) {
  const workbenchStore = useWorkbenchStoreApi()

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
}
