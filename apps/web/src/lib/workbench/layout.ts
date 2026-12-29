import type { FileEntry } from '@aiveos/protocol'
import { matchesFilePath, normalizeFilePath } from '../fileLink'
import { scopeLabel } from '../gitReview'
import {
  type AgentPanePosition,
  type ColumnCount,
  diffTabId,
  fileTabId,
  isSettingsTabId,
  MAX_PANES,
  type OpenTabOptions,
  type PaneCount,
  settingsTabId,
  type TabSelection,
  type WorkbenchState,
  type WorkbenchTab,
} from './types'

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function normalizeSplitRatio(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? clamp(value, 0, 1) : null
}

export function normalizeColumnWidths(value: unknown, count: ColumnCount): number[] {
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

export function tabSelection(paneIds: (string | null)[], focusedPane: number, history: string[][] = []) {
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

export function samePane(a: WorkbenchTab, b: WorkbenchTab): boolean {
  return (a.kind === 'chat') === (b.kind === 'chat')
}

export function restoreSelection(
  tabs: WorkbenchTab[],
  selection?: Partial<TabSelection> | null,
  fallbackId?: string | null,
) {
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

export function orderMixed(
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

export function selectTab(state: WorkbenchState, tab: WorkbenchTab, opts?: OpenTabOptions): Partial<WorkbenchState> {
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

export function openOrFocusTab(
  state: WorkbenchState,
  tab: WorkbenchTab,
  opts?: OpenTabOptions,
): Partial<WorkbenchState> {
  const exists = state.tabs.some((t) => t.id === tab.id)
  const tabs = exists ? state.tabs.map((t) => (t.id === tab.id ? { ...t, ...tab } : t)) : [...state.tabs, tab]
  return { tabs, ...selectTab(state, tab, opts) }
}

export function settingsTab(scope?: string): WorkbenchTab {
  return { id: settingsTabId(scope), kind: 'settings', runnerId: scope, title: '设置' }
}

export function showSettings(state: WorkbenchState, target: WorkbenchTab): Partial<WorkbenchState> {
  if (state.activeTabId === target.id) return {}
  const tabs = state.tabs.some((tab) => tab.kind === 'settings')
    ? state.tabs.map((tab) => (tab.kind === 'settings' ? target : tab))
    : [...state.tabs, target]
  return { tabs, ...selectTab(state, target) }
}

export function selectionAfterClose(tabs: WorkbenchTab[], current: TabSelection) {
  const available = new Set(tabs.map((tab) => tab.id))
  const history = current.paneHistory.map((group) => group.filter((id) => available.has(id)))
  const panes = current.paneIds.map((id, index) => (id && !available.has(id) ? (history[index][0] ?? null) : id))
  // Single-pane mode exposes all tabs, including those from a collapsed group.
  if (panes.length === 1 && !panes[0] && current.paneIds[0]) {
    panes[0] = tabs.findLast((tab) => tab.kind !== 'settings')?.id ?? null
  }
  return tabSelection(panes, current.focusedPane, history)
}

export function removeTabs(state: WorkbenchState, ids: string[]): Partial<WorkbenchState> {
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

export function resizePanes(state: WorkbenchState, count: PaneCount) {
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

export function applyFileChange(
  state: WorkbenchState,
  filePath: string,
  replacement: FileEntry | undefined,
  scope: string | undefined,
  includeDescendants: boolean,
): Partial<WorkbenchState> {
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
    const id = tab.kind === 'file' ? fileTabId(path, scope) : diffTabId(path, scope, tab.git?.range, tab.git?.commit)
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
}
