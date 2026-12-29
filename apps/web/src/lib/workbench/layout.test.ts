import { beforeEach, describe, expect, it } from 'vitest'
import { useWorkbenchStore } from '../workbench'

describe('workbench split targetPane routing', () => {
  beforeEach(() => {
    useWorkbenchStore.getState().resetWorkbench()
  })

  it('opens a new chat in the focused file pane when targetPane is specified', () => {
    const actions = useWorkbenchStore.getState()
    actions.openChatTab({ threadId: 'a' })
    actions.openFileTab({ path: '/x' })
    expect(useWorkbenchStore.getState()).toMatchObject({ paneIds: ['chat:a', 'file:/x'], focusedPane: 1 })

    actions.openChatTab({ threadId: 'b' }, { targetPane: 1 })
    expect(useWorkbenchStore.getState()).toMatchObject({
      paneIds: ['chat:a', 'chat:b'],
      focusedPane: 1,
      paneHistory: [['chat:a'], ['chat:b', 'file:/x']],
    })

    // Selecting an already-visible chat focuses its existing pane instead of duplicating it.
    actions.openChatTab({ threadId: 'a' }, { targetPane: 1 })
    expect(useWorkbenchStore.getState()).toMatchObject({ paneIds: ['chat:a', 'chat:b'], focusedPane: 0 })
  })
})
