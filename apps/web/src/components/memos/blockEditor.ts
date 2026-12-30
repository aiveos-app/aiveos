import { useEffect, useRef } from 'react'

export interface BlockEditor {
  host: HTMLElement
  replace: (next: string, typing?: boolean) => void
  source: () => void
  history: (forward: boolean) => void
}

// A sheet listens at document capture before React sees keydown. Only claim
// Escape for an active input in this block, never for a menu or outer dialog.
export function useBlockEscape(
  enabled: boolean,
  element: React.RefObject<HTMLTextAreaElement | null>,
  cancel: () => void,
) {
  const latest = useRef(cancel)
  latest.current = cancel
  useEffect(() => {
    if (!enabled) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.target !== element.current) return
      event.stopPropagation()
      if (event.isComposing || event.keyCode === 229) return
      event.preventDefault()
      latest.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [enabled, element])
}
