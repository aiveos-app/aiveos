import { runnerStorageKey } from '../runner'
import { workbenchNamespace } from '../runtime'
import { clamp, normalizeColumnWidths, normalizeSplitRatio, orderMixed, restoreSelection, tabSelection } from './layout'
import {
  INSPECTOR_DEFAULT,
  INSPECTOR_MAX,
  INSPECTOR_MIN,
  LEGACY_STORAGE_KEY,
  type PersistedWorkbench,
  SIDEBAR_DEFAULT,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  scopedTabId,
  settingsTabId,
  type TabSelection,
  TERMINAL_DEFAULT,
  TERMINAL_MAX,
  TERMINAL_MIN,
  type TerminalTab,
  type WorkbenchState,
} from './types'

export function defaultTerminal(scope?: string): TerminalTab {
  return { id: 'term-1', title: '终端 1', runnerId: scope }
}

export function defaultState(scope?: string): PersistedWorkbench {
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
    inspectorWidth: INSPECTOR_DEFAULT,
    terminals: [first],
    activeTerminalId: first.id,
  }
}

function scopePersistedTabs(parsed: Partial<PersistedWorkbench>, scope: string): Partial<PersistedWorkbench> {
  const ids = new Map<string, string>()
  const tabs = Array.isArray(parsed.tabs)
    ? parsed.tabs.map((tab) => {
        if (tab.runnerId || tab.kind === 'memo') return tab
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

export function loadPersisted(storageKey: string, scope?: string): PersistedWorkbench {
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
        parsed.sidebarTab === 'memos' ||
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
      inspectorWidth: clamp(parsed.inspectorWidth ?? INSPECTOR_DEFAULT, INSPECTOR_MIN, INSPECTOR_MAX),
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

export function savePersisted(storageKey: string, state: PersistedWorkbench, immediate = false): void {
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

export function pickPersisted(s: WorkbenchState): PersistedWorkbench {
  return {
    // The layout is plaintext. Keep vault titles and preview URLs out of persistent storage.
    tabs: s.tabs.map((tab) => {
      if (tab.kind === 'memo') return { ...tab, title: '备忘录' }
      return tab.kind === 'preview' ? { ...tab, target: undefined, title: '应用预览' } : tab
    }),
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
    inspectorWidth: s.inspectorWidth,
    terminals: s.terminals,
    activeTerminalId: s.activeTerminalId,
  }
}
