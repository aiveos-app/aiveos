/**
 * Global transcript visibility preferences.
 *
 * Deliberately NOT scoped by runner (unlike `runnerStorageKey`): the user asked
 * for these to follow them across execution machines. They are display-only —
 * exports and copies still see the full turn.
 */
import { create } from 'zustand'
import type { AgentItem } from '@aiveos/protocol'

export interface DisplayPrefs {
  autoCollapse: boolean
  foldFailedCommands: boolean
  hideReasoning: boolean
  hideCommand: boolean
  hideTool: boolean
  hideTask: boolean
  hideFileChange: boolean
  hideMcp: boolean
  hideWebSearch: boolean
  hidePlan: boolean
  hideCompaction: boolean
}

export const ALL_PREFS: DisplayPrefs = {
  autoCollapse: false,
  foldFailedCommands: true,
  hideReasoning: false,
  hideCommand: false,
  hideTool: false,
  hideTask: false,
  hideFileChange: false,
  hideMcp: false,
  hideWebSearch: false,
  hidePlan: false,
  hideCompaction: false,
}

export const COMPACT_PREFS: DisplayPrefs = {
  autoCollapse: false,
  foldFailedCommands: true,
  hideReasoning: true,
  hideCommand: true,
  hideTool: true,
  hideTask: true,
  hideFileChange: true,
  hideMcp: true,
  hideWebSearch: true,
  hidePlan: true,
  hideCompaction: false,
}

export const DEFAULT_PREFS: DisplayPrefs = { ...ALL_PREFS, autoCollapse: true }

export interface DisplayOption {
  key: Exclude<keyof DisplayPrefs, 'autoCollapse' | 'foldFailedCommands'>
  label: string
}

/** Checkbox order, mirroring the settings popover. */
export const DISPLAY_OPTIONS: DisplayOption[] = [
  { key: 'hideReasoning', label: '不显示思考过程' },
  { key: 'hideCommand', label: '不显示命令' },
  { key: 'hideTool', label: '不显示工具调用' },
  { key: 'hideTask', label: '不显示任务管理' },
  { key: 'hideFileChange', label: '不显示文件 diff' },
  { key: 'hideMcp', label: '不显示 MCP' },
  { key: 'hideWebSearch', label: '不显示搜索' },
  { key: 'hidePlan', label: '不显示计划' },
  { key: 'hideCompaction', label: '不显示压缩提示' },
]

const STORAGE_KEY = 'aiveos.displayPrefs'

function load(): DisplayPrefs {
  if (typeof localStorage === 'undefined') return { ...DEFAULT_PREFS }
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Record<string, unknown> | null
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_PREFS }
    const prefs = { ...DEFAULT_PREFS }
    if (typeof raw.foldFailedCommands === 'boolean') prefs.foldFailedCommands = raw.foldFailedCommands
    for (const { key } of DISPLAY_OPTIONS) {
      if (typeof raw[key] === 'boolean') prefs[key] = raw[key] as boolean
    }
    // Older saved preferences predate the folding mode. Migrate the unfiltered
    // default while retaining users' explicit choices of hidden item types.
    if (typeof raw.autoCollapse === 'boolean') prefs.autoCollapse = raw.autoCollapse
    else if (DISPLAY_OPTIONS.some(({ key }) => prefs[key])) prefs.autoCollapse = false
    return prefs
  } catch {
    return { ...DEFAULT_PREFS }
  }
}

function persist(prefs: DisplayPrefs): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs))
  } catch {
    // Private mode / quota: the preference still works for this visit.
  }
}

interface DisplayState {
  prefs: DisplayPrefs
  toggle: (key: DisplayOption['key'] | 'foldFailedCommands') => void
  reset: () => void
  compact: () => void
  autoFold: () => void
}

export const useDisplayPrefs = create<DisplayState>((set, get) => ({
  prefs: load(),
  toggle: (key) => {
    const prefs = { ...get().prefs, [key]: !get().prefs[key] }
    persist(prefs)
    set({ prefs })
  },
  reset: () => {
    const prefs = { ...ALL_PREFS, foldFailedCommands: get().prefs.foldFailedCommands }
    persist(prefs)
    set({ prefs })
  },
  compact: () => {
    const prefs = { ...COMPACT_PREFS, foldFailedCommands: get().prefs.foldFailedCommands }
    persist(prefs)
    set({ prefs })
  },
  autoFold: () => {
    const prefs = { ...DEFAULT_PREFS, foldFailedCommands: get().prefs.foldFailedCommands }
    persist(prefs)
    set({ prefs })
  },
}))

/** Whether an item kind is hidden by the current preferences. */
export function isItemHidden(kind: AgentItem['kind'], prefs: DisplayPrefs, toolName?: string): boolean {
  switch (kind) {
    case 'reasoning':
      return prefs.hideReasoning
    case 'command':
      return prefs.hideCommand
    case 'tool':
      if (toolName === 'manage_task') return prefs.hideTask
      if (toolName === 'update_steps') return prefs.hidePlan
      return prefs.hideTool
    case 'fileChange':
      return prefs.hideFileChange
    case 'mcpTool':
      return prefs.hideMcp
    case 'webSearch':
      return prefs.hideWebSearch
    case 'plan':
      return prefs.hidePlan
    case 'compaction':
      return prefs.hideCompaction
    default:
      return false
  }
}
