import { useLayoutEffect, useRef } from 'react'

export function useMemoDialogEscape(busy: boolean, onClose: () => void) {
  const content = useRef<HTMLDivElement>(null)
  // Focus can enter the confirmation before Radix transfers Escape from the parent sheet.
  useLayoutEffect(() => {
    function cancel(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || !(event.target instanceof Node)) return
      if (!content.current?.contains(event.target)) return
      event.preventDefault()
      event.stopPropagation()
      if (!busy) onClose()
    }
    window.addEventListener('keydown', cancel, true)
    return () => window.removeEventListener('keydown', cancel, true)
  }, [busy, onClose])
  return content
}
