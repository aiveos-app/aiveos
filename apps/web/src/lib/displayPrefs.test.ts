import { describe, expect, it, vi } from 'vitest'
import {
  ALL_PREFS,
  COMPACT_PREFS,
  DEFAULT_PREFS,
  DISPLAY_OPTIONS,
  isItemHidden,
  useDisplayPrefs,
  type DisplayPrefs,
} from './displayPrefs'

describe('display preferences', () => {
  it('starts with auto-collapse and everything visible', () => {
    expect(DEFAULT_PREFS.autoCollapse).toBe(true)
    expect(DEFAULT_PREFS.foldFailedCommands).toBe(true)
    expect(DISPLAY_OPTIONS.every(({ key }) => !DEFAULT_PREFS[key])).toBe(true)
  })

  it('defaults to folding on a fresh browser and migrates the old unfiltered preferences', async () => {
    let stored: string | null = null
    vi.stubGlobal('localStorage', { getItem: () => stored })
    try {
      vi.resetModules()
      expect((await import('./displayPrefs')).useDisplayPrefs.getState().prefs).toEqual(DEFAULT_PREFS)
      stored = JSON.stringify({ hideReasoning: false, hideCommand: false })
      vi.resetModules()
      expect((await import('./displayPrefs')).useDisplayPrefs.getState().prefs.autoCollapse).toBe(true)
      expect((await import('./displayPrefs')).useDisplayPrefs.getState().prefs.foldFailedCommands).toBe(true)
      stored = JSON.stringify({ hidePlan: true })
      vi.resetModules()
      expect((await import('./displayPrefs')).useDisplayPrefs.getState().prefs).toMatchObject({
        autoCollapse: false,
        hidePlan: true,
      })
      stored = JSON.stringify(ALL_PREFS)
      vi.resetModules()
      expect((await import('./displayPrefs')).useDisplayPrefs.getState().prefs).toEqual(ALL_PREFS)
      stored = JSON.stringify({ autoCollapse: true, foldFailedCommands: false })
      vi.resetModules()
      expect((await import('./displayPrefs')).useDisplayPrefs.getState().prefs).toMatchObject({
        autoCollapse: true,
        foldFailedCommands: false,
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('hides exactly the kind each switch names', () => {
    const cases = [
      ['reasoning', 'hideReasoning'],
      ['command', 'hideCommand'],
      ['tool', 'hideTool'],
      ['fileChange', 'hideFileChange'],
      ['mcpTool', 'hideMcp'],
      ['webSearch', 'hideWebSearch'],
      ['plan', 'hidePlan'],
      ['compaction', 'hideCompaction'],
    ] as const
    for (const [kind, key] of cases) {
      const prefs = { ...DEFAULT_PREFS, [key]: true } as DisplayPrefs
      expect(isItemHidden(kind, prefs)).toBe(true)
      expect(isItemHidden(kind, DEFAULT_PREFS)).toBe(false)
    }
  })

  it('never hides the conversation, errors, retries or images', () => {
    const all: DisplayPrefs = {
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
      hideCompaction: true,
    }
    for (const kind of ['message', 'error', 'retry', 'image', 'unknown'] as const) {
      expect(isItemHidden(kind, all)).toBe(false)
    }
  })

  it('applies compact mode as editable switches and persists changes and reset', () => {
    const setItem = vi.fn()
    vi.stubGlobal('localStorage', { setItem })
    try {
      useDisplayPrefs.getState().compact()
      const compact = useDisplayPrefs.getState().prefs
      expect(compact).toEqual(COMPACT_PREFS)
      for (const { key } of DISPLAY_OPTIONS) expect(compact[key]).toBe(key !== 'hideCompaction')
      expect(isItemHidden('compaction', compact)).toBe(false)
      expect(isItemHidden('message', compact)).toBe(false)
      expect(setItem).toHaveBeenLastCalledWith('aiveos.displayPrefs', JSON.stringify(COMPACT_PREFS))
      useDisplayPrefs.getState().autoFold()
      expect(useDisplayPrefs.getState().prefs).toEqual(DEFAULT_PREFS)
      expect(isItemHidden('command', useDisplayPrefs.getState().prefs)).toBe(false)
      useDisplayPrefs.getState().compact()
      useDisplayPrefs.getState().toggle('hideCommand')
      expect(useDisplayPrefs.getState().prefs.hideCommand).toBe(false)
      expect(COMPACT_PREFS.hideCommand).toBe(true)
      useDisplayPrefs.getState().reset()
      expect(useDisplayPrefs.getState().prefs).toEqual(ALL_PREFS)
      expect(setItem).toHaveBeenLastCalledWith('aiveos.displayPrefs', JSON.stringify(ALL_PREFS))
      useDisplayPrefs.getState().toggle('foldFailedCommands')
      useDisplayPrefs.getState().compact()
      useDisplayPrefs.getState().autoFold()
      expect(useDisplayPrefs.getState().prefs).toEqual({ ...DEFAULT_PREFS, foldFailedCommands: false })
      expect(setItem).toHaveBeenLastCalledWith(
        'aiveos.displayPrefs',
        JSON.stringify({ ...DEFAULT_PREFS, foldFailedCommands: false }),
      )
    } finally {
      useDisplayPrefs.setState({ prefs: { ...DEFAULT_PREFS } })
      vi.unstubAllGlobals()
    }
  })

  it('controls AGY task and plan cards independently of generic tools', () => {
    const prefs = { ...DEFAULT_PREFS, hideTool: true }
    expect(isItemHidden('tool', prefs, 'manage_task')).toBe(false)
    expect(isItemHidden('tool', prefs, 'update_steps')).toBe(false)
    expect(isItemHidden('tool', { ...prefs, hideTask: true }, 'manage_task')).toBe(true)
    expect(isItemHidden('tool', { ...prefs, hidePlan: true }, 'update_steps')).toBe(true)
  })
})
