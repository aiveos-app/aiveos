import { createContext, useContext } from 'react'
import { createStore, type StoreApi, useStore } from 'zustand'
import type { FileEntry, ProviderId, SessionStatus } from '@aiveos/protocol'
import { filePathKey, matchesFilePath, normalizeFilePath } from './fileLink'
import { runnerId, runnerStorageKey } from './runner'
import { terminalSessionKey } from './terminalSession'
import { scopeLabel, type GitSelection } from './gitReview'
import { workbenchNamespace } from './runtime'

export type WorkbenchTab = { runnerId?: string } & (
  | {
      id: string
      kind: 'chat'
      threadId: string
      title: string
      provider?: ProviderId
      status?: SessionStatus
      cwd?: string
      isBot?: boolean
      botIcon?: string
      viewState?: 'loading' | 'ready' | 'readOnly' | 'error'
    }
  | {
      id: string
      kind: 'file'
      path: string
      title: string
      line?: number
    }
  | {
      id: string
      kind: 'diff'
      path?: string
      directory?: boolean
      git?: GitSelection
      title: string
    }
  | {
      kind: 'preview'
      revision?: number
      title: string
      id: string
      target?: string
      cwd?: string
      threadId?: string
    }
  | {
      id: string
      kind: 'settings'
      title: string
    }
)

export interface TerminalTab {
  id: string
  runnerId?: string
  title: string
  customTitle?: string
  shell?: string
  lastSelected?: number
  /** The shell's launch directory, confirmed by the server once attached. */
  cwd?: string
}

export type SidebarTab = 'agents' | 'files' | 'favorites' | 'git' | 'bots'
export type AgentPanePosition = 'start' | 'end'
export type PaneCount = 1 | 2 | 3 | 4
export const MAX_PANES = 4
type ColumnCount = 3 | 4
type ColumnWidths = Record<ColumnCount, number[]>
interface OpenTabOptions {
  inSecondary?: boolean
  split?: boolean
  targetPane?: number
}

export const SIDEBAR_MIN = 220
export const SIDEBAR_MAX = 420
export const SIDEBAR_DEFAULT = 272

export const TERMINAL_MIN = 150
export const TERMINAL_MAX = 560
export const TERMINAL_DEFAULT = 260

interface TabSelection {
  /** Most recent first. A tab belongs to at most one slot. */
  paneHistory: string[][]
  activeTabId: string | null
  secondaryTabId: string | null
  paneIds: (string | null)[]
  focusedPane: number
}

interface PersistedWorkbench extends TabSelection {
  tabs: WorkbenchTab[]
  splitEnabled: boolean
  splitRatio: number | null
  agentSplitRatio: number | null
  gridColumnRatio: number | null
  gridRowRatio: number | null
  columnWidths: ColumnWidths
  splitDirection: 'auto' | 'horizontal' | 'vertical'
  agentPanePosition: AgentPanePosition
  settingsReturn: TabSelection | null
  sidebarOpen: boolean
  sidebarTab: SidebarTab
  sidebarWidth: number
  explorerFollowSession: boolean
  explorerLocation: { runnerId: string; path: string } | null
  terminalOpen: boolean
  terminalFollowPane: boolean
  terminalFollowPaneExplicit?: true
  terminalHeight: number
  inspectorOpen: boolean
  terminals: TerminalTab[]
  activeTerminalId: string
}

const LEGACY_STORAGE_KEY = 'aiveos.workbench.v1'
const UNIFIED_STORAGE_KEY = 'aiveos.workbench.runners.v1'

function scopedTabId(id: string, scope?: string) {
  return scope ? `runner:${scope}:${id}` : id
}

export const chatTabId = (threadId: string, scope?: string) => scopedTabId(`chat:${threadId}`, scope)
export const fileTabId = (path: string, scope?: string) => scopedTabId(`file:${path}`, scope)
export const diffTabId = (path?: string, scope?: string, range?: string) =>
  scopedTabId(`diff:${range ? range + ':' : ''}${path ?? 'workspace'}`, scope)
export const settingsTabId = (scope?: string) => (scope ? `settings:${scope}` : 'settings')

export function isSettingsTabId(id: string | null) {
  return id === 'settings' || id?.startsWith('settings:') === true
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function normalizeSplitRatio(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? clamp(value, 0, 1) : null
}

function normalizeColumnWidths(value: unknown, count: ColumnCount): number[] {
  const widths =
    Array.isArray(value) &&
    value.length === count &&
    value.every((width) => typeof width === 'number' && Number.isFinite(width) && width >= 0)
      ? value
      : Array<number>(count).fill(1)
  const total = widths.reduce((sum, width) => sum + width, 0)
  return total > 0 && Number.isFinite(total)
    ? widths.map((width) => width / total)
    : Array<number>(count).fill(1 / count)
}

export function resizeColumnWidths(widths: number[], index: number, ratio: number | null): number[] {
  if (index < 0 || index >= widths.length - 1) return widths
  if (ratio === null) return widths.map(() => 1 / widths.length)
  const bounded = normalizeSplitRatio(ratio)
  if (bounded === null) return widths
  const next = [...widths]
  const total = next[index] + next[index + 1]
  next[index] = total * bounded
  next[index + 1] = total - next[index]
  return next
}

function defaultTerminal(scope?: string): TerminalTab {
  return { id: 'term-1', title: '终端 1', runnerId: scope }
}

function defaultState(scope?: string): PersistedWorkbench {
  const first = defaultTerminal(scope)
  return {
    tabs: [],
    activeTabId: null,
    secondaryTabId: null,
    paneIds: [null],
    paneHistory: [[]],
    focusedPane: 0,
    splitEnabled: false,
    splitRatio: null,
    agentSplitRatio: null,
    gridColumnRatio: null,
    gridRowRatio: null,
    columnWidths: { 3: normalizeColumnWidths(null, 3), 4: normalizeColumnWidths(null, 4) },
    splitDirection: 'auto',
    agentPanePosition: 'start',
    settingsReturn: null,
    sidebarOpen: true,
    sidebarTab: 'agents',
    sidebarWidth: SIDEBAR_DEFAULT,
    explorerFollowSession: true,
    explorerLocation: null,
    terminalOpen: false,
    terminalFollowPane: Boolean(scope),
    terminalFollowPaneExplicit: undefined,
    terminalHeight: TERMINAL_DEFAULT,
    inspectorOpen: false,
    terminals: [first],
    activeTerminalId: first.id,
  }
}

function scopePersistedTabs(parsed: Partial<PersistedWorkbench>, scope: string): Partial<PersistedWorkbench> {
  const ids = new Map<string, string>()
  const tabs = Array.isArray(parsed.tabs)
    ? parsed.tabs.map((tab) => {
        if (tab.runnerId) return tab
        const id = tab.kind === 'settings' ? settingsTabId(scope) : scopedTabId(tab.id, scope)
        ids.set(tab.id, id)
        return { ...tab, id, runnerId: scope }
      })
    : []
  const updateId = (id: string | null | undefined) => (id ? (ids.get(id) ?? id) : id)
  const updateSelection = (selection: Partial<TabSelection>) => ({
    ...selection,
    paneHistory: Array.isArray(selection.paneHistory)
      ? selection.paneHistory.map((group) => (Array.isArray(group) ? group.map((id) => ids.get(id) ?? id) : []))
      : undefined,
    activeTabId: updateId(selection.activeTabId),
    secondaryTabId: updateId(selection.secondaryTabId),
    paneIds: Array.isArray(selection.paneIds) ? selection.paneIds.map((id) => updateId(id) ?? null) : undefined,
  })
  return {
    ...parsed,
    ...updateSelection(parsed),
    tabs,
    terminals: Array.isArray(parsed.terminals)
      ? parsed.terminals.map((term) => ({ ...term, runnerId: term.runnerId || scope }))
      : undefined,
    settingsReturn: parsed.settingsReturn ? (updateSelection(parsed.settingsReturn) as TabSelection) : null,
  }
}

function loadPersisted(storageKey: string, scope?: string): PersistedWorkbench {
  const fallback = defaultState(scope)
  try {
    const raw =
      globalThis.localStorage?.getItem(storageKey) ??
      (scope && !workbenchNamespace()
        ? globalThis.localStorage?.getItem(runnerStorageKey(LEGACY_STORAGE_KEY, scope))
        : null)
    if (!raw) return fallback
    const stored = JSON.parse(raw) as Partial<PersistedWorkbench>
    const parsed = scope ? scopePersistedTabs(stored, scope) : stored
    // Older layouts saved the fixed default even if the user never chose it.
    const terminalFollowPaneExplicit =
      parsed.terminalFollowPaneExplicit === true && typeof parsed.terminalFollowPane === 'boolean' ? true : undefined
    const terminals =
      Array.isArray(parsed.terminals) && parsed.terminals.length > 0 ? parsed.terminals : fallback.terminals
    const activeTerminalId = terminals.some((t) => t.id === parsed.activeTerminalId)
      ? (parsed.activeTerminalId as string)
      : terminals[0].id
    const savedTabs = Array.isArray(parsed.tabs) ? parsed.tabs : []
    // Older workbenches could keep a separate settings tab for each runner.
    const settings =
      savedTabs.find((tab) => tab.kind === 'settings' && tab.id === parsed.activeTabId) ??
      savedTabs.find((tab) => tab.kind === 'settings')
    const tabs = savedTabs.filter((tab) => tab.kind !== 'settings' || tab === settings)
    const active =
      tabs.find((tab) => tab.id === parsed.activeTabId) ?? (Array.isArray(parsed.paneIds) ? undefined : tabs[0])
    const secondaryTabId = parsed.splitEnabled
      ? (tabs.find((tab) => tab.id === parsed.secondaryTabId && tab.id !== active?.id && tab.kind !== 'settings')?.id ??
        null)
      : null
    const restored = restoreSelection(tabs, parsed, active?.id)
    const selection = Array.isArray(parsed.paneIds)
      ? restored
      : orderMixed(tabs, restored.paneIds, restored.focusedPane, parsed.agentPanePosition ?? 'start')
    const settingsReturn =
      active?.kind === 'settings' ? restoreSelection(tabs, parsed.settingsReturn, secondaryTabId) : null
    return {
      tabs,
      ...(active?.kind === 'settings' ? tabSelection([active.id], 0) : selection),
      splitRatio: normalizeSplitRatio(parsed.splitRatio),
      agentSplitRatio: normalizeSplitRatio(parsed.agentSplitRatio),
      gridColumnRatio: normalizeSplitRatio(parsed.gridColumnRatio),
      gridRowRatio: normalizeSplitRatio(parsed.gridRowRatio),
      columnWidths: {
        3: normalizeColumnWidths(parsed.columnWidths?.[3], 3),
        4: normalizeColumnWidths(parsed.columnWidths?.[4], 4),
      },
      splitDirection:
        parsed.splitDirection === 'horizontal' || parsed.splitDirection === 'vertical' ? parsed.splitDirection : 'auto',
      agentPanePosition: parsed.agentPanePosition === 'end' ? 'end' : 'start',
      settingsReturn,
      sidebarOpen: parsed.sidebarOpen ?? true,
      sidebarTab:
        parsed.sidebarTab === 'git' ||
        parsed.sidebarTab === 'files' ||
        parsed.sidebarTab === 'favorites' ||
        parsed.sidebarTab === 'bots'
          ? parsed.sidebarTab
          : 'agents',
      sidebarWidth: clamp(parsed.sidebarWidth ?? SIDEBAR_DEFAULT, SIDEBAR_MIN, SIDEBAR_MAX),
      explorerFollowSession: parsed.explorerFollowSession !== false,
      explorerLocation:
        typeof parsed.explorerLocation?.runnerId === 'string' && typeof parsed.explorerLocation?.path === 'string'
          ? parsed.explorerLocation
          : null,
      terminalOpen: Boolean(parsed.terminalOpen),
      terminalFollowPane:
        scope && !terminalFollowPaneExplicit ? fallback.terminalFollowPane : Boolean(parsed.terminalFollowPane),
      terminalFollowPaneExplicit,
      terminalHeight: clamp(parsed.terminalHeight ?? TERMINAL_DEFAULT, TERMINAL_MIN, TERMINAL_MAX),
      inspectorOpen: Boolean(parsed.inspectorOpen),
      terminals,
      activeTerminalId,
    }
  } catch {
    return fallback
  }
}

const PERSIST_DEBOUNCE_MS = 250
const pendingSaves = new Map<string, PersistedWorkbench>()
let persistTimer: ReturnType<typeof setTimeout> | null = null
let unloadBound = false

function writePersisted(storageKey: string, state: PersistedWorkbench): void {
  try {
    globalThis.localStorage?.setItem(storageKey, JSON.stringify(state))
  } catch {
    // Storage quota or private mode failures should never break the workbench.
  }
}

export function flushWorkbenchPersistence(): void {
  if (persistTimer !== null) {
    clearTimeout(persistTimer)
    persistTimer = null
  }
  if (pendingSaves.size === 0) return
  for (const [key, state] of pendingSaves) {
    writePersisted(key, state)
  }
  pendingSaves.clear()
}

function bindPersistenceFlush(): void {
  if (unloadBound || typeof window === 'undefined') return
  unloadBound = true
  window.addEventListener('pagehide', flushWorkbenchPersistence)
  window.addEventListener('beforeunload', flushWorkbenchPersistence)
}

function savePersisted(storageKey: string, state: PersistedWorkbench, immediate = false): void {
  // Keep synchronous writes under Vitest so persistence tests remain deterministic.
  if (immediate || import.meta.env.VITEST) {
    pendingSaves.delete(storageKey)
    writePersisted(storageKey, state)
    return
  }
  bindPersistenceFlush()
  pendingSaves.set(storageKey, state)
  if (persistTimer !== null) clearTimeout(persistTimer)
  persistTimer = setTimeout(flushWorkbenchPersistence, PERSIST_DEBOUNCE_MS)
}

function pickPersisted(s: WorkbenchState): PersistedWorkbench {
  return {
    // Do not persist preview URLs or auto-open services on restore.
    tabs: s.tabs.map((tab) => (tab.kind === 'preview' ? { ...tab, target: undefined, title: '应用预览' } : tab)),
    activeTabId: s.activeTabId,
    secondaryTabId: s.secondaryTabId,
    paneIds: s.paneIds,
    paneHistory: s.paneHistory,
    focusedPane: s.focusedPane,
    splitEnabled: s.splitEnabled,
    splitRatio: s.splitRatio,
    agentSplitRatio: s.agentSplitRatio,
    gridColumnRatio: s.gridColumnRatio,
    gridRowRatio: s.gridRowRatio,
    columnWidths: s.columnWidths,
    splitDirection: s.splitDirection,
    agentPanePosition: s.agentPanePosition,
    settingsReturn: s.settingsReturn,
    sidebarOpen: s.sidebarOpen,
    sidebarTab: s.sidebarTab,
    sidebarWidth: s.sidebarWidth,
    explorerFollowSession: s.explorerFollowSession,
    explorerLocation: s.explorerLocation,
    terminalOpen: s.terminalOpen,
    terminalFollowPane: s.terminalFollowPane,
    terminalFollowPaneExplicit: s.terminalFollowPaneExplicit,
    terminalHeight: s.terminalHeight,
    inspectorOpen: s.inspectorOpen,
    terminals: s.terminals,
    activeTerminalId: s.activeTerminalId,
  }
}

export interface WorkbenchState extends PersistedWorkbench {
  terminalMaximized: boolean
  commandPaletteOpen: boolean

  openChatTab: (
    chat: {
      threadId: string
      title?: string
      provider?: ProviderId
      status?: SessionStatus
      cwd?: string
      isBot?: boolean
      botIcon?: string
      runnerId?: string
    },
    opts?: OpenTabOptions,
  ) => void
  openFileTab: (file: { path: string; title?: string; line?: number; runnerId?: string }, opts?: OpenTabOptions) => void
  updatePreview: (id: string, target: string) => void
  openPreviewTab: (
    preview: { runnerId?: string; target?: string; cwd?: string; threadId?: string },
    opts?: OpenTabOptions,
  ) => void
  openDiffTab: (
    diff?: { git?: GitSelection; path?: string; title?: string; directory?: boolean; runnerId?: string },
    opts?: OpenTabOptions,
  ) => void
  openSettingsTab: (runnerId?: string) => void
  switchSettingsRunner: (runnerId: string) => void
  removeRunnerSettings: (runnerId: string, fallbackRunnerId: string) => void
  updateChatTabMeta: (
    threadId: string,
    meta: {
      title?: string
      provider?: ProviderId
      status?: SessionStatus
      cwd?: string
      isBot?: boolean
      botIcon?: string
      viewState?: 'loading' | 'ready' | 'readOnly' | 'error'
    },
    runnerId?: string,
  ) => void
  closeTab: (id: string) => void
  closeTabs: (ids: string[]) => void
  closeChatTab: (threadId: string, runnerId?: string) => void
  closeAllTabs: (id: string) => void
  fileChanged: (path: string, replacement?: FileEntry, runnerId?: string, includeDescendants?: boolean) => void
  setActiveTab: (id: string) => void
  focusPane: (index: number) => void
  showTabInPane: (index: number, id: string) => void
  closePane: (index: number) => void
  splitTab: (id: string) => void
  setPaneCount: (count: PaneCount, direction?: 'auto' | 'horizontal' | 'vertical') => void
  toggleSplit: () => void
  setSplitRatio: (ratio: number | null, mixed?: boolean) => void
  setGridRatio: (axis: 'column' | 'row', ratio: number | null) => void
  setColumnRatio: (count: ColumnCount, index: number, ratio: number | null) => void
  setAgentPanePosition: (position: AgentPanePosition) => void

  toggleSidebar: () => void
  setSidebarOpen: (open: boolean) => void
  setSidebarTab: (tab: SidebarTab) => void
  setSidebarWidth: (width: number) => void
  setExplorerLocation: (followSession: boolean, runnerId: string, path: string) => void

  toggleTerminal: () => void
  setTerminalOpen: (open: boolean) => void
  setTerminalHeight: (height: number) => void
  toggleTerminalMaximized: () => void
  addTerminal: (cwd?: string, shell?: string, runnerId?: string) => void
  renameTerminal: (id: string, title: string) => void
  openTerminalFor: (cwd: string, runnerId?: string) => void
  updateTerminalCwd: (id: string, cwd: string) => void
  setTerminalFollowPane: (follow: boolean) => void
  closeTerminal: (id: string) => void
  setActiveTerminal: (id: string) => void

  toggleInspector: () => void
  setInspectorOpen: (open: boolean) => void

  setCommandPaletteOpen: (open: boolean) => void
  resetWorkbench: () => void
}

function tabSelection(paneIds: (string | null)[], focusedPane: number, history: string[][] = []) {
  const assigned = new Set(paneIds)
  const paneHistory = paneIds.map((id, index) => {
    const group = id ? [id] : []
    for (const previous of history[index] ?? []) {
      if (!assigned.has(previous)) {
        group.push(previous)
        assigned.add(previous)
      }
    }
    return group
  })
  const activeTabId = paneIds[focusedPane] ?? null
  const secondaryTabId = paneIds.find((id, index) => id && index !== focusedPane) ?? null
  return { paneHistory, paneIds, focusedPane, activeTabId, secondaryTabId, splitEnabled: paneIds.length > 1 }
}

function samePane(a: WorkbenchTab, b: WorkbenchTab): boolean {
  return (a.kind === 'chat') === (b.kind === 'chat')
}

function restoreSelection(tabs: WorkbenchTab[], selection?: Partial<TabSelection> | null, fallbackId?: string | null) {
  const workspaceTabs = tabs.filter((tab) => tab.kind !== 'settings')
  const valid = new Set(workspaceTabs.map((tab) => tab.id))
  const seen = new Set<string>()
  const raw =
    Array.isArray(selection?.paneIds) && selection.paneIds.length
      ? selection.paneIds.slice(0, MAX_PANES)
      : [selection?.activeTabId ?? fallbackId ?? null, selection?.secondaryTabId].filter(Boolean)
  const panes = raw.map((id) => {
    if (typeof id !== 'string' || !valid.has(id) || seen.has(id)) return null
    seen.add(id)
    return id
  })
  if (!panes.length) panes.push(workspaceTabs.at(-1)?.id ?? null)
  if (!Array.isArray(selection?.paneIds) && !panes.some(Boolean) && workspaceTabs.length)
    panes[0] = workspaceTabs.at(-1)?.id ?? null
  const focused =
    typeof selection?.focusedPane === 'number' && Number.isInteger(selection.focusedPane)
      ? clamp(selection.focusedPane, 0, panes.length - 1)
      : 0
  const history = panes.map((_, index) => {
    const group = selection?.paneHistory?.[index]
    return Array.isArray(group) ? group.filter((id) => valid.has(id)) : []
  })
  return tabSelection(panes, focused, history)
}

function orderMixed(
  tabs: WorkbenchTab[],
  panes: (string | null)[],
  focused: number,
  position: AgentPanePosition,
  history: string[][] = [],
) {
  if (panes.length === 2 && panes.every(Boolean)) {
    const first = tabs.find((tab) => tab.id === panes[0])
    const second = tabs.find((tab) => tab.id === panes[1])
    if (first && second && !samePane(first, second) && (first.kind === 'chat') !== (position === 'start')) {
      return tabSelection([panes[1], panes[0]], 1 - focused, [...history].reverse())
    }
  }
  return tabSelection(panes, focused, history)
}

function selectTab(state: WorkbenchState, tab: WorkbenchTab, opts?: OpenTabOptions): Partial<WorkbenchState> {
  if (tab.kind === 'settings') {
    return {
      ...tabSelection([tab.id], 0),
      settingsReturn: isSettingsTabId(state.activeTabId) ? state.settingsReturn : restoreSelection(state.tabs, state),
    }
  }
  const current = isSettingsTabId(state.activeTabId) ? (state.settingsReturn ?? restoreSelection(state.tabs)) : state
  const panes = [...current.paneIds]
  const focused = current.focusedPane
  const existing = panes.indexOf(tab.id)
  const history = current.paneHistory
  if (existing >= 0) return { ...tabSelection(panes, existing, history), settingsReturn: null }
  if (opts?.targetPane !== undefined && panes[opts.targetPane] !== undefined) {
    panes[opts.targetPane] = tab.id
    return { ...tabSelection(panes, opts.targetPane, history), settingsReturn: null }
  }
  const active = state.tabs.find((candidate) => candidate.id === panes[focused])
  const owner = history.findIndex((group) => group.includes(tab.id))
  const matching = panes.findIndex((id, index) => {
    const candidate = state.tabs.find((item) => item.id === id)
    return index !== focused && candidate && samePane(candidate, tab)
  })
  const empty = panes.indexOf(null)
  let target = focused
  if (opts?.split) {
    if (empty >= 0) target = empty
    else if (panes.length < MAX_PANES) target = panes.length
    else return {}
  } else if (!active) target = focused
  else if (owner >= 0) target = owner
  else if (opts?.inSecondary) {
    if (matching >= 0) target = matching
    else if (empty >= 0) target = empty
    else if (panes.length === 1) target = 1
    else if (!samePane(active, tab)) target = (focused + 1) % panes.length
  } else if (!samePane(active, tab)) {
    target = matching >= 0 ? matching : empty >= 0 ? empty : panes.length === 1 ? 1 : focused
  }
  panes[target] = tab.id
  const nextFocus = opts?.inSecondary && !opts.split && active ? focused : target
  // Apply the preferred side only when creating an automatic pair.
  if (current.paneIds.length === 1 && panes.length === 2 && !opts?.split) {
    return {
      ...orderMixed([...state.tabs, tab], panes, nextFocus, state.agentPanePosition, history),
      settingsReturn: null,
    }
  }
  return { ...tabSelection(panes, nextFocus, history), settingsReturn: null }
}

function openOrFocusTab(state: WorkbenchState, tab: WorkbenchTab, opts?: OpenTabOptions): Partial<WorkbenchState> {
  const exists = state.tabs.some((t) => t.id === tab.id)
  const tabs = exists ? state.tabs.map((t) => (t.id === tab.id ? { ...t, ...tab } : t)) : [...state.tabs, tab]
  return { tabs, ...selectTab(state, tab, opts) }
}

function settingsTab(scope?: string): WorkbenchTab {
  return { id: settingsTabId(scope), kind: 'settings', runnerId: scope, title: '设置' }
}

function showSettings(state: WorkbenchState, target: WorkbenchTab): Partial<WorkbenchState> {
  if (state.activeTabId === target.id) return {}
  const tabs = state.tabs.some((tab) => tab.kind === 'settings')
    ? state.tabs.map((tab) => (tab.kind === 'settings' ? target : tab))
    : [...state.tabs, target]
  return { tabs, ...selectTab(state, target) }
}

function selectionAfterClose(tabs: WorkbenchTab[], current: TabSelection) {
  const available = new Set(tabs.map((tab) => tab.id))
  const history = current.paneHistory.map((group) => group.filter((id) => available.has(id)))
  const panes = current.paneIds.map((id, index) => (id && !available.has(id) ? (history[index][0] ?? null) : id))
  // Single-pane mode exposes all tabs, including those from a collapsed group.
  if (panes.length === 1 && !panes[0] && current.paneIds[0]) {
    panes[0] = tabs.findLast((tab) => tab.kind !== 'settings')?.id ?? null
  }
  return tabSelection(panes, current.focusedPane, history)
}

function removeTabs(state: WorkbenchState, ids: string[]): Partial<WorkbenchState> {
  const closedIds = new Set(ids)
  const tabs = state.tabs.filter((tab) => !closedIds.has(tab.id))
  if (tabs.length === state.tabs.length) return {}
  if (isSettingsTabId(state.activeTabId)) {
    const previous = state.settingsReturn && selectionAfterClose(tabs, state.settingsReturn)
    if (state.activeTabId && closedIds.has(state.activeTabId)) {
      const nextSettings = tabs.length === 1 && tabs[0].kind === 'settings' ? tabs[0] : undefined
      return {
        tabs,
        ...(nextSettings ? tabSelection([nextSettings.id], 0) : restoreSelection(tabs, previous)),
        settingsReturn: null,
      }
    }
    return { tabs, settingsReturn: previous }
  }
  return { tabs, ...selectionAfterClose(tabs, state) }
}

function resizePanes(state: WorkbenchState, count: PaneCount) {
  if (isSettingsTabId(state.activeTabId)) return {}
  const panes = [...state.paneIds]
  const history = [...state.paneHistory]
  let focused = state.focusedPane
  if (count < panes.length) {
    const active = panes[focused]
    panes.length = count
    if (focused >= count) {
      if (active) {
        history[count - 1] = history[focused]
        panes[count - 1] = active
      }
      focused = count - 1
    }
  } else {
    while (panes.length < count) {
      const next = state.tabs.findLast((tab) => tab.kind !== 'settings' && !panes.includes(tab.id))
      panes.push(next?.id ?? null)
    }
  }
  return tabSelection(panes, focused, history)
}

function createTerminal(state: WorkbenchState, cwd?: string, shell?: string, scope?: string): Partial<WorkbenchState> {
  const nextNum =
    state.terminals.reduce((max, term) => {
      const match = term.id.match(/^term-(\d+)$/)
      return match ? Math.max(max, Number(match[1])) : max
    }, 0) + 1
  const created: TerminalTab = {
    id: `term-${nextNum}`,
    title: `终端 ${nextNum}`,
    runnerId: scope,
    cwd,
    shell,
    lastSelected: Math.max(0, ...state.terminals.map((term) => term.lastSelected ?? 0)) + 1,
  }
  // A closed tab's ID may be reused; it must never attach its predecessor's shell.
  try {
    globalThis.sessionStorage?.removeItem(terminalSessionKey(scope ?? runnerId, created.id))
  } catch {
    // Storage may be unavailable.
  }
  return { terminals: [...state.terminals, created], activeTerminalId: created.id, terminalOpen: true }
}

function activateTerminal(state: WorkbenchState, id: string): Partial<WorkbenchState> {
  if (!state.terminals.some((term) => term.id === id)) return {}
  if (state.activeTerminalId === id) return { terminalOpen: true }
  const lastSelected = Math.max(0, ...state.terminals.map((term) => term.lastSelected ?? 0)) + 1
  return {
    activeTerminalId: id,
    terminalOpen: true,
    terminals: state.terminals.map((term) => (term.id === id ? { ...term, lastSelected } : term)),
  }
}

function initializeWorkbench(
  set: StoreApi<WorkbenchState>['setState'],
  storageKey: string,
  defaultRunnerId?: string,
): WorkbenchState {
  const scopeFor = (scope?: string) =>
    defaultRunnerId ? scope || defaultRunnerId : scope === runnerId ? undefined : scope
  const initial = loadPersisted(storageKey, defaultRunnerId)

  const commit = (updater: (state: WorkbenchState) => Partial<WorkbenchState>) => {
    set((state) => {
      const patch = updater(state)
      if (!Object.keys(patch).length) return state
      const next = { ...state, ...patch }
      savePersisted(storageKey, pickPersisted(next))
      return patch
    })
  }

  const openSettingsTab = (requested?: string) =>
    commit((state) => showSettings(state, settingsTab(scopeFor(requested))))

  return {
    ...initial,
    terminalMaximized: false,
    commandPaletteOpen: false,

    openChatTab: ({ threadId, title, provider, status, cwd, isBot, botIcon, runnerId: requested }, opts) =>
      commit((state) => {
        const scope = scopeFor(requested)
        const id = chatTabId(threadId, scope)
        const existing = state.tabs.find((t) => t.id === id)
        const resolvedTitle = title || (existing?.kind === 'chat' ? existing.title : '对话')
        const resolvedCwd = cwd ?? (existing?.kind === 'chat' ? existing.cwd : undefined)
        const resolvedIsBot =
          isBot ??
          (existing?.kind === 'chat' ? existing.isBot : undefined) ??
          /[\\/]bot-workspaces[\\/]/.test(resolvedCwd ?? '')
        const resolvedBotIcon = botIcon ?? (existing?.kind === 'chat' ? existing.botIcon : undefined)
        return openOrFocusTab(
          state,
          {
            id,
            kind: 'chat',
            runnerId: scope,
            threadId,
            title: resolvedTitle,
            provider: provider ?? (existing?.kind === 'chat' ? existing.provider : undefined),
            status: status ?? (existing?.kind === 'chat' ? existing.status : undefined),
            cwd: resolvedCwd,
            ...(resolvedIsBot ? { isBot: true } : {}),
            ...(resolvedBotIcon ? { botIcon: resolvedBotIcon } : {}),
            viewState: existing?.kind === 'chat' ? existing.viewState : undefined,
          },
          opts,
        )
      }),

    openFileTab: ({ path, title, line, runnerId: requested }, opts) =>
      commit((state) => {
        const scope = scopeFor(requested)
        const id = fileTabId(path, scope)
        const name = title || path.split(/[\\/]/).filter(Boolean).pop() || path
        return openOrFocusTab(state, { id, kind: 'file', runnerId: scope, path, title: name, line }, opts)
      }),

    updatePreview: (id, target) =>
      commit((state) => ({
        tabs: state.tabs.map((tab) =>
          tab.id === id && tab.kind === 'preview' ? { ...tab, target, title: '预览 · ' + target.split('/')[0] } : tab,
        ),
      })),
    openPreviewTab: ({ runnerId: requested, target, cwd, threadId }, opts) =>
      commit((state) => {
        const scope = scopeFor(requested)
        const id = scopedTabId('preview:' + (threadId ?? cwd ?? ''), scope)
        const existing = state.tabs.find((t) => t.id === id)
        if (!target && existing?.kind === 'preview') return openOrFocusTab(state, existing, opts)
        return openOrFocusTab(
          state,
          {
            kind: 'preview',
            id,
            revision: (existing?.kind === 'preview' ? (existing.revision ?? 0) : 0) + 1,
            title: target ? '预览 · ' + target.split('/')[0] : '应用预览',
            runnerId: scope,
            target,
            cwd,
            threadId,
          },
          opts,
        )
      }),
    openDiffTab: (diff, opts) =>
      commit((state) => {
        const path = diff?.path
        const scope = scopeFor(diff?.runnerId)
        const id = diffTabId(path, scope, diff?.git?.range)
        const title =
          diff?.title ||
          (diff?.git
            ? scopeLabel(diff.git.range) + ' · ' + (path?.split(/[\\/]/).pop() || 'Git')
            : path
              ? `改动 · ${path.split(/[\\/]/).pop()}`
              : '工作区改动')
        const existing = state.tabs.find((tab) => tab.id === id)
        const directory = diff?.directory ?? (existing?.kind === 'diff' ? existing.directory : undefined)
        return openOrFocusTab(
          state,
          { id, kind: 'diff', runnerId: scope, path, title, directory, git: diff?.git },
          opts,
        )
      }),

    openSettingsTab,
    switchSettingsRunner: openSettingsTab,

    removeRunnerSettings: (requested, fallback) =>
      commit((state) => {
        const id = settingsTabId(scopeFor(requested))
        if (!state.tabs.some((tab) => tab.id === id)) return {}

        const target = settingsTab(scopeFor(fallback))
        if (state.activeTabId === id && target.id !== id) return showSettings(state, target)

        const tabs = state.tabs.filter((tab) => tab.id !== id)
        return state.activeTabId === id
          ? { tabs, ...restoreSelection(tabs, state.settingsReturn), settingsReturn: null }
          : { tabs }
      }),

    updateChatTabMeta: (threadId, meta, requested) =>
      commit((state) => {
        const id = chatTabId(threadId, scopeFor(requested))
        let changed = false
        const tabs = state.tabs.map((tab) => {
          if (tab.id !== id || tab.kind !== 'chat') return tab
          const nextTitle = meta.title ?? tab.title
          const nextProvider = meta.provider ?? tab.provider
          const nextStatus = meta.status ?? tab.status
          const nextCwd = meta.cwd ?? tab.cwd
          const nextIsBot = meta.isBot ?? tab.isBot
          const nextBotIcon = meta.botIcon !== undefined ? meta.botIcon || undefined : tab.botIcon
          const nextViewState = meta.viewState ?? tab.viewState
          if (
            nextTitle === tab.title &&
            nextProvider === tab.provider &&
            nextStatus === tab.status &&
            nextCwd === tab.cwd &&
            nextIsBot === tab.isBot &&
            nextBotIcon === tab.botIcon &&
            nextViewState === tab.viewState
          )
            return tab
          changed = true
          return {
            ...tab,
            title: nextTitle,
            provider: nextProvider,
            status: nextStatus,
            cwd: nextCwd,
            ...(nextIsBot ? { isBot: true } : {}),
            botIcon: nextBotIcon,
            viewState: nextViewState,
          }
        })
        return changed ? { tabs } : {}
      }),

    closeTab: (id) => commit((state) => removeTabs(state, [id])),
    closeTabs: (ids) => commit((state) => removeTabs(state, ids)),
    closeChatTab: (threadId, requested) =>
      commit((state) => removeTabs(state, [chatTabId(threadId, scopeFor(requested))])),

    fileChanged: (filePath, replacement, requested, includeDescendants = false) =>
      commit((state) => {
        const scope = scopeFor(requested)
        const matching = state.tabs.filter(
          (tab) =>
            tab.runnerId === scope &&
            (tab.kind === 'file' || tab.kind === 'diff') &&
            tab.path &&
            matchesFilePath(tab.path, filePath, includeDescendants),
        )
        if (!matching.length) return {}
        const ids = new Set(matching.map((tab) => tab.id))
        if (!replacement) return removeTabs(state, [...ids])
        const base = normalizeFilePath(filePath.replace(/\\/g, '/'))
        const windows = replacement.path.includes('\\')
        const mapping = new Map<string, string>()
        const tabs = state.tabs.map((tab) => {
          if (!ids.has(tab.id) || (tab.kind !== 'file' && tab.kind !== 'diff') || !tab.path) return tab
          const exact = matchesFilePath(tab.path, filePath)
          const suffix = normalizeFilePath(tab.path.replace(/\\/g, '/')).slice(base.length)
          const path = exact ? replacement.path : replacement.path + (windows ? suffix.replace(/\//g, '\\') : suffix)
          if (tab.kind === 'diff' && tab.git && !matchesFilePath(path, tab.git.repo, true)) return tab
          const id = tab.kind === 'file' ? fileTabId(path, scope) : diffTabId(path, scope, tab.git?.range)
          mapping.set(tab.id, id)
          return {
            ...tab,
            id,
            path,
            ...(tab.kind === 'diff' && tab.git?.relative
              ? { git: { ...tab.git, relative: path.replace(/\\/g, '/').slice(tab.git.repo.length + 1) } }
              : {}),
            title: exact
              ? tab.kind === 'file'
                ? replacement.name
                : (tab.git ? scopeLabel(tab.git.range) : '改动') + ' · ' + replacement.name
              : tab.title,
          }
        })
        const uniqueTabs = [...new Map(tabs.map((tab) => [tab.id, tab])).values()]
        const replaceSelection = (selection: TabSelection) => {
          const seen = new Set<string>()
          const panes = selection.paneIds.map((id) => {
            if (!id) return null
            const next = mapping.get(id) ?? id
            if (seen.has(next)) return null
            seen.add(next)
            return next
          })
          return tabSelection(
            panes,
            selection.focusedPane,
            selection.paneHistory.map((group) => group.map((id) => mapping.get(id) ?? id)),
          )
        }
        return {
          tabs: uniqueTabs,
          ...replaceSelection(state),
          settingsReturn: state.settingsReturn && replaceSelection(state.settingsReturn),
        }
      }),

    closeAllTabs: (id) =>
      commit((state) => {
        const target = state.tabs.find((tab) => tab.id === id)
        if (!target || target.kind === 'settings') return {}
        const tabs = state.tabs.filter((tab) => tab.kind === 'settings' || !samePane(target, tab))
        if (isSettingsTabId(state.activeTabId)) {
          return {
            tabs,
            settingsReturn: state.settingsReturn && selectionAfterClose(tabs, state.settingsReturn),
          }
        }
        return {
          tabs,
          ...selectionAfterClose(tabs, state),
          settingsReturn: null,
        }
      }),

    setActiveTab: (id) =>
      commit((state) => {
        if (id === state.activeTabId) return {}
        const tab = state.tabs.find((candidate) => candidate.id === id)
        return tab ? selectTab(state, tab) : {}
      }),

    focusPane: (index) =>
      commit((state) => {
        if (index === state.focusedPane || index < 0 || index >= state.paneIds.length) return {}
        return tabSelection(state.paneIds, index, state.paneHistory)
      }),

    showTabInPane: (index, id) =>
      commit((state) => {
        if (isSettingsTabId(state.activeTabId) || index < 0 || index >= state.paneIds.length) return {}
        const tab = state.tabs.find((item) => item.id === id && item.kind !== 'settings')
        return tab ? selectTab(state, tab, { targetPane: index }) : {}
      }),

    closePane: (index) =>
      commit((state) => {
        if (state.paneIds.length <= 1 || index < 0 || index >= state.paneIds.length) return {}
        const panes = state.paneIds.filter((_, slot) => slot !== index)
        return tabSelection(
          panes,
          Math.min(state.focusedPane > index ? state.focusedPane - 1 : state.focusedPane, panes.length - 1),
          state.paneHistory.filter((_, slot) => slot !== index),
        )
      }),

    splitTab: (id) =>
      commit((state) => {
        const tab = state.tabs.find((item) => item.id === id && item.kind !== 'settings')
        return tab && (state.paneIds.length < MAX_PANES || state.paneIds.includes(null))
          ? selectTab(state, tab, { split: true })
          : {}
      }),

    setPaneCount: (count, direction = 'auto') =>
      commit((state) => ({
        ...resizePanes(state, count),
        splitDirection: direction,
      })),

    toggleSplit: () =>
      commit((state) => resizePanes(state, Math.min(MAX_PANES, state.paneIds.length + 1) as PaneCount)),

    setSplitRatio: (ratio, mixed) => {
      const value = normalizeSplitRatio(ratio)
      commit(() => (mixed ? { agentSplitRatio: value } : { splitRatio: value }))
    },
    setGridRatio: (axis, ratio) =>
      commit(() =>
        axis === 'column'
          ? { gridColumnRatio: normalizeSplitRatio(ratio) }
          : { gridRowRatio: normalizeSplitRatio(ratio) },
      ),
    setColumnRatio: (count, index, ratio) =>
      commit((state) => ({
        columnWidths: { ...state.columnWidths, [count]: resizeColumnWidths(state.columnWidths[count], index, ratio) },
      })),
    setAgentPanePosition: (position) =>
      commit((state) => {
        if (isSettingsTabId(state.activeTabId) && state.settingsReturn) {
          const { paneIds, focusedPane } = state.settingsReturn
          return {
            settingsReturn: orderMixed(state.tabs, paneIds, focusedPane, position, state.settingsReturn.paneHistory),
            agentPanePosition: position,
          }
        }
        return {
          ...orderMixed(state.tabs, state.paneIds, state.focusedPane, position, state.paneHistory),
          agentPanePosition: position,
        }
      }),

    toggleSidebar: () => commit((state) => ({ sidebarOpen: !state.sidebarOpen })),
    setSidebarOpen: (open) => commit(() => ({ sidebarOpen: open })),
    setSidebarTab: (tab) => commit(() => ({ sidebarTab: tab, sidebarOpen: true })),
    setSidebarWidth: (width) => commit(() => ({ sidebarWidth: clamp(width, SIDEBAR_MIN, SIDEBAR_MAX) })),
    setExplorerLocation: (followSession, runnerId, path) =>
      commit((state) =>
        state.explorerFollowSession === followSession &&
        state.explorerLocation?.runnerId === runnerId &&
        state.explorerLocation.path === path
          ? {}
          : { explorerFollowSession: followSession, explorerLocation: { runnerId, path } },
      ),

    toggleTerminal: () => commit((state) => ({ terminalOpen: !state.terminalOpen })),
    setTerminalOpen: (open) => commit(() => ({ terminalOpen: open })),
    setTerminalHeight: (height) => commit(() => ({ terminalHeight: clamp(height, TERMINAL_MIN, TERMINAL_MAX) })),
    toggleTerminalMaximized: () => set((state) => ({ terminalMaximized: !state.terminalMaximized })),

    setTerminalFollowPane: (follow) => commit(() => ({ terminalFollowPane: follow, terminalFollowPaneExplicit: true })),
    addTerminal: (cwd, shell, requested) => commit((state) => createTerminal(state, cwd, shell, scopeFor(requested))),
    renameTerminal: (id, title) =>
      commit((state) => ({
        terminals: state.terminals.map((term) =>
          term.id === id ? { ...term, customTitle: title.trim() || undefined } : term,
        ),
      })),
    openTerminalFor: (cwd, requested) =>
      commit((state) => {
        const scope = scopeFor(requested)
        const key = filePathKey(cwd)
        const candidates = state.terminals.filter(
          (term) => term.runnerId === scope && term.cwd && filePathKey(term.cwd) === key,
        )
        const current = candidates.find((term) => term.id === state.activeTerminalId)
        const existing = current ?? candidates.sort((a, b) => (b.lastSelected ?? 0) - (a.lastSelected ?? 0))[0]
        return existing ? activateTerminal(state, existing.id) : createTerminal(state, cwd, undefined, scope)
      }),
    updateTerminalCwd: (id, cwd) =>
      commit((state) => {
        const terminal = state.terminals.find((term) => term.id === id)
        if (!terminal || terminal.cwd === cwd) return {}
        return { terminals: state.terminals.map((term) => (term.id === id ? { ...term, cwd } : term)) }
      }),

    closeTerminal: (id) =>
      commit((state) => {
        if (state.terminals.length <= 1) {
          return { terminalOpen: false }
        }
        const index = state.terminals.findIndex((t) => t.id === id)
        if (index === -1) return {}
        const terminals = state.terminals.filter((t) => t.id !== id)
        const closing = state.terminals[index]
        const key = filePathKey(closing.cwd ?? '')
        const sameScope = terminals
          .filter((term) => term.runnerId === closing.runnerId && filePathKey(term.cwd ?? '') === key)
          .sort((a, b) => (b.lastSelected ?? 0) - (a.lastSelected ?? 0))
        const activeTerminalId =
          state.activeTerminalId === id
            ? (sameScope[0] ?? terminals[Math.min(index, terminals.length - 1)]).id
            : state.activeTerminalId
        return { terminals, activeTerminalId }
      }),

    setActiveTerminal: (id) => commit((state) => activateTerminal(state, id)),

    toggleInspector: () => commit((state) => ({ inspectorOpen: !state.inspectorOpen })),
    setInspectorOpen: (open) => commit(() => ({ inspectorOpen: open })),

    setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
    resetWorkbench: () => {
      const fresh = defaultState(defaultRunnerId)
      savePersisted(storageKey, fresh, true)
      set({ ...fresh, terminalMaximized: false, commandPaletteOpen: false })
    },
  }
}

export function createWorkbenchStore(defaultRunnerId?: string) {
  const base = defaultRunnerId ? UNIFIED_STORAGE_KEY : runnerStorageKey(LEGACY_STORAGE_KEY)
  const namespace = workbenchNamespace()
  const storageKey = namespace ? `${base}.${namespace}` : base
  return createStore<WorkbenchState>((set) => initializeWorkbench(set, storageKey, defaultRunnerId))
}

const legacyStore = createWorkbenchStore()
const unifiedStores = new Map<string, ReturnType<typeof createWorkbenchStore>>()

export function getUnifiedWorkbenchStore(defaultRunnerId: string) {
  const key = `${workbenchNamespace()}:${defaultRunnerId}`
  let store = unifiedStores.get(key)
  if (!store) {
    store = createWorkbenchStore(defaultRunnerId)
    unifiedStores.set(key, store)
  }
  return store
}

export const WorkbenchStoreContext = createContext(legacyStore)

export function useWorkbenchStoreApi() {
  return useContext(WorkbenchStoreContext)
}

function useWorkbenchState<T>(selector: (state: WorkbenchState) => T) {
  return useStore(useWorkbenchStoreApi(), selector)
}

export const useWorkbenchStore = Object.assign(useWorkbenchState, legacyStore)
