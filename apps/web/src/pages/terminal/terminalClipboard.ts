import { copyText, readClipboardText } from '../../lib/clipboard'

export interface TerminalClipboardTarget {
  hasSelection: () => boolean
  getSelection: () => string
  clearSelection: () => void
  focus: () => void
  paste: (data: string) => void
  onSelectionChange: (listener: () => void) => { dispose: () => void }
}

export interface BindTerminalClipboardOptions {
  term: TerminalClipboardTarget
  container: HTMLElement
  canSendInput: () => boolean
  onBeforePaste?: () => void
  copy?: (text: string, trigger: HTMLElement) => Promise<boolean>
  read?: (trigger: HTMLElement) => Promise<string | null>
}

/**
 * Enables classic terminal clipboard ergonomics on xterm.js:
 * - Selecting text automatically copies it once the selection gesture completes.
 * - Right-clicking pastes from the clipboard (Shift+Right-click preserves the browser menu).
 */
export function bindTerminalClipboard({
  term,
  container,
  canSendInput,
  onBeforePaste,
  copy = copyText,
  read = readClipboardText,
}: BindTerminalClipboardOptions): { dispose: () => void } {
  const ownerWindow = container.ownerDocument?.defaultView ?? globalThis.window
  let pointerSelecting = false
  let selectionDirty = false
  let pendingCopy: Promise<boolean> | null = null
  let disposed = false

  const copyCurrentSelection = () => {
    if (disposed || !term.hasSelection()) return
    const selected = term.getSelection()
    if (!selected) return
    const task = copy(selected, container)
      .catch(() => false)
      .finally(() => {
        if (pendingCopy === task) pendingCopy = null
      })
    pendingCopy = task
  }

  // Capture phase runs before xterm's own mousedown handler on `.xterm-screen`,
  // so drag, double-click, and triple-click all copy once on mouseup.
  const handleMouseDown = (event: MouseEvent) => {
    if (event.button !== 0) return
    pointerSelecting = true
    selectionDirty = false
  }

  const handleMouseUp = () => {
    if (!pointerSelecting) return
    pointerSelecting = false
    if (!selectionDirty) return
    selectionDirty = false
    copyCurrentSelection()
  }

  const handleWindowBlur = () => {
    pointerSelecting = false
    selectionDirty = false
  }

  const selectionSub = term.onSelectionChange(() => {
    if (disposed) return
    if (pointerSelecting) {
      selectionDirty = true
      return
    }
    copyCurrentSelection()
  })

  const handleContextMenu = (event: MouseEvent) => {
    if (event.shiftKey) return
    event.preventDefault()
    if (disposed || !canSendInput()) return
    term.focus()
    void (async () => {
      if (pendingCopy) await pendingCopy
      const text = await read(container)
      if (disposed || !text || !canSendInput()) return
      if (term.hasSelection()) term.clearSelection()
      onBeforePaste?.()
      term.paste(text)
    })()
  }

  container.addEventListener('mousedown', handleMouseDown, { capture: true })
  ownerWindow?.addEventListener('mouseup', handleMouseUp)
  ownerWindow?.addEventListener('blur', handleWindowBlur)
  container.addEventListener('contextmenu', handleContextMenu)

  return {
    dispose() {
      disposed = true
      selectionSub.dispose()
      container.removeEventListener('mousedown', handleMouseDown, { capture: true })
      ownerWindow?.removeEventListener('mouseup', handleMouseUp)
      ownerWindow?.removeEventListener('blur', handleWindowBlur)
      container.removeEventListener('contextmenu', handleContextMenu)
    },
  }
}
