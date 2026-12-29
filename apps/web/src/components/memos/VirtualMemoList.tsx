import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'

const VIRTUALIZE_THRESHOLD = 50
const DEFAULT_ROW_HEIGHT = 76
const OVERSCAN = 8

/**
 * Lightweight zero-dependency windowed list for large memo collections (1,000–50,000+ items).
 * Renders normally when `items.length <= 50` so small lists have zero overhead.
 */
export function VirtualMemoList<T>({
  items,
  getKey,
  renderItem,
  estimatedRowHeight = DEFAULT_ROW_HEIGHT,
  className = '',
}: {
  items: T[]
  getKey: (item: T) => string
  renderItem: (item: T) => ReactNode
  estimatedRowHeight?: number
  className?: string
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(600)

  const shouldVirtualize = items.length > VIRTUALIZE_THRESHOLD

  useEffect(() => {
    if (!shouldVirtualize) return
    const el = containerRef.current?.closest('.scroll-y') as HTMLElement | null
    if (!el) return
    const measure = () => {
      setViewportHeight(el.clientHeight || 600)
      setScrollTop(el.scrollTop)
    }
    measure()
    const onScroll = () => setScrollTop(el.scrollTop)
    el.addEventListener('scroll', onScroll, { passive: true })
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    ro?.observe(el)
    return () => {
      el.removeEventListener('scroll', onScroll)
      ro?.disconnect()
    }
  }, [shouldVirtualize])

  const getSlice = useCallback(() => {
    const startIdx = Math.max(0, Math.floor(scrollTop / estimatedRowHeight) - OVERSCAN)
    const visibleCount = Math.ceil(viewportHeight / estimatedRowHeight) + OVERSCAN * 2
    const endIdx = Math.min(items.length, startIdx + visibleCount)
    return {
      startIdx,
      endIdx,
      topPad: startIdx * estimatedRowHeight,
      bottomPad: Math.max(0, (items.length - endIdx) * estimatedRowHeight),
    }
  }, [estimatedRowHeight, items.length, scrollTop, viewportHeight])

  if (!shouldVirtualize) {
    return (
      <div className={`divide-y divide-border/35 ${className}`}>
        {items.map((item) => (
          <div key={getKey(item)}>{renderItem(item)}</div>
        ))}
      </div>
    )
  }

  const { startIdx, endIdx, topPad, bottomPad } = getSlice()
  const visible = items.slice(startIdx, endIdx)

  return (
    <div ref={containerRef} className={className}>
      {topPad > 0 && <div style={{ height: topPad }} aria-hidden="true" />}
      <div className="divide-y divide-border/35">
        {visible.map((item) => (
          <div key={getKey(item)}>{renderItem(item)}</div>
        ))}
      </div>
      {bottomPad > 0 && <div style={{ height: bottomPad }} aria-hidden="true" />}
    </div>
  )
}
