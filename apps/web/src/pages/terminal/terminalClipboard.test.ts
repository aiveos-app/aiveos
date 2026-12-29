import { describe, expect, it, vi } from 'vitest'
import { bindTerminalClipboard, type TerminalClipboardTarget } from './terminalClipboard'

type Listener = (event: unknown) => void

function createFakeHost() {
  const containerListeners = new Map<string, Set<Listener>>()
  const windowListeners = new Map<string, Set<Listener>>()

  const bind = (map: Map<string, Set<Listener>>) => ({
    addEventListener(type: string, listener: Listener) {
      const set = map.get(type) ?? new Set<Listener>()
      set.add(listener)
      map.set(type, set)
    },
    removeEventListener(type: string, listener: Listener) {
      map.get(type)?.delete(listener)
    },
    dispatch(type: string, event: Record<string, unknown> = {}) {
      for (const listener of [...(map.get(type) ?? [])]) listener(event)
    },
  })

  const win = bind(windowListeners)
  const container = {
    ...bind(containerListeners),
    ownerDocument: { defaultView: win },
  }

  return { container: container as unknown as HTMLElement & ReturnType<typeof bind>, win }
}

function createFakeTerm() {
  let selection = ''
  let selectionListener: (() => void) | null = null
  const pasted: string[] = []
  const focused = vi.fn()
  const cleared = vi.fn(() => {
    selection = ''
  })

  const term: TerminalClipboardTarget = {
    hasSelection: () => selection.length > 0,
    getSelection: () => selection,
    clearSelection: cleared,
    focus: focused,
    paste: (data) => pasted.push(data),
    onSelectionChange: (listener) => {
      selectionListener = listener
      return {
        dispose: () => {
          if (selectionListener === listener) selectionListener = null
        },
      }
    },
  }

  return {
    term,
    pasted,
    focused,
    cleared,
    setSelection(next: string) {
      selection = next
      selectionListener?.()
    },
  }
}

describe('bindTerminalClipboard', () => {
  it('auto-copies selected text once after mouse drag finishes', () => {
    const { container, win } = createFakeHost()
    const fake = createFakeTerm()
    const copy = vi.fn(async () => true)
    const sub = bindTerminalClipboard({
      term: fake.term,
      container,
      canSendInput: () => true,
      copy,
      read: async () => null,
    })

    container.dispatch('mousedown', { button: 0 })
    fake.setSelection('gi')
    fake.setSelection('git ')
    fake.setSelection('git status')
    expect(copy).not.toHaveBeenCalled()

    win.dispatch('mouseup')
    expect(copy).toHaveBeenCalledTimes(1)
    expect(copy).toHaveBeenCalledWith('git status', container)

    // Single click clearing selection does not copy.
    container.dispatch('mousedown', { button: 0 })
    fake.setSelection('')
    win.dispatch('mouseup')
    expect(copy).toHaveBeenCalledTimes(1)

    sub.dispose()
  })

  it('auto-copies programmatic or keyboard selection when pointer is not down', () => {
    const { container } = createFakeHost()
    const fake = createFakeTerm()
    const copy = vi.fn(async () => true)
    const sub = bindTerminalClipboard({
      term: fake.term,
      container,
      canSendInput: () => true,
      copy,
      read: async () => null,
    })

    fake.setSelection('selected-line')
    expect(copy).toHaveBeenCalledTimes(1)
    expect(copy).toHaveBeenCalledWith('selected-line', container)

    sub.dispose()
  })

  it('pastes clipboard text on right-click after awaiting any pending copy', async () => {
    const { container, win } = createFakeHost()
    const fake = createFakeTerm()
    const onBeforePaste = vi.fn()
    let clipboardValue = ''
    let finishCopy!: () => void
    const copy = vi.fn(
      (text: string) =>
        new Promise<boolean>((resolve) => {
          finishCopy = () => {
            clipboardValue = text
            resolve(true)
          }
        }),
    )
    const read = vi.fn(async () => clipboardValue)

    const sub = bindTerminalClipboard({
      term: fake.term,
      container,
      canSendInput: () => true,
      onBeforePaste,
      copy,
      read,
    })

    container.dispatch('mousedown', { button: 0 })
    fake.setSelection('npm test')
    win.dispatch('mouseup')

    const preventDefault = vi.fn()
    container.dispatch('contextmenu', { shiftKey: false, preventDefault })
    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(fake.focused).toHaveBeenCalledTimes(1)
    expect(read).not.toHaveBeenCalled()

    finishCopy()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(read).toHaveBeenCalledTimes(1)
    expect(fake.cleared).toHaveBeenCalledTimes(1)
    expect(onBeforePaste).toHaveBeenCalledTimes(1)
    expect(fake.pasted).toEqual(['npm test'])

    sub.dispose()
  })

  it('preserves browser context menu on Shift+Right-click and skips paste when input is disabled', async () => {
    const { container } = createFakeHost()
    const fake = createFakeTerm()
    let allowed = false
    const read = vi.fn(async () => 'ls -la')
    const sub = bindTerminalClipboard({
      term: fake.term,
      container,
      canSendInput: () => allowed,
      copy: async () => true,
      read,
    })

    const shiftPrevent = vi.fn()
    container.dispatch('contextmenu', { shiftKey: true, preventDefault: shiftPrevent })
    expect(shiftPrevent).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()

    const blockedPrevent = vi.fn()
    container.dispatch('contextmenu', { shiftKey: false, preventDefault: blockedPrevent })
    expect(blockedPrevent).toHaveBeenCalledTimes(1)
    expect(read).not.toHaveBeenCalled()
    expect(fake.pasted).toEqual([])

    allowed = true
    sub.dispose()
    const disposedPrevent = vi.fn()
    container.dispatch('contextmenu', { shiftKey: false, preventDefault: disposedPrevent })
    expect(disposedPrevent).not.toHaveBeenCalled()
    expect(fake.pasted).toEqual([])
  })
})
