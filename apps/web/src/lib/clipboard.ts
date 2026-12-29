let lastCopiedText = ''

export async function copyText(text: string, trigger: HTMLElement): Promise<boolean> {
  const document = trigger.ownerDocument
  try {
    const clipboard = document.defaultView?.navigator.clipboard
    if (clipboard?.writeText) {
      await clipboard.writeText(text)
      lastCopiedText = text
      return true
    }
  } catch {
    // The browser may deny the async API while allowing a copy from the click handler.
  }

  const focused = document.activeElement
  const selection = document.getSelection()
  const ranges = selection
    ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index))
    : []
  const field = document.createElement('textarea')
  field.value = text
  field.readOnly = true
  field.tabIndex = -1
  Object.assign(field.style, {
    position: 'fixed',
    top: '0',
    left: '0',
    opacity: '0',
    pointerEvents: 'none',
    fontSize: '16px',
  })
  // Menus and dialogs can trap focus while the copy runs.
  const focusScope = trigger.closest('[role="menu"], [role="dialog"], dialog[open]')
  const container = focusScope?.isConnected ? focusScope : document.body
  let copyEvent: ClipboardEvent | undefined
  field.addEventListener('copy', (event) => {
    copyEvent = event
  })
  try {
    container.append(field)
    field.focus({ preventScroll: true })
    field.select()
    field.setSelectionRange(0, field.value.length)
    if (document.activeElement !== field || field.selectionStart === field.selectionEnd) return false
    // The command can return true without copying from the field.
    const copied = document.execCommand('copy') && copyEvent?.defaultPrevented === false
    if (copied) lastCopiedText = text
    return copied
  } catch {
    return false
  } finally {
    field.remove()
    if (focused instanceof HTMLElement && focused.isConnected) focused.focus({ preventScroll: true })
    if (selection && ranges.length) {
      selection.removeAllRanges()
      for (const range of ranges) selection.addRange(range)
    }
  }
}

export async function readClipboardText(trigger: HTMLElement): Promise<string | null> {
  const clipboard = trigger.ownerDocument.defaultView?.navigator.clipboard
  if (clipboard?.readText) {
    try {
      return await clipboard.readText()
    } catch {
      // Fall back to the last text copied in this window when clipboard read
      // is unavailable or denied (e.g., plain HTTP on a LAN address).
    }
  }
  return lastCopiedText || null
}
