import type { FileEntry, ProviderId, SessionStatus } from '@aiveos/protocol'
import type { GitSelection } from '../gitReview'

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
      kind: 'artifact'
      threadId: string
      artifactId: string
      title: string
      cwd?: string
    }
  | {
      id: string
      kind: 'memo'
      memoId: string
      title: string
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

export type SidebarTab = 'agents' | 'files' | 'favorites' | 'memos' | 'git' | 'bots'
export type AgentPanePosition = 'start' | 'end'
export type PaneCount = 1 | 2 | 3 | 4
export const MAX_PANES = 4
export type ColumnCount = 3 | 4
export type ColumnWidths = Record<ColumnCount, number[]>

export interface OpenTabOptions {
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

export const INSPECTOR_MIN = 248
export const INSPECTOR_MAX = 480
export const INSPECTOR_DEFAULT = 296

export const LEGACY_STORAGE_KEY = 'aiveos.workbench.v1'
export const UNIFIED_STORAGE_KEY = 'aiveos.workbench.runners.v1'

export interface TabSelection {
  /** Most recent first. A tab belongs to at most one slot. */
  paneHistory: string[][]
  activeTabId: string | null
  secondaryTabId: string | null
  paneIds: (string | null)[]
  focusedPane: number
}

export interface PersistedWorkbench extends TabSelection {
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
  inspectorWidth: number
  terminals: TerminalTab[]
  activeTerminalId: string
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
  openArtifactTab: (
    artifact: { threadId: string; artifactId: string; title?: string; cwd?: string; runnerId?: string },
    opts?: OpenTabOptions,
  ) => void
  openMemoTab: (memo: { memoId: string; title?: string }, opts?: OpenTabOptions) => void
  updateMemoTabTitle: (memoId: string, title: string) => void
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
  setInspectorWidth: (width: number) => void

  setCommandPaletteOpen: (open: boolean) => void
  resetWorkbench: () => void
}

export function scopedTabId(id: string, scope?: string) {
  return scope ? `runner:${scope}:${id}` : id
}

export const chatTabId = (threadId: string, scope?: string) => scopedTabId(`chat:${threadId}`, scope)
export const fileTabId = (path: string, scope?: string) => scopedTabId(`file:${path}`, scope)
export const artifactTabId = (threadId: string, artifactId: string, scope?: string) =>
  scopedTabId(`artifact:${threadId}:${artifactId}`, scope)
export const memoTabId = (memoId: string) => `memo:${memoId}`
export const diffTabId = (path?: string, scope?: string, range?: string, commit?: string) =>
  scopedTabId(`diff:${commit ? `commit:${commit}:` : ''}${range ? `${range}:` : ''}${path ?? 'workspace'}`, scope)
export const settingsTabId = (scope?: string) => (scope ? `settings:${scope}` : 'settings')

export function isSettingsTabId(id: string | null) {
  return id === 'settings' || id?.startsWith('settings:') === true
}
