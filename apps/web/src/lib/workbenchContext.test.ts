import { describe, expect, it } from 'vitest'
import { useWorkbenchStore } from './workbench'
import { paneEngine, paneWorkingDirectory } from './workbenchContext'

describe('focused workbench context', () => {
  it('uses the focused pane for the engine and directory, including non-Agent panes', () => {
    const store = useWorkbenchStore.getState()
    store.resetWorkbench()
    store.openChatTab({ threadId: 'left', provider: 'codex', cwd: '/nb/hexllmv2' })
    store.openChatTab({ threadId: 'right', provider: 'claude', cwd: '/nb/stable-diffusion.cpp' }, { split: true })
    const active = () => {
      const state = useWorkbenchStore.getState()
      return state.tabs.find((tab) => tab.id === state.activeTabId)
    }
    expect(paneEngine(active())).toBe('Claude Code')
    expect(paneWorkingDirectory(active(), '/workspace', [])).toBe('/nb/stable-diffusion.cpp')
    store.focusPane(0)
    expect(paneEngine(active())).toBe('Codex')
    expect(paneWorkingDirectory(active(), '/workspace', [])).toBe('/nb/hexllmv2')
    store.openFileTab({ path: '/nb/hexllmv2/src/main.cpp' }, { targetPane: 1 })
    expect(paneEngine(active())).toBe('文件')
    expect(paneWorkingDirectory(active(), '/workspace', [])).toBe('/nb/hexllmv2/src')
    store.openDiffTab({ path: '/nb/stable-diffusion.cpp', directory: true }, { targetPane: 1 })
    expect(paneEngine(active())).toBe('Git')
    expect(paneWorkingDirectory(active(), '/workspace', [])).toBe('/nb/stable-diffusion.cpp')
    store.openSettingsTab()
    expect(paneEngine(active())).toBe('设置')
    expect(paneWorkingDirectory(active(), '/workspace', [])).toBeUndefined()
    store.resetWorkbench()
  })

  it('keeps unknown chat directories distinct from the default workspace', () => {
    expect(
      paneWorkingDirectory({ id: 'chat:old', kind: 'chat', threadId: 'old', title: 'Old' }, '/workspace', []),
    ).toBeUndefined()
    expect(
      paneWorkingDirectory(
        { id: 'diff:file', kind: 'diff', title: 'Diff', path: '/nb/project/file.ts', directory: false },
        '/workspace',
        [],
      ),
    ).toBe('/nb/project')
  })
})
