import { ArrowDown, Check, LoaderCircle } from 'lucide-react'
import { type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from 'react'

const PULL_THRESHOLD = 58
const MAX_PULL = 88
const RESTING_OFFSET = 46
const MIN_SPIN_MS = 260
const DONE_HOLD_MS = 420
const SETTLE_MS = 240

function haptic(ms = 10) {
  try {
    navigator.vibrate?.(ms)
  } catch {
    // Ignored on unsupported browsers or restricted contexts.
  }
}

export default function PullToRefresh({
  scrollRef,
  onScroll,
  onRefresh,
  refreshing,
  disabled = false,
  className = '',
  children,
}: {
  scrollRef: RefObject<HTMLDivElement | null>
  onScroll?: () => void
  onRefresh: () => Promise<void>
  refreshing: boolean
  disabled?: boolean
  className?: string
  children: ReactNode
}) {
  const indicatorRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const startYRef = useRef<number | null>(null)
  const startXRef = useRef<number | null>(null)
  const pullingRef = useRef(false)
  const distanceRef = useRef(0)
  const readyHapticFiredRef = useRef(false)
  const busyRef = useRef(false)
  const timersRef = useRef<number[]>([])
  const onRefreshRef = useRef(onRefresh)
  onRefreshRef.current = onRefresh

  const [phase, setPhase] = useState<'idle' | 'pulling' | 'ready' | 'refreshing' | 'done'>('idle')

  const clearTimers = useCallback(() => {
    for (const id of timersRef.current) window.clearTimeout(id)
    timersRef.current = []
  }, [])

  const schedule = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timersRef.current = timersRef.current.filter((entry) => entry !== id)
      fn()
    }, ms)
    timersRef.current.push(id)
    return id
  }, [])

  const applyOffset = useCallback((px: number, animate: boolean) => {
    const content = contentRef.current
    const indicator = indicatorRef.current
    if (content) {
      content.style.willChange = px > 0 || animate ? 'transform' : ''
      content.style.transition = animate ? 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none'
      content.style.transform = px > 0 ? `translate3d(0, ${px}px, 0)` : ''
    }
    if (indicator) {
      indicator.style.transition = animate
        ? 'opacity 180ms ease, transform 220ms cubic-bezier(0.22, 1, 0.36, 1)'
        : 'none'
      const ratio = Math.min(1, px / PULL_THRESHOLD)
      indicator.style.opacity = px > 4 ? String(ratio) : '0'
      indicator.style.transform = `translate3d(0, ${Math.max(0, px - 36)}px, 0) scale(${0.85 + ratio * 0.15})`
    }
  }, [])

  const clearStyles = useCallback(() => {
    const content = contentRef.current
    if (content) {
      content.style.willChange = ''
      content.style.transition = ''
      content.style.transform = ''
    }
  }, [])

  useEffect(() => clearTimers, [clearTimers])

  useEffect(() => {
    const el = scrollRef.current
    if (!el || disabled) return

    const onTouchStart = (event: TouchEvent) => {
      if (busyRef.current || refreshing || event.touches.length !== 1) return
      if (el.scrollTop > 1) return
      clearTimers()
      startYRef.current = event.touches[0].clientY
      startXRef.current = event.touches[0].clientX
      pullingRef.current = false
      distanceRef.current = 0
      readyHapticFiredRef.current = false
    }

    const onTouchMove = (event: TouchEvent) => {
      const startY = startYRef.current
      const startX = startXRef.current
      if (startY === null || startX === null || event.touches.length !== 1) return

      const dy = event.touches[0].clientY - startY
      const dx = event.touches[0].clientX - startX

      if (!pullingRef.current) {
        if (el.scrollTop > 1 || dy <= 6 || Math.abs(dx) > dy * 0.9) {
          if (dy < -4 || Math.abs(dx) > 12) startYRef.current = null
          return
        }
        pullingRef.current = true
      }

      if (dy <= 0) {
        distanceRef.current = 0
        applyOffset(0, false)
        clearStyles()
        setPhase('idle')
        return
      }

      event.preventDefault()
      const damped = Math.min(MAX_PULL, Math.round(dy * 0.48))
      distanceRef.current = damped
      applyOffset(damped, false)

      if (damped >= PULL_THRESHOLD) {
        if (!readyHapticFiredRef.current) {
          readyHapticFiredRef.current = true
          haptic(10)
        }
        setPhase((prev) => (prev === 'ready' ? prev : 'ready'))
      } else {
        readyHapticFiredRef.current = false
        setPhase((prev) => (prev === 'pulling' ? prev : 'pulling'))
      }
    }

    const finishPull = () => {
      if (startYRef.current === null) return
      startYRef.current = null
      startXRef.current = null
      if (!pullingRef.current) return
      pullingRef.current = false

      if (distanceRef.current >= PULL_THRESHOLD) {
        distanceRef.current = 0
        busyRef.current = true
        applyOffset(RESTING_OFFSET, true)
        setPhase('refreshing')
        const startedAt = Date.now()
        void Promise.resolve(onRefreshRef.current())
          .catch(() => undefined)
          .finally(() => {
            const waitSpin = Math.max(0, MIN_SPIN_MS - (Date.now() - startedAt))
            schedule(() => {
              setPhase('done')
              schedule(() => {
                applyOffset(0, true)
                schedule(() => {
                  clearStyles()
                  busyRef.current = false
                  setPhase('idle')
                }, SETTLE_MS)
              }, DONE_HOLD_MS)
            }, waitSpin)
          })
      } else {
        distanceRef.current = 0
        applyOffset(0, true)
        schedule(() => {
          clearStyles()
          setPhase('idle')
        }, SETTLE_MS)
      }
    }

    el.addEventListener('touchstart', onTouchStart, { passive: true })
    el.addEventListener('touchmove', onTouchMove, { passive: false })
    el.addEventListener('touchend', finishPull, { passive: true })
    el.addEventListener('touchcancel', finishPull, { passive: true })
    return () => {
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('touchend', finishPull)
      el.removeEventListener('touchcancel', finishPull)
    }
  }, [scrollRef, disabled, refreshing, applyOffset, clearStyles, clearTimers, schedule])

  return (
    <div ref={scrollRef} onScroll={onScroll} className={`relative ${className}`}>
      <div
        ref={indicatorRef}
        aria-hidden={phase === 'idle'}
        className="pointer-events-none absolute inset-x-0 top-0 z-10 flex h-9 items-center justify-center opacity-0"
      >
        <div className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-card/95 px-3 py-1 text-[12px] font-medium text-muted-foreground shadow-md backdrop-blur-md">
          {phase === 'refreshing' ? (
            <>
              <LoaderCircle className="size-3.5 animate-spin text-foreground" />
              <span className="text-foreground/90">正在刷新…</span>
            </>
          ) : phase === 'done' ? (
            <>
              <Check className="size-3.5 text-success" />
              <span className="text-foreground/90">已更新</span>
            </>
          ) : (
            <>
              <ArrowDown
                className={`size-3.5 transition-transform duration-150 ${phase === 'ready' ? 'rotate-180 text-foreground' : ''}`}
              />
              <span>{phase === 'ready' ? '松手刷新' : '下拉刷新'}</span>
            </>
          )}
        </div>
      </div>

      <div ref={contentRef} className="min-h-full">
        {children}
      </div>
    </div>
  )
}
