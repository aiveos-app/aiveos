import { createContext, useContext } from 'react'
import { createStore, type StoreApi, useStore } from 'zustand'
import { scopeLabel } from './gitReview'
import { runnerId, runnerStorageKey } from './runner'
import { workbenchNamespace } from './runtime'
import {
  applyFileChange,
  clamp,
  normalizeSplitRatio,
  openOrFocusTab,
  orderMixed,
  removeTabs,
  resizeColumnWidths,
  resizePanes,
  restoreSelection,
  samePane,
  selectionAfterClose,
  selectTab,
  settingsTab,
  showSettings,
  tabSelection,
} from './workbench/layout'
import {
  defaultState,
  flushWorkbenchPersistence,
  loadPersisted,
  pickPersisted,
  savePersisted,
} from './workbench/persistence'
import { activateTerminal, closeTerminalState, createTerminal, openTerminalForState } from './workbench/terminals'
import {
  type AgentPanePosition,
  artifactTabId,
  chatTabId,
  diffTabId,
  fileTabId,
  INSPECTOR_MAX,
  INSPECTOR_MIN,
  isSettingsTabId,
  LEGACY_STORAGE_KEY,
  MAX_PANES,
  memoTabId,
  type PaneCount,
  SIDEBAR_DEFAULT,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  type SidebarTab,
  scopedTabId,
  settingsTabId,
  TERMINAL_DEFAULT,
  TERMINAL_MAX,
  TERMINAL_MIN,
  type TerminalTab,
  UNIFIED_STORAGE_KEY,
  type WorkbenchState,
  type WorkbenchTab,
} from './workbench/types'

export {
  type AgentPanePosition,
  artifactTabId,
  chatTabId,
  diffTabId,
  fileTabId,
  flushWorkbenchPersistence,
  isSettingsTabId,
  MAX_PANES,
  memoTabId,
  type PaneCount,
  resizeColumnWidths,
  SIDEBAR_DEFAULT,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  type SidebarTab,
  settingsTabId,
  TERMINAL_DEFAULT,
  TERMINAL_MAX,
  TERMINAL_MIN,
  type TerminalTab,
  type WorkbenchState,
  type WorkbenchTab,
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
    openArtifactTab: ({ threadId, artifactId, title, cwd, runnerId: requested }, opts) =>
      commit((state) => {
        const scope = scopeFor(requested)
        const id = artifactTabId(threadId, artifactId, scope)
        const resolvedTitle = title || '方案审阅'
        return openOrFocusTab(
          state,
          { id, kind: 'artifact', runnerId: scope, threadId, artifactId, title: resolvedTitle, cwd },
          opts,
        )
      }),

    openMemoTab: ({ memoId, title }, opts) =>
      commit((state) => {
        const id = memoTabId(memoId)
        const existing = state.tabs.find((t) => t.id === id)
        const resolvedTitle = title || (existing?.kind === 'memo' ? existing.title : '备忘录')
        return openOrFocusTab(state, { id, kind: 'memo', memoId, title: resolvedTitle }, opts)
      }),

    updateMemoTabTitle: (memoId, title) =>
      commit((state) => {
        const id = memoTabId(memoId)
        const target = state.tabs.find((t) => t.id === id && t.kind === 'memo')
        if (!target || target.title === title) return {}
        return { tabs: state.tabs.map((t) => (t.id === id ? { ...t, title } : t)) }
      }),

    openDiffTab: (diff, opts) =>
      commit((state) => {
        const path = diff?.path
        const scope = scopeFor(diff?.runnerId)
        const id = diffTabId(path, scope, diff?.git?.range, diff?.git?.commit)
        const title =
          diff?.title ||
          (diff?.git
            ? `${scopeLabel(diff.git.range, diff.git.commit)} · ${diff.git.commitSubject || path?.split(/[\\/]/).pop() || 'Git'}`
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
      commit((state) => {
        const scope = scopeFor(requested)
        const ids = [
          chatTabId(threadId, scope),
          ...state.tabs
            .filter((tab) => tab.kind === 'artifact' && tab.threadId === threadId && tab.runnerId === scope)
            .map((tab) => tab.id),
        ]
        return removeTabs(state, ids)
      }),

    fileChanged: (filePath, replacement, requested, includeDescendants = false) =>
      commit((state) => applyFileChange(state, filePath, replacement, scopeFor(requested), includeDescendants)),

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
        return { tabs, ...selectionAfterClose(tabs, state), settingsReturn: null }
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
      commit((state) => ({ ...resizePanes(state, count), splitDirection: direction })),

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
    openTerminalFor: (cwd, requested) => commit((state) => openTerminalForState(state, cwd, scopeFor(requested))),
    updateTerminalCwd: (id, cwd) =>
      commit((state) => {
        const terminal = state.terminals.find((term) => term.id === id)
        if (!terminal || terminal.cwd === cwd) return {}
        return { terminals: state.terminals.map((term) => (term.id === id ? { ...term, cwd } : term)) }
      }),

    closeTerminal: (id) => commit((state) => closeTerminalState(state, id)),
    setActiveTerminal: (id) => commit((state) => activateTerminal(state, id)),

    toggleInspector: () => commit((state) => ({ inspectorOpen: !state.inspectorOpen })),
    setInspectorOpen: (open) => commit(() => ({ inspectorOpen: open })),
    setInspectorWidth: (width) =>
      commit(() => ({ inspectorWidth: Math.round(clamp(width, INSPECTOR_MIN, INSPECTOR_MAX)) })),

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
