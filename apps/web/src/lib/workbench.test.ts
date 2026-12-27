import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  chatTabId,
  createWorkbenchStore,
  diffTabId,
  fileTabId,
  settingsTabId,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  TERMINAL_MAX,
  TERMINAL_MIN,
  useWorkbenchStore,
} from './workbench'

describe('useWorkbenchStore', () => {
  beforeEach(() => {
    useWorkbenchStore.getState().resetWorkbench()
  })

  it('separates Git ranges, runner previews and volatile URLs on restore', () => {
    const saved = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
    })
    try {
      const store = createWorkbenchStore('local')
      const actions = store.getState()
      for (const runnerId of ['local', 'other']) {
        for (const range of ['staged', 'working'] as const)
          actions.openDiffTab({ runnerId, path: '/app/x', git: { repo: '/app', range, relative: 'x' } })
        actions.openPreviewTab({ runnerId, threadId: 'chat', target: '5173/?private=1' })
      }
      const tabs = store.getState().tabs
      expect(new Set(tabs.map((t) => t.id)).size).toBe(6)
      const preview = tabs.find((t) => t.kind === 'preview' && t.runnerId === 'local')!
      actions.updatePreview(preview.id, '3000/details?secret=1')
      expect(store.getState().tabs.find((t) => t.id === preview.id)?.title).toBe('预览 · 3000')
      expect([...saved.values()].join('')).not.toMatch(/private=|secret=/)
      const restored = createWorkbenchStore('local').getState()
      expect(restored.tabs.filter((t) => t.kind === 'preview')).toHaveLength(2)
      expect(restored.tabs.every((t) => t.kind !== 'preview' || !t.target)).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keeps the selected slot when switching between two agents and files', () => {
    const actions = useWorkbenchStore.getState()
    actions.openChatTab({ threadId: 'a' })
    actions.openChatTab({ threadId: 'b' }, { split: true })
    actions.focusPane(0)
    actions.openFileTab({ path: '/x' })
    expect(useWorkbenchStore.getState().paneIds).toEqual(['file:/x', 'chat:b'])
    actions.openFileTab({ path: '/y' })
    actions.openChatTab({ threadId: 'a' })
    expect(useWorkbenchStore.getState().paneIds).toEqual(['chat:a', 'chat:b'])
    actions.showTabInPane(0, 'chat:b')
    expect(useWorkbenchStore.getState()).toMatchObject({ paneIds: ['chat:a', 'chat:b'], focusedPane: 1 })
  })

  it('closes back through local history without stealing another pane’s tabs', () => {
    const a = useWorkbenchStore.getState()
    a.openChatTab({ threadId: 'a' })
    a.openChatTab({ threadId: 'b' }, { split: true })
    a.openChatTab({ threadId: 'c' })
    a.focusPane(0)
    a.openChatTab({ threadId: 'd' })
    a.closeTab('chat:d')
    expect(useWorkbenchStore.getState().paneIds).toEqual(['chat:a', 'chat:c'])
    a.closeTab('chat:a')
    expect(useWorkbenchStore.getState().paneIds).toEqual([null, 'chat:c'])
    a.closeTab('chat:c')
    expect(useWorkbenchStore.getState().paneIds).toEqual([null, 'chat:b'])
  })

  it('restores independent tab histories after reload, file rename and a settings round trip', () => {
    const saved = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
    })
    try {
      const a = createWorkbenchStore('local').getState()
      a.openChatTab({ threadId: 'a' })
      a.openChatTab({ threadId: 'b' }, { split: true })
      a.openFileTab({ path: '/x' }, { targetPane: 0 })
      a.openFileTab({ path: '/y' }, { targetPane: 1 })
      a.openChatTab({ threadId: 'c' }, { targetPane: 0 })
      a.fileChanged('/x', { path: '/z', name: 'z', type: 'file' }, 'local')
      a.openSettingsTab()
      const restored = createWorkbenchStore('local')
      const b = restored.getState()
      b.closeTabs([settingsTabId('local'), chatTabId('c', 'local'), fileTabId('/y', 'local')])
      expect(restored.getState().paneIds).toEqual([fileTabId('/z', 'local'), chatTabId('b', 'local')])
      b.closeTab(fileTabId('/z', 'local'))
      expect(restored.getState().paneIds).toEqual([chatTabId('a', 'local'), chatTabId('b', 'local')])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keeps slots independent across repeated opens, explicit moves, batch closes and layout changes', () => {
    const a = useWorkbenchStore.getState()
    a.setPaneCount(4)
    for (let step = 0; step < 120; step++) {
      const index = step % 4
      const before = useWorkbenchStore.getState().paneIds
      const id = String(step % 13)
      if (step % 3) a.openChatTab({ threadId: id }, { targetPane: index })
      else a.openFileTab({ path: '/' + id }, { targetPane: index })
      const after = useWorkbenchStore.getState()
      expect(after.paneIds.filter((_, i) => i !== index)).toEqual(before.filter((_, i) => i !== index))
      if (step % 5 === 0) a.closeTabs(after.paneHistory[index].slice(0, 2))
      if (step % 7 === 0) a.setPaneCount(4, step % 2 ? 'horizontal' : 'auto')
      const state = useWorkbenchStore.getState()
      const history = state.paneHistory.flat()
      expect(new Set(history).size).toBe(history.length)
      expect(state.paneIds).toHaveLength(4)
      expect(state.paneIds).toEqual(state.paneHistory.map((group) => group[0] ?? null))
      expect(state.activeTabId).toBe(state.paneIds[state.focusedPane])
    }
  })

  it('opens and deduplicates chat, file, diff, and settings tabs', () => {
    const store = useWorkbenchStore.getState()
    store.openChatTab({ threadId: 't1', title: 'Fix bug', provider: 'codex' })
    store.openFileTab({ path: '/repo/src/App.tsx' })
    store.openDiffTab()
    store.openSettingsTab()
    // Re-opening existing chat focuses it without duplicating.
    store.openChatTab({ threadId: 't1', title: 'Fix bug (updated)' })

    const state = useWorkbenchStore.getState()
    expect(state.tabs).toHaveLength(4)
    expect(state.activeTabId).toBe('chat:t1')
    expect(state.tabs[0].title).toBe('Fix bug (updated)')
  })

  it('supports split view and prevents mirroring the same tab', () => {
    const store = useWorkbenchStore.getState()
    store.openChatTab({ threadId: 't1', title: 'Agent A' })
    store.openFileTab({ path: '/repo/README.md' }, { inSecondary: true })

    let state = useWorkbenchStore.getState()
    expect(state.splitEnabled).toBe(true)
    expect(state.activeTabId).toBe('chat:t1')
    expect(state.secondaryTabId).toBe('file:/repo/README.md')

    // Closing content keeps the layout until the user removes a pane.
    store.closeTab('file:/repo/README.md')
    state = useWorkbenchStore.getState()
    expect(state.paneIds).toEqual(['chat:t1', null])
    expect(state.secondaryTabId).toBeNull()
  })

  it('restores pane order and independent split ratios, including both endpoints', async () => {
    const saved = new Map([['aiveos.workbench.v1', JSON.stringify({ sidebarWidth: 350 })]])
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
    })

    try {
      vi.resetModules()
      const { useWorkbenchStore: legacy } = await import('./workbench')
      expect(legacy.getState()).toMatchObject({
        sidebarWidth: 350,
        splitRatio: null,
        agentSplitRatio: null,
        agentPanePosition: 'start',
      })

      legacy.getState().setSplitRatio(0)
      legacy.getState().setSplitRatio(1, true)
      legacy.getState().setAgentPanePosition('end')

      vi.resetModules()
      const { useWorkbenchStore: restored } = await import('./workbench')
      expect(restored.getState()).toMatchObject({
        sidebarWidth: 350,
        splitRatio: 0,
        agentSplitRatio: 1,
        agentPanePosition: 'end',
      })

      restored.getState().setSplitRatio(Number.NaN)
      expect(restored.getState()).toMatchObject({ splitRatio: null, agentSplitRatio: 1 })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('automatically pairs a chat with a file and maintains selections by pane', () => {
    const store = useWorkbenchStore.getState()
    store.openChatTab({ threadId: 't1' })
    store.openFileTab({ path: '/repo/a.ts' })
    expect(useWorkbenchStore.getState()).toMatchObject({
      activeTabId: 'file:/repo/a.ts',
      secondaryTabId: 'chat:t1',
      splitEnabled: true,
    })

    store.openChatTab({ threadId: 't2' }, { inSecondary: true })
    store.setActiveTab('chat:t2')
    store.openFileTab({ path: '/repo/b.ts', line: 7 }, { inSecondary: true })
    expect(useWorkbenchStore.getState()).toMatchObject({
      activeTabId: 'chat:t2',
      secondaryTabId: 'file:/repo/b.ts',
      splitEnabled: true,
    })

    store.openChatTab({ threadId: 't3' }, { inSecondary: true })
    store.openDiffTab({ path: '/repo/b.ts' })
    expect(useWorkbenchStore.getState()).toMatchObject({
      activeTabId: 'diff:/repo/b.ts',
      secondaryTabId: 'chat:t3',
      splitEnabled: true,
    })
  })

  it('fills closed tabs from their own pane and restores both panes after Settings', () => {
    const store = useWorkbenchStore.getState()
    store.openChatTab({ threadId: 't1' })
    store.openChatTab({ threadId: 't2' })
    store.openFileTab({ path: '/repo/a.ts' })
    store.openFileTab({ path: '/repo/b.ts' })
    store.closeTab('file:/repo/b.ts')
    store.closeTab('chat:t2')
    store.openSettingsTab()
    expect(useWorkbenchStore.getState()).toMatchObject({
      activeTabId: 'settings',
      secondaryTabId: null,
      splitEnabled: false,
    })

    store.closeTab('settings')
    expect(useWorkbenchStore.getState()).toMatchObject({
      activeTabId: 'file:/repo/a.ts',
      secondaryTabId: 'chat:t1',
      splitEnabled: true,
    })
  })

  it('closes only the selected group of workbench tabs and updates the saved selection', () => {
    const saved = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
    })

    try {
      const store = useWorkbenchStore.getState()
      store.openChatTab({ threadId: 't1' })
      store.openChatTab({ threadId: 't2' })
      store.openFileTab({ path: '/repo/a.ts' })
      store.openDiffTab()
      store.openSettingsTab()
      store.addTerminal()
      store.setSidebarTab('files')
      store.setAgentPanePosition('end')

      expect(useWorkbenchStore.getState().settingsReturn).not.toBeNull()
      store.closeAllTabs('diff:workspace')
      expect(useWorkbenchStore.getState().tabs.map((tab) => tab.id)).toEqual(['chat:t1', 'chat:t2', 'settings'])
      expect(useWorkbenchStore.getState().settingsReturn).toMatchObject({
        activeTabId: null,
        secondaryTabId: 'chat:t2',
        paneIds: [null, 'chat:t2'],
      })
      store.closeTab('settings')
      expect(useWorkbenchStore.getState().paneIds).toEqual([null, 'chat:t2'])
      store.closeAllTabs('chat:t1')

      const result = {
        tabs: [],
        activeTabId: null,
        secondaryTabId: null,
        splitEnabled: true,
        paneIds: [null, null],
        settingsReturn: null,
        sidebarTab: 'files',
        agentPanePosition: 'end',
        activeTerminalId: 'term-2',
        terminalOpen: true,
      }
      expect(useWorkbenchStore.getState()).toMatchObject(result)
      expect(useWorkbenchStore.getState().terminals).toHaveLength(2)
      expect(JSON.parse(saved.get('aiveos.workbench.v1') ?? '{}')).toMatchObject(result)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keeps the selected editor when closing all Agent tabs, even from an inactive tab', () => {
    const store = useWorkbenchStore.getState()
    store.openChatTab({ threadId: 't1' })
    store.openChatTab({ threadId: 't2' })
    store.openFileTab({ path: '/repo/a.ts' })
    store.openFileTab({ path: '/repo/b.ts' })
    store.closeAllTabs('chat:t1')
    expect(useWorkbenchStore.getState()).toMatchObject({
      activeTabId: 'file:/repo/b.ts',
      secondaryTabId: null,
      paneIds: [null, 'file:/repo/b.ts'],
    })
    expect(useWorkbenchStore.getState().tabs.map((tab) => tab.id)).toEqual(['file:/repo/a.ts', 'file:/repo/b.ts'])
  })

  it('keeps the remaining Agent in place when closing all files in a mixed split', () => {
    const store = useWorkbenchStore.getState()
    store.openChatTab({ threadId: 't1' })
    store.openFileTab({ path: '/repo/a.ts' })
    store.openDiffTab()
    store.closeAllTabs('file:/repo/a.ts')
    expect(useWorkbenchStore.getState()).toMatchObject({
      activeTabId: null,
      secondaryTabId: 'chat:t1',
      paneIds: ['chat:t1', null],
    })
    expect(useWorkbenchStore.getState().tabs.map((tab) => tab.id)).toEqual(['chat:t1'])
  })

  it('focuses the visible tab without reordering and leaves an empty slot on close', () => {
    const store = useWorkbenchStore.getState()
    store.openChatTab({ threadId: 't1' })
    store.openChatTab({ threadId: 't2' }, { inSecondary: true })
    store.openChatTab({ threadId: 't2' })

    expect(useWorkbenchStore.getState()).toMatchObject({
      activeTabId: 'chat:t2',
      secondaryTabId: 'chat:t1',
      splitEnabled: true,
    })

    store.closeTab('chat:t2')
    expect(useWorkbenchStore.getState()).toMatchObject({
      activeTabId: null,
      secondaryTabId: 'chat:t1',
      paneIds: ['chat:t1', null],
    })
  })

  it('manages multiple terminal tabs and clamps panel sizes', () => {
    const store = useWorkbenchStore.getState()
    store.addTerminal()
    store.addTerminal()

    let state = useWorkbenchStore.getState()
    expect(state.terminals).toHaveLength(3)
    expect(state.activeTerminalId).toBe('term-3')
    expect(state.terminalOpen).toBe(true)

    store.closeTerminal('term-3')
    state = useWorkbenchStore.getState()
    expect(state.terminals).toHaveLength(2)
    expect(state.activeTerminalId).toBe('term-2')

    store.setSidebarWidth(999)
    expect(useWorkbenchStore.getState().sidebarWidth).toBe(SIDEBAR_MAX)
    store.setSidebarWidth(10)
    expect(useWorkbenchStore.getState().sidebarWidth).toBe(SIDEBAR_MIN)

    store.setTerminalHeight(999)
    expect(useWorkbenchStore.getState().terminalHeight).toBe(TERMINAL_MAX)
    store.setTerminalHeight(10)
    expect(useWorkbenchStore.getState().terminalHeight).toBe(TERMINAL_MIN)
  })

  it('retains chat working directories and switches between independent directory terminals', () => {
    const store = useWorkbenchStore.getState()
    store.openChatTab({ threadId: 'left', cwd: '/nb/hexllmv2' })
    store.openChatTab({ threadId: 'right' }, { split: true })
    store.updateChatTabMeta('right', { cwd: '/nb/stable-diffusion.cpp' })
    store.openChatTab({ threadId: 'right', title: 'updated' })
    expect(useWorkbenchStore.getState().tabs).toMatchObject([
      { threadId: 'left', cwd: '/nb/hexllmv2' },
      { threadId: 'right', cwd: '/nb/stable-diffusion.cpp' },
    ])

    store.updateTerminalCwd('term-1', '/nb/hexllmv2')
    store.setTerminalFollowPane(true)
    store.openTerminalFor('/nb/stable-diffusion.cpp')
    expect(useWorkbenchStore.getState()).toMatchObject({
      terminalFollowPane: true,
      activeTerminalId: 'term-2',
      terminals: [{ cwd: '/nb/hexllmv2' }, { cwd: '/nb/stable-diffusion.cpp' }],
    })
    store.openTerminalFor('/nb/hexllmv2/')
    expect(useWorkbenchStore.getState().activeTerminalId).toBe('term-1')
    store.openTerminalFor('/nb/stable-diffusion.cpp')
    expect(useWorkbenchStore.getState().activeTerminalId).toBe('term-2')
    expect(useWorkbenchStore.getState().terminals).toHaveLength(2)
  })

  it('does not reattach a closed shell when a terminal tab number is reused', () => {
    const removeItem = vi.fn()
    vi.stubGlobal('sessionStorage', { removeItem })
    try {
      const store = useWorkbenchStore.getState()
      store.addTerminal('/first')
      store.closeTerminal('term-2')
      store.addTerminal('/second')
      expect(removeItem).toHaveBeenLastCalledWith('aiveos.terminalId.term-2')
      expect(useWorkbenchStore.getState().terminals[1]).toMatchObject({ id: 'term-2', cwd: '/second' })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('restores the selected terminal for each workspace and closes within that workspace', () => {
    const store = useWorkbenchStore.getState()
    store.updateTerminalCwd('term-1', '/nb/first')
    store.addTerminal('/nb/first', '/bin/bash')
    store.renameTerminal('term-2', '  npm test  ')
    store.addTerminal('/nb/second')
    store.openTerminalFor('/nb/first/')
    expect(useWorkbenchStore.getState().activeTerminalId).toBe('term-2')
    expect(useWorkbenchStore.getState().terminals[1]).toMatchObject({ customTitle: 'npm test', shell: '/bin/bash' })
    store.closeTerminal('term-2')
    expect(useWorkbenchStore.getState().activeTerminalId).toBe('term-1')
  })

  it('supports four independent panes, focusing visible content and preserving open tabs', () => {
    const store = useWorkbenchStore.getState()
    store.openChatTab({ threadId: 'a' })
    store.openFileTab({ path: '/a.ts' })
    store.setPaneCount(4)
    expect(useWorkbenchStore.getState().paneIds).toEqual(['chat:a', 'file:/a.ts', null, null])
    store.openChatTab({ threadId: 'b' }, { targetPane: 2 })
    store.openFileTab({ path: '/b.ts' }, { targetPane: 3 })
    store.showTabInPane(0, 'file:/b.ts')
    expect(useWorkbenchStore.getState().paneIds).toEqual(['chat:a', 'file:/a.ts', 'chat:b', 'file:/b.ts'])
    store.toggleSplit()
    expect(useWorkbenchStore.getState().paneIds).toHaveLength(4)
    store.openSettingsTab()
    store.closeTab('settings')
    expect(useWorkbenchStore.getState().paneIds).toEqual(['chat:a', 'file:/a.ts', 'chat:b', 'file:/b.ts'])
    store.closePane(2)
    expect(useWorkbenchStore.getState().paneIds).toHaveLength(3)
    expect(useWorkbenchStore.getState().tabs).toHaveLength(4)
    store.closeAllTabs('file:/a.ts')
    expect(useWorkbenchStore.getState().paneIds).toEqual(['chat:a', null, null])
  })

  it('restores four-pane selection and both grid proportions across reload', async () => {
    const saved = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
    })
    try {
      const store = useWorkbenchStore.getState()
      store.openChatTab({ threadId: 'a' })
      store.setPaneCount(4)
      store.openFileTab({ path: '/a.ts' }, { targetPane: 3 })
      store.focusPane(2)
      store.setGridRatio('column', 0.31)
      store.setGridRatio('row', 0.72)
      store.setPaneCount(4, 'horizontal')
      store.setColumnRatio(4, 1, 0.8)
      store.setColumnRatio(3, 0, 0.75)
      vi.resetModules()
      const { useWorkbenchStore: restored } = await import('./workbench')
      expect(restored.getState()).toMatchObject({
        paneIds: ['chat:a', null, null, 'file:/a.ts'],
        focusedPane: 2,
        gridColumnRatio: 0.31,
        gridRowRatio: 0.72,
        splitDirection: 'horizontal',
      })
      const widths = restored.getState().columnWidths
      expect(widths[4][0]).toBeCloseTo(0.25)
      expect(widths[4][1]).toBeCloseTo(0.4)
      expect(widths[4][2]).toBeCloseTo(0.1)
      expect(widths[4][3]).toBeCloseTo(0.25)
      expect(widths[3][0]).toBeCloseTo(0.5)
      restored.getState().setColumnRatio(4, 0, 0)
      expect(restored.getState().columnWidths[4][0]).toBe(0)
      restored.getState().setColumnRatio(4, 1, null)
      expect(restored.getState().columnWidths[4]).toEqual([0.25, 0.25, 0.25, 0.25])
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('multi-runner workbench', () => {
  it('batch closes tabs atomically while retaining other Runner selections', () => {
    const workbench = createWorkbenchStore('local')
    const store = workbench.getState()
    store.openChatTab({ threadId: 'a', runnerId: 'local' })
    store.openChatTab({ threadId: 'b', runnerId: 'local' })
    store.openFileTab({ path: '/repo/a.ts', runnerId: 'build' })
    store.closeTabs([chatTabId('a', 'local'), chatTabId('b', 'local')])
    expect(workbench.getState().tabs.map((tab) => tab.id)).toEqual([fileTabId('/repo/a.ts', 'build')])
    expect(workbench.getState().activeTabId).toBe(fileTabId('/repo/a.ts', 'build'))
  })

  it('renames only descendants on the affected Runner and closes them when deleted', () => {
    const store = createWorkbenchStore('local')
    const actions = store.getState()
    actions.openFileTab({ path: '/repo/src/nested/a.ts', runnerId: 'local', line: 7 })
    actions.openDiffTab({ path: '/repo/src/b.ts', runnerId: 'local' })
    actions.openFileTab({ path: '/repo/src-other/c.ts', runnerId: 'local' })
    actions.openFileTab({ path: '/repo/src/nested/a.ts', runnerId: 'build' })
    actions.fileChanged('/repo/src', { path: '/repo/renamed', name: 'renamed', type: 'directory' }, 'local', true)
    expect(store.getState().tabs.map((tab) => tab.id)).toEqual([
      fileTabId('/repo/renamed/nested/a.ts', 'local'),
      diffTabId('/repo/renamed/b.ts', 'local'),
      fileTabId('/repo/src-other/c.ts', 'local'),
      fileTabId('/repo/src/nested/a.ts', 'build'),
    ])
    actions.fileChanged('/repo/renamed', undefined, 'local', true)
    expect(store.getState().tabs.map((tab) => tab.id)).toEqual([
      fileTabId('/repo/src-other/c.ts', 'local'),
      fileTabId('/repo/src/nested/a.ts', 'build'),
    ])
  })

  it('keeps a Git diff at its source after the open file moves out of the repository', () => {
    const store = createWorkbenchStore('local')
    const actions = store.getState()
    const source = '/repo/file.ts'
    const target = '/another-repo/file.ts'
    actions.openFileTab({ path: source })
    actions.openDiffTab({ path: source, git: { repo: '/repo', relative: 'file.ts', range: 'working' } })
    actions.fileChanged(source, { path: target, name: 'file.ts', type: 'file' })
    expect(store.getState().tabs.map((tab) => tab.id)).toEqual([
      fileTabId(target, 'local'),
      diffTabId(source, 'local', 'working'),
    ])
  })

  it('persists an independently pinned explorer Runner and path', () => {
    const saved = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
    })
    try {
      const store = createWorkbenchStore('local')
      expect(store.getState().explorerFollowSession).toBe(true)
      store.getState().setExplorerLocation(false, 'build', '/repo/sub')
      expect(createWorkbenchStore('local').getState()).toMatchObject({
        explorerFollowSession: false,
        explorerLocation: { runnerId: 'build', path: '/repo/sub' },
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('replaces the active settings target and keeps the original split when switching runners', () => {
    const store = createWorkbenchStore('local')
    const actions = store.getState()
    actions.openChatTab({ threadId: 'left' })
    actions.openChatTab({ threadId: 'right', runnerId: 'build' }, { split: true })
    const original = store.getState()

    actions.openSettingsTab('build')
    actions.openSettingsTab('remote')
    expect(store.getState().tabs.map((tab) => tab.id)).toEqual([...original.paneIds, settingsTabId('remote')])
    actions.switchSettingsRunner('local')
    expect(store.getState().tabs.map((tab) => tab.id)).toEqual([...original.paneIds, settingsTabId('local')])
    actions.switchSettingsRunner('build')
    expect(store.getState().tabs.map((tab) => tab.id)).toEqual([...original.paneIds, settingsTabId('build')])
    expect(store.getState().activeTabId).toBe(settingsTabId('build'))
    actions.closeTab(settingsTabId('build'))
    expect(store.getState()).toMatchObject({ paneIds: original.paneIds, focusedPane: original.focusedPane })
  })

  it('reuses the background settings tab in place when opening settings from another runner', () => {
    const store = createWorkbenchStore('local')
    const actions = store.getState()
    actions.openSettingsTab('local')
    actions.openChatTab({ threadId: 'chat', runnerId: 'build' })
    actions.openSettingsTab('build')
    expect(store.getState().tabs.map((tab) => tab.id)).toEqual([settingsTabId('build'), chatTabId('chat', 'build')])
    actions.closeTab(settingsTabId('build'))
    expect(store.getState().activeTabId).toBe(chatTabId('chat', 'build'))
  })

  it('keeps the active settings target when restoring a layout with duplicate settings tabs', () => {
    const tabs = ['local', 'build'].map((runnerId) => ({ kind: 'settings', runnerId, id: settingsTabId(runnerId) }))
    const saved = JSON.stringify({ tabs, activeTabId: settingsTabId('build') })
    vi.stubGlobal('localStorage', { getItem: () => saved })
    try {
      expect(createWorkbenchStore('local').getState()).toMatchObject({
        tabs: [tabs[1]],
        activeTabId: settingsTabId('build'),
        paneIds: [settingsTabId('build')],
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('removes only the deleted runner’s settings and replaces active settings with the fallback', () => {
    const store = createWorkbenchStore('local')
    const actions = store.getState()
    actions.openChatTab({ threadId: 'left' })
    actions.openChatTab({ threadId: 'right', runnerId: 'build' }, { split: true })
    const original = store.getState()

    actions.openSettingsTab('build')
    actions.openSettingsTab('remote')
    actions.removeRunnerSettings('build', 'local')
    expect(store.getState().activeTabId).toBe(settingsTabId('remote'))
    expect(store.getState().tabs.some((tab) => tab.id === settingsTabId('build'))).toBe(false)
    expect(store.getState().tabs.some((tab) => tab.id === chatTabId('right', 'build'))).toBe(true)
    actions.removeRunnerSettings('remote', 'local')
    expect(store.getState().tabs.map((tab) => tab.id)).toEqual([...original.paneIds, settingsTabId('local')])
    expect(store.getState().activeTabId).toBe(settingsTabId('local'))
    actions.closeTab(settingsTabId('local'))
    expect(store.getState()).toMatchObject({ paneIds: original.paneIds, focusedPane: original.focusedPane })
  })

  it('follows the focused pane by default while the legacy store starts fixed', () => {
    expect(createWorkbenchStore('local').getState().terminalFollowPane).toBe(true)
    expect(createWorkbenchStore().getState().terminalFollowPane).toBe(false)
  })

  it.each(['aiveos.workbench.v1.local', 'aiveos.workbench.runners.v1'])(
    'migrates the implicit fixed preference in %s and persists an explicit pin',
    (key) => {
      const saved = new Map([[key, JSON.stringify({ terminalFollowPane: false })]])
      vi.stubGlobal('localStorage', {
        getItem: (storageKey: string) => saved.get(storageKey) ?? null,
        setItem: (storageKey: string, value: string) => saved.set(storageKey, value),
      })
      try {
        const migrated = createWorkbenchStore('local')
        expect(migrated.getState().terminalFollowPane).toBe(true)
        migrated.getState().setTerminalFollowPane(false)
        const restored = createWorkbenchStore('local')
        expect(restored.getState().terminalFollowPane).toBe(false)
        restored.getState().setTerminalFollowPane(true)
        expect(createWorkbenchStore('local').getState().terminalFollowPane).toBe(true)
        restored.getState().resetWorkbench()
        expect(restored.getState().terminalFollowPaneExplicit).toBeUndefined()
        expect(createWorkbenchStore('local').getState().terminalFollowPane).toBe(true)
      } finally {
        vi.unstubAllGlobals()
      }
    },
  )

  it('isolates tabs, metadata, file changes, and terminal reuse for identical paths and IDs', () => {
    const store = createWorkbenchStore('local')
    const actions = store.getState()
    actions.openChatTab({ threadId: 'same', title: 'Local chat' })
    actions.openChatTab({ runnerId: 'build', threadId: 'same', title: 'Build chat' }, { split: true })
    expect(store.getState().paneIds).toEqual([chatTabId('same', 'local'), chatTabId('same', 'build')])
    actions.updateChatTabMeta('same', { status: 'working' }, 'build')
    expect(store.getState().tabs).toMatchObject([{ title: 'Local chat' }, { title: 'Build chat', status: 'working' }])
    expect(store.getState().tabs[0]).not.toHaveProperty('status', 'working')

    actions.openFileTab({ path: '/same/file.ts', runnerId: 'local' })
    actions.openFileTab({ path: '/same/file.ts', runnerId: 'build' })
    actions.openDiffTab({ path: '/same/file.ts', runnerId: 'build' })
    actions.openDiffTab({ path: '/same/file.ts', runnerId: 'local' })
    actions.fileChanged('/same/file.ts', { path: '/same/renamed.ts', name: 'renamed.ts', type: 'file' }, 'build')
    expect(
      store
        .getState()
        .tabs.slice(2)
        .map((tab) => tab.id),
    ).toEqual([
      fileTabId('/same/file.ts', 'local'),
      fileTabId('/same/renamed.ts', 'build'),
      diffTabId('/same/renamed.ts', 'build'),
      diffTabId('/same/file.ts', 'local'),
    ])

    actions.openTerminalFor('/same/repo', 'local')
    const localTerminal = store.getState().activeTerminalId
    actions.openTerminalFor('/same/repo', 'build')
    const buildTerminal = store.getState().activeTerminalId
    expect(buildTerminal).not.toBe(localTerminal)
    expect(store.getState().terminals.map((terminal) => terminal.runnerId)).toEqual(['local', 'local', 'build'])
    actions.openTerminalFor('/same/repo', 'local')
    expect(store.getState().activeTerminalId).toBe(localTerminal)
  })

  it('migrates the default runner’s settings return layout and preserves scoped tabs on reload', () => {
    const saved = new Map<string, string>([
      [
        'aiveos.workbench.v1.local',
        JSON.stringify({
          tabs: [
            { id: 'chat:same', kind: 'chat', title: 'Chat', threadId: 'same' },
            { id: 'file:/test.txt', kind: 'file', title: 'File', path: '/test.txt' },
            { id: 'settings', kind: 'settings', title: 'Settings' },
          ],
          activeTabId: 'settings',
          paneIds: ['settings'],
          focusedPane: 0,
          settingsReturn: { paneIds: ['chat:same', null, 'file:/test.txt'], focusedPane: 2 },
          splitDirection: 'vertical',
          gridRowRatio: 0.32,
          terminals: [{ id: 'term-1', title: 'First', cwd: 'D:/repo' }],
          activeTerminalId: 'term-1',
        }),
      ],
    ])
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
    })
    try {
      let store = createWorkbenchStore('local')
      expect(store.getState()).toMatchObject({
        activeTabId: settingsTabId('local'),
        paneIds: [settingsTabId('local')],
        settingsReturn: {
          paneIds: [chatTabId('same', 'local'), null, fileTabId('/test.txt', 'local')],
          focusedPane: 2,
        },
        terminals: [{ id: 'term-1', runnerId: 'local', cwd: 'D:/repo' }],
      })
      store.getState().openSettingsTab('build')
      store.getState().closeTab(settingsTabId('build'))
      expect(store.getState()).toMatchObject({
        paneIds: [chatTabId('same', 'local'), null, fileTabId('/test.txt', 'local')],
        focusedPane: 2,
      })
      store.getState().openChatTab({ threadId: 'same', runnerId: 'build' }, { targetPane: 1 })
      store = createWorkbenchStore('local')
      expect(store.getState()).toMatchObject({
        paneIds: [chatTabId('same', 'local'), chatTabId('same', 'build'), fileTabId('/test.txt', 'local')],
        focusedPane: 1,
        splitDirection: 'vertical',
        gridRowRatio: 0.32,
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('closes only the matching runner chat tab and preserves other panes and settings return state', () => {
    const legacyStore = createWorkbenchStore()
    const legacy = legacyStore.getState()
    legacy.openChatTab({ threadId: 'first' })
    legacy.openChatTab({ threadId: 'second' })
    legacy.closeChatTab('missing')
    expect(legacyStore.getState().tabs.map((tab) => tab.id)).toEqual(['chat:first', 'chat:second'])

    legacy.closeChatTab('second')
    expect(legacyStore.getState()).toMatchObject({
      activeTabId: 'chat:first',
      paneIds: ['chat:first'],
    })

    const unified = createWorkbenchStore('local')
    const actions = unified.getState()
    actions.openChatTab({ threadId: 'same', runnerId: 'local' })
    actions.openChatTab({ threadId: 'same', runnerId: 'build' }, { split: true })
    actions.openSettingsTab('local')

    actions.closeChatTab('same', 'build')
    expect(unified.getState()).toMatchObject({
      activeTabId: settingsTabId('local'),
      tabs: [
        expect.objectContaining({ id: chatTabId('same', 'local') }),
        expect.objectContaining({ id: settingsTabId('local') }),
      ],
      settingsReturn: expect.objectContaining({
        paneIds: [chatTabId('same', 'local'), null],
      }),
    })

    actions.closeTab(settingsTabId('local'))
    expect(unified.getState().paneIds).toEqual([chatTabId('same', 'local'), null])

    actions.closeChatTab('same', 'local')
    expect(unified.getState()).toMatchObject({
      tabs: [],
      activeTabId: null,
      paneIds: [null, null],
    })
  })
})
