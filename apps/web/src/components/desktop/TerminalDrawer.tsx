import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { RunnerInfo } from '@aiveos/protocol'
import { useStore } from 'zustand'
import {
  Check,
  ChevronDown,
  CornerDownRight,
  FolderOpen,
  Link2,
  Maximize2,
  Minimize2,
  Pin,
  Plus,
  X,
} from 'lucide-react'
import { TERMINAL_MAX, TERMINAL_MIN, useWorkbenchStore, useWorkbenchStoreApi } from '../../lib/workbench'
import { filePathKey } from '../../lib/fileLink'
import { getRunnerWorkspaceStore } from '../../lib/workspace'
import { RunnerScopeContext, useRunnerId } from '../../lib/runnerScope'
import { terminalSessionKey } from '../../lib/terminalSession'
import { getRunnerApi } from '../../lib/api'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../ui/dropdown-menu'
import type { TerminalPageProps } from '../../pages/Terminal'
import DirectoryPickerSheet from '../DirectoryPickerSheet'

const TerminalPage = lazy(() => import('../../pages/Terminal'))
type TerminalStatus = Parameters<NonNullable<TerminalPageProps['onStatusChange']>>[0]
type TerminalMeta = { status: TerminalStatus; label: string; shell: string; pid?: number }
type TerminalScope = { runnerId: string; cwd: string }

const toolbarButton =
  'flex h-6 shrink-0 items-center justify-center gap-1 rounded px-1.5 text-xs text-muted-foreground hover:bg-secondary hover:text-foreground'

function directoryName(cwd: string) {
  return cwd.split(/[\\/]/).filter(Boolean).at(-1) || cwd || '工作区'
}

function shellName(shell: string) {
  return (
    shell
      .split(/[\\/]/)
      .pop()
      ?.replace(/\.exe$/i, '') || 'Shell'
  )
}

function terminalScopeKey(runnerId: string, cwd: string) {
  return JSON.stringify([runnerId, filePathKey(cwd)])
}

const TerminalPane = memo(function TerminalPane({
  id,
  runnerId,
  online,
  active,
  inputEnabled,
  initialCwd,
  initialShell,
  onStatusChange,
}: {
  id: string
  runnerId: string
  online: boolean
  active: boolean
  inputEnabled: boolean
  initialCwd?: string
  initialShell?: string
  onStatusChange: (id: string, status: TerminalStatus, label: string, cwd: string, shell: string, pid?: number) => void
}) {
  useEffect(() => {
    if (online) void getRunnerWorkspaceStore(runnerId).getState().load()
  }, [runnerId, online])

  const reportStatus = useCallback(
    (status: TerminalStatus, label: string, cwd: string, shell: string, pid?: number) =>
      onStatusChange(id, status, label, cwd, shell, pid),
    [id, onStatusChange],
  )
  return (
    <div hidden={!active} inert={!active} className="h-full w-full">
      <RunnerScopeContext.Provider value={runnerId}>
        <TerminalPage
          terminalKey={id}
          initialCwd={initialCwd}
          initialShell={initialShell}
          embedded
          visible={active}
          inputEnabled={inputEnabled}
          onStatusChange={reportStatus}
        />
      </RunnerScopeContext.Provider>
    </div>
  )
})

export default function TerminalDrawer({
  contextCwd,
  contextRunnerId,
  contextPending = false,
  runners,
}: {
  contextCwd?: string
  contextRunnerId?: string
  contextPending?: boolean
  runners?: readonly RunnerInfo[]
}) {
  const defaultRunnerId = useRunnerId()
  const workbenchStore = useWorkbenchStoreApi()
  const terminalOpen = useWorkbenchStore((s) => s.terminalOpen)
  const terminalHeight = useWorkbenchStore((s) => s.terminalHeight)
  const terminalMaximized = useWorkbenchStore((s) => s.terminalMaximized)
  const savedTerminals = useWorkbenchStore((s) => s.terminals)
  const activeTerminalId = useWorkbenchStore((s) => s.activeTerminalId)
  const setTerminalOpen = useWorkbenchStore((s) => s.setTerminalOpen)
  const setTerminalHeight = useWorkbenchStore((s) => s.setTerminalHeight)
  const toggleTerminalMaximized = useWorkbenchStore((s) => s.toggleTerminalMaximized)
  const addTerminal = useWorkbenchStore((s) => s.addTerminal)
  const renameTerminal = useWorkbenchStore((s) => s.renameTerminal)
  const closeTerminal = useWorkbenchStore((s) => s.closeTerminal)
  const setActiveTerminal = useWorkbenchStore((s) => s.setActiveTerminal)
  const followPane = useWorkbenchStore((s) => s.terminalFollowPane)
  const setFollowPane = useWorkbenchStore((s) => s.setTerminalFollowPane)
  const openTerminalFor = useWorkbenchStore((s) => s.openTerminalFor)
  const updateTerminalCwd = useWorkbenchStore((s) => s.updateTerminalCwd)
  const tabs = useWorkbenchStore((s) => s.tabs)
  const runnerInfo = new Map(runners?.map((runner) => [runner.id, runner]))
  const terminals = runners
    ? savedTerminals.filter((term) => runnerInfo.has(term.runnerId ?? defaultRunnerId))
    : savedTerminals
  const activeTerminal = terminals.find((term) => term.id === activeTerminalId)
  const focusedRunnerId = contextRunnerId ?? defaultRunnerId
  const scopeRunnerId = activeTerminal ? (activeTerminal.runnerId ?? defaultRunnerId) : focusedRunnerId
  const activeWorkspace = useStore(getRunnerWorkspaceStore(scopeRunnerId), (s) => s.defaultCwd)
  const focusedWorkspace = useStore(getRunnerWorkspaceStore(focusedRunnerId), (s) => s.defaultCwd)
  const projects = useStore(getRunnerWorkspaceStore(scopeRunnerId), (s) => s.projects)
  const unified = Boolean(runners)
  const showRunner =
    runnerInfo.size > 1 ||
    focusedRunnerId !== defaultRunnerId ||
    terminals.some((term) => term.runnerId && term.runnerId !== defaultRunnerId)
  const focusedCwd = contextPending ? '' : contextCwd || (showRunner ? focusedWorkspace : '')
  const scopeCwd = activeTerminal?.cwd || (scopeRunnerId === focusedRunnerId && contextCwd) || activeWorkspace
  const scopeKey = terminalScopeKey(scopeRunnerId, scopeCwd)
  const focusedScopeKey = terminalScopeKey(focusedRunnerId, focusedCwd)
  const scopedTerminals = terminals.filter(
    (term) => terminalScopeKey(term.runnerId ?? defaultRunnerId, term.cwd || scopeCwd) === scopeKey,
  )
  const scopes = new Map<string, TerminalScope>()
  const addScope = (runnerId: string, cwd?: string) => {
    if (cwd) scopes.set(terminalScopeKey(runnerId, cwd), { runnerId, cwd })
  }
  addScope(scopeRunnerId, scopeCwd)
  for (const term of terminals) addScope(term.runnerId ?? defaultRunnerId, term.cwd)
  addScope(focusedRunnerId, focusedCwd)
  addScope(scopeRunnerId, activeWorkspace)
  for (const project of projects) addScope(scopeRunnerId, project.path)
  for (const tab of tabs) {
    const scope = tab.runnerId ?? defaultRunnerId
    if (tab.kind === 'chat' && (!runners || runnerInfo.has(scope))) addScope(scope, tab.cwd)
  }
  const differentDirectory = Boolean(focusedCwd && focusedScopeKey !== scopeKey)
  const focusMismatch = contextPending || focusedRunnerId !== scopeRunnerId || differentDirectory
  const waitingForFollow = followPane && focusMismatch
  const fixedContext = JSON.stringify([activeTerminalId, focusedScopeKey, contextPending])
  const [confirmedFixedContext, setConfirmedFixedContext] = useState<string>()
  const fixedMismatch = unified && !followPane && focusMismatch && confirmedFixedContext !== fixedContext
  const runnerName = (id: string) => runnerInfo.get(id)?.name ?? id
  const scopeOnline = runnerInfo.get(scopeRunnerId)?.online ?? !runners

  const [statusMap, setStatusMap] = useState<Record<string, TerminalMeta>>({})
  const [availableShells, setAvailableShells] = useState<{ runnerId: string; shells: string[] }>()
  const shells = scopeOnline && availableShells?.runnerId === scopeRunnerId ? availableShells.shells : []
  const [editing, setEditing] = useState<{ id: string; title: string } | null>(null)
  const [pickingDirectory, setPickingDirectory] = useState(false)
  const [visited, setVisited] = useState<string[]>([])
  const panel = useRef<HTMLElement>(null)
  const drag = useRef<{ y: number; height: number } | null>(null)
  const dragHeight = useRef<number | null>(null)
  const dragFrame = useRef<number | null>(null)

  // Bind a new, empty tab before its first PTY request. A restored shell
  // instead reports its own launch directory when it attaches.
  useLayoutEffect(() => {
    if (
      !terminalOpen ||
      waitingForFollow ||
      !activeTerminal ||
      activeTerminal.cwd ||
      !scopeCwd ||
      visited.includes(activeTerminal.id)
    )
      return
    try {
      if (!sessionStorage.getItem(terminalSessionKey(scopeRunnerId, activeTerminal.id))) {
        updateTerminalCwd(activeTerminal.id, scopeCwd)
      }
    } catch {
      // The ready message will supply the directory when storage is unavailable.
    }
  }, [terminalOpen, waitingForFollow, activeTerminal, scopeCwd, scopeRunnerId, visited, updateTerminalCwd])

  useEffect(() => {
    if (terminalOpen && !waitingForFollow)
      setVisited((previous) => (previous.includes(activeTerminalId) ? previous : [...previous, activeTerminalId]))
  }, [terminalOpen, waitingForFollow, activeTerminalId])

  useLayoutEffect(() => {
    if (terminalOpen && (waitingForFollow || !activeTerminal) && focusedCwd)
      openTerminalFor(focusedCwd, focusedRunnerId)
  }, [terminalOpen, waitingForFollow, activeTerminal, focusedCwd, focusedRunnerId, openTerminalFor])

  // A confirmation is only valid for the current terminal and focused context.
  useLayoutEffect(() => {
    setConfirmedFixedContext(undefined)
  }, [fixedContext, followPane, terminalOpen])

  useEffect(() => {
    if (!terminalOpen || !scopeOnline) return
    let disposed = false
    void getRunnerApi(scopeRunnerId)
      .features()
      .then((features) => {
        if (!disposed) setAvailableShells({ runnerId: scopeRunnerId, shells: features.terminalShells ?? [] })
      })
      .catch(() => {})
    return () => {
      disposed = true
    }
  }, [terminalOpen, scopeRunnerId, scopeOnline])

  function selectScope({ cwd, runnerId }: TerminalScope) {
    setFollowPane(false)
    openTerminalFor(cwd, runnerId)
  }

  useEffect(
    () => () => {
      if (dragFrame.current !== null) cancelAnimationFrame(dragFrame.current)
    },
    [],
  )

  const reportStatus = useCallback(
    (id: string, status: TerminalStatus, label: string, cwd: string, shell: string, pid?: number) => {
      // The PTY can report a canonical path that differs from the selected project path.
      const previousCwd = workbenchStore.getState().terminals.find((term) => term.id === id)?.cwd
      if (cwd && (!unified || !previousCwd)) updateTerminalCwd(id, cwd)
      setStatusMap((previous) => {
        const current = previous[id]
        return current?.status === status && current.label === label && current.shell === shell && current.pid === pid
          ? previous
          : { ...previous, [id]: { status, label, shell, pid } }
      })
    },
    [unified, updateTerminalCwd, workbenchStore],
  )

  function removeTerminal(id: string) {
    if (id === activeTerminalId && scopedTerminals.length === 1 && terminals.length > 1) setFollowPane(false)
    if (terminals.length > 1) {
      setVisited((previous) => previous.filter((terminalId) => terminalId !== id))
      setStatusMap((previous) => {
        const next = { ...previous }
        delete next[id]
        return next
      })
    }
    closeTerminal(id)
  }

  function finishDrag(save: boolean) {
    const height = dragHeight.current
    if (dragFrame.current !== null) cancelAnimationFrame(dragFrame.current)
    dragFrame.current = null
    drag.current = null
    dragHeight.current = null
    if (save && height !== null && height !== terminalHeight) setTerminalHeight(height)
    panel.current?.style.removeProperty('--terminal-drag-height')
  }

  if (!terminalOpen && visited.length === 0) return null

  return (
    <section
      ref={panel}
      aria-label="终端面板"
      style={{ height: terminalMaximized ? '65vh' : `var(--terminal-drag-height, ${terminalHeight}px)` }}
      className={`relative ${terminalOpen ? 'mt-2.5 flex' : 'hidden'} max-h-[70%] shrink-0 flex-col border-t border-[#262932] bg-background`}
    >
      {/* Drag resizer */}
      {!terminalMaximized && (
        <hr
          aria-orientation="horizontal"
          aria-label="调整终端高度"
          tabIndex={0}
          onPointerDown={(event) => {
            if (event.button !== 0) return
            drag.current = { y: event.clientY, height: panel.current?.getBoundingClientRect().height ?? terminalHeight }
            event.currentTarget.setPointerCapture(event.pointerId)
          }}
          onPointerMove={(event) => {
            const start = drag.current
            if (!start) return
            dragHeight.current = Math.min(TERMINAL_MAX, Math.max(TERMINAL_MIN, start.height + start.y - event.clientY))
            if (dragFrame.current !== null) return
            dragFrame.current = requestAnimationFrame(() => {
              dragFrame.current = null
              panel.current?.style.setProperty('--terminal-drag-height', `${dragHeight.current}px`)
            })
          }}
          onPointerUp={() => finishDrag(true)}
          onPointerCancel={() => finishDrag(false)}
          onLostPointerCapture={() => finishDrag(false)}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
            event.preventDefault()
            setTerminalHeight(terminalHeight + (event.key === 'ArrowUp' ? 20 : -20))
          }}
          className="absolute inset-x-0 -top-1 z-20 h-2 touch-none cursor-row-resize border-0 hover:bg-primary/25 focus-visible:bg-primary/25"
        />
      )}

      <div
        role="toolbar"
        className="flex h-8 shrink-0 items-center gap-1.5 border-b border-border bg-[var(--workbench-toolbar)] px-2"
        aria-label="终端工具栏"
      >
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className={`${toolbarButton} max-w-36 font-medium text-foreground/85`}
              title={showRunner ? `${runnerName(scopeRunnerId)} · ${scopeCwd || '工作区'}` : scopeCwd}
              aria-label="终端工作区"
            >
              <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.6} />
              <span className="truncate">
                {showRunner ? `${runnerName(scopeRunnerId)} · ` : ''}
                {directoryName(scopeCwd)}
              </span>
              <ChevronDown className="size-3 shrink-0 opacity-65" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" className="max-w-[min(420px,90vw)]">
            <DropdownMenuItem disabled={!scopeOnline} onSelect={() => setPickingDirectory(true)}>
              <FolderOpen className="size-4" />
              选择目录…
            </DropdownMenuItem>
            {[...scopes].map(([key, scope]) => (
              <DropdownMenuItem key={key} onSelect={() => selectScope(scope)} title={scope.cwd}>
                <FolderOpen className="size-4" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs">
                    {showRunner ? `${runnerName(scope.runnerId)} · ` : ''}
                    {directoryName(scope.cwd)}
                  </div>
                  <div className="truncate font-mono text-[10px] text-muted-foreground">{scope.cwd}</div>
                </div>
                {key === scopeKey && <Check className="size-3.5" />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <span className="h-4 w-px shrink-0 bg-border" aria-hidden="true" />
        <div role="tablist" aria-label="终端标签" className="scroll-x flex min-w-0 items-center gap-0.5">
          {scopedTerminals.map((term, index) => {
            const active = term.id === activeTerminalId
            const meta = statusMap[term.id]
            const shell = meta?.shell || term.shell || shells[0] || ''
            const title = term.customTitle || `${shellName(shell)} #${term.id.replace(/^term-/, '')}`
            const tooltip = [
              showRunner && runnerName(scopeRunnerId),
              shellName(shell),
              term.cwd || scopeCwd,
              meta?.pid && `PID ${meta.pid}`,
              meta?.label,
            ]
              .filter(Boolean)
              .join(' · ')
            return (
              <div
                key={term.id}
                role="tab"
                aria-selected={active}
                aria-label={title}
                title={tooltip}
                tabIndex={active ? 0 : -1}
                onClick={() => setActiveTerminal(term.id)}
                onDoubleClick={() => setEditing({ id: term.id, title })}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey) return
                  const targetIndex = {
                    ArrowLeft: (index + scopedTerminals.length - 1) % scopedTerminals.length,
                    ArrowRight: (index + 1) % scopedTerminals.length,
                    Home: 0,
                    End: scopedTerminals.length - 1,
                  }[e.key]
                  if (targetIndex !== undefined) {
                    e.preventDefault()
                    setActiveTerminal(scopedTerminals[targetIndex].id)
                    e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="tab"]')[targetIndex]?.focus()
                  } else if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    setActiveTerminal(term.id)
                  } else if (e.key === 'F2') {
                    e.preventDefault()
                    setEditing({ id: term.id, title })
                  }
                }}
                className={`group flex h-6 shrink-0 cursor-pointer select-none items-center gap-1.5 rounded px-2 text-xs transition-colors ${
                  active
                    ? 'bg-secondary text-foreground'
                    : 'text-muted-foreground hover:bg-secondary/50 hover:text-foreground'
                }`}
              >
                {meta?.status === 'error' && (
                  <span className="size-1.5 shrink-0 rounded-full bg-destructive" title="终端连接异常" />
                )}
                {editing?.id === term.id ? (
                  <input
                    ref={(input) => input?.focus()}
                    aria-label="终端名称"
                    className="w-24 min-w-0 rounded bg-background px-1 outline-none ring-1 ring-ring/40"
                    value={editing.title}
                    maxLength={64}
                    onFocus={(event) => event.currentTarget.select()}
                    onChange={(event) => setEditing({ id: term.id, title: event.target.value })}
                    onClick={(event) => event.stopPropagation()}
                    onBlur={() => {
                      renameTerminal(term.id, editing.title)
                      setEditing(null)
                    }}
                    onKeyDown={(event) => {
                      event.stopPropagation()
                      if (event.key === 'Enter') event.currentTarget.blur()
                      if (event.key === 'Escape') setEditing(null)
                    }}
                  />
                ) : (
                  <span className="max-w-32 truncate">{title}</span>
                )}
                <button
                  type="button"
                  aria-label={`关闭 ${title}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    removeTerminal(term.id)
                  }}
                  tabIndex={active ? 0 : -1}
                  className={`flex size-4 items-center justify-center rounded text-muted-foreground hover:bg-raised hover:text-foreground group-hover:opacity-100 group-focus-within:opacity-100 ${active ? 'opacity-100' : 'opacity-0'}`}
                >
                  <X className="size-3" strokeWidth={1.7} />
                </button>
              </div>
            )
          })}
        </div>
        <div className="flex shrink-0 items-center">
          <button
            type="button"
            className={toolbarButton}
            onClick={() => addTerminal(scopeCwd || undefined, undefined, scopeRunnerId)}
            title="新建终端"
            aria-label="新建终端"
          >
            <Plus className="size-4" strokeWidth={1.6} />
          </button>
          {shells.length > 1 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="flex h-6 items-center rounded px-0.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
                  title="选择 Shell"
                  aria-label="选择 Shell"
                >
                  <ChevronDown className="size-3" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="end">
                {shells.map((shell, index) => (
                  <DropdownMenuItem
                    key={shell}
                    onSelect={() => addTerminal(scopeCwd || undefined, shell, scopeRunnerId)}
                    title={shell}
                  >
                    <span>{shellName(shell)}</span>
                    {index === 0 && <span className="ml-auto text-xs text-muted-foreground">默认</span>}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        <div className="min-w-0 flex-1" />
        {!followPane && differentDirectory && !fixedMismatch && (
          <button
            type="button"
            onClick={() => openTerminalFor(focusedCwd, focusedRunnerId)}
            title={`切换至 ${showRunner ? `${runnerName(focusedRunnerId)} · ` : ''}${focusedCwd}`}
            className={`${toolbarButton} max-w-32 bg-secondary/40`}
          >
            <CornerDownRight className="size-3.5 shrink-0" strokeWidth={1.6} />
            <span className="truncate">
              切至 {showRunner ? `${runnerName(focusedRunnerId)} · ` : ''}
              {directoryName(focusedCwd)}
            </span>
          </button>
        )}
        <button
          type="button"
          aria-pressed={followPane}
          aria-label="跟随分屏"
          onClick={() => setFollowPane(!followPane)}
          title={followPane ? '跟随分屏（点击固定）' : '固定终端目录（点击跟随）'}
          className={`${toolbarButton} ${followPane ? 'text-[var(--workbench-focus)]' : ''}`}
        >
          {followPane ? (
            <Link2 className="size-3.5" strokeWidth={1.7} />
          ) : (
            <Pin className="size-3.5" strokeWidth={1.6} />
          )}
          <span>{followPane ? '跟随' : '固定'}</span>
        </button>
        <span className="h-4 w-px shrink-0 bg-border" aria-hidden="true" />
        <button
          type="button"
          onClick={toggleTerminalMaximized}
          title={terminalMaximized ? '还原终端高度' : '最大化终端'}
          aria-label={terminalMaximized ? '还原终端高度' : '最大化终端'}
          className={toolbarButton}
        >
          {terminalMaximized ? (
            <Minimize2 className="size-3.5" strokeWidth={1.5} />
          ) : (
            <Maximize2 className="size-3.5" strokeWidth={1.5} />
          )}
        </button>
        <button
          type="button"
          onClick={() => setTerminalOpen(false)}
          title="收起终端"
          aria-label="收起终端"
          className={toolbarButton}
        >
          <ChevronDown className="size-4" strokeWidth={1.5} />
        </button>
      </div>
      {pickingDirectory && (
        <RunnerScopeContext.Provider value={scopeRunnerId}>
          <DirectoryPickerSheet
            projects={projects}
            initialPath={scopeCwd}
            title="选择终端目录"
            onClose={() => setPickingDirectory(false)}
            onSelect={(cwd) => {
              selectScope({ cwd, runnerId: scopeRunnerId })
              setPickingDirectory(false)
            }}
          />
        </RunnerScopeContext.Provider>
      )}

      {terminalOpen && fixedMismatch && (
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-warning/25 bg-warning/10 px-2.5 py-1.5">
          <p role="status" className="min-w-0 flex-1 text-[11px] text-warning" title={scopeCwd}>
            固定终端在 {runnerName(scopeRunnerId)} · {directoryName(scopeCwd)}，请确认执行目标。
          </p>
          {focusedCwd && (
            <button
              type="button"
              className={`${toolbarButton} text-foreground`}
              onClick={() => openTerminalFor(focusedCwd, focusedRunnerId)}
            >
              切换到当前会话的终端
            </button>
          )}
          <button type="button" className={toolbarButton} onClick={() => setConfirmedFixedContext(fixedContext)}>
            继续使用固定终端
          </button>
        </div>
      )}

      {/* Keep mounted terminals alive so switching tabs preserves PTY state */}
      <div className="relative min-h-0 flex-1">
        {terminalOpen && waitingForFollow && (
          <div role="status" className="flex h-full items-center justify-center text-xs text-muted-foreground">
            {contextPending ? '等待当前会话提供工作目录…' : `正在切换到 ${runnerName(focusedRunnerId)} 的终端…`}
          </div>
        )}
        <Suspense
          fallback={
            <div className="flex h-full items-center justify-center text-xs text-muted-foreground">加载终端…</div>
          }
        >
          {terminals
            .filter(
              (term) =>
                (terminalOpen && !waitingForFollow && term.id === activeTerminalId) || visited.includes(term.id),
            )
            .map((term) => {
              const runnerId = term.runnerId ?? defaultRunnerId
              return (
                <TerminalPane
                  key={JSON.stringify([runnerId, term.id])}
                  id={term.id}
                  runnerId={runnerId}
                  online={runnerInfo.get(runnerId)?.online ?? !runners}
                  active={terminalOpen && !waitingForFollow && term.id === activeTerminalId}
                  inputEnabled={!waitingForFollow && !fixedMismatch}
                  initialCwd={term.cwd || (runnerId === scopeRunnerId ? scopeCwd : undefined)}
                  initialShell={term.shell}
                  onStatusChange={reportStatus}
                />
              )
            })}
        </Suspense>
      </div>
    </section>
  )
}
