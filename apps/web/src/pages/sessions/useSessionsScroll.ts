import { useLayoutEffect, useRef } from 'react'
import { getListScroll, setListScroll } from './storage'

export function useSessionsScroll(queryKey: string, query: string, loading: boolean, itemCount: number) {
  const listRef = useRef<HTMLDivElement>(null)
  // Read once, on mount: a position belonging to another filter/project is not
  // a position in this list, so it is dropped rather than clamped into it.
  const stored = getListScroll()
  const pendingScroll = useRef(stored?.key === queryKey ? stored : null)

  function rememberScroll() {
    const el = listRef.current
    if (!el) return
    // Refused while a search is narrowing the list, and this is the same trap as
    // the one in Files.tsx: a shorter list is clamped by the browser to its own
    // new height, which fires a scroll event and would write that clamped
    // position — usually 0 — as "where the user was".
    if (query) return
    const box = el.getBoundingClientRect().top
    const rows = el.querySelectorAll<HTMLElement>('[data-session-id]')
    let start = 0
    let end = rows.length
    while (start < end) {
      const index = Math.floor((start + end) / 2)
      if (rows[index].getBoundingClientRect().bottom > box) end = index
      else start = index + 1
    }
    const row = rows[start]
    setListScroll({
      key: queryKey,
      id: row?.dataset.sessionId ?? null,
      offset: row ? row.getBoundingClientRect().top - box : 0,
      top: el.scrollTop,
    })
  }

  // Laid out, not painted: the rows only exist after the fetch has answered, and
  // restoring in an effect would show the top of the list for one frame first.
  useLayoutEffect(() => {
    const el = listRef.current
    const target = pendingScroll.current
    if (!el || !target || loading) return
    pendingScroll.current = null
    if (target.id !== null) {
      for (const row of el.querySelectorAll<HTMLElement>('[data-session-id]')) {
        if (row.dataset.sessionId !== target.id) continue
        el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - target.offset
        return
      }
    }
    el.scrollTop = target.top
  }, [loading, itemCount])

  return { listRef, rememberScroll }
}
