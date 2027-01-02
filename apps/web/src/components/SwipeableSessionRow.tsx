import { Archive, ArchiveRestore, Pin, PinOff, Trash2 } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'

const SWIPE_LOCK_PX = 10
const RIGHT_TRIGGER_PX = 68
const RIGHT_MAX_PX = 96
const LEFT_OPEN_PX = 136
const LEFT_OPEN_SINGLE_PX = 76
const LEFT_SNAP_THRESHOLD = 52
const LEFT_DEEP_TRIGGER_PX = 176
const LONG_PRESS_MS = 460
const LONG_PRESS_MOVE_TOLERANCE = 8

// Ensures at most one row's swipe tray stays open across the whole list.
let closeActiveSwipeRow: (() => void) | null = null

function haptic(ms = 10) {
  try {
    navigator.vibrate?.(ms)
  } catch {
    // Ignore when unavailable.
  }
}

export default function SwipeableSessionRow({
  pinned,
  archived,
  canDelete,
  onPin,
  onArchive,
  onDelete,
  onLongPress,
  children,
}: {
  pinned: boolean
  archived: boolean
  canDelete: boolean
  onPin?: () => void
  onArchive?: () => void
  onDelete?: () => void
  onLongPress: () => void
  children: ReactNode
}) {
  const foregroundRef = useRef<HTMLDivElement>(null)
  const rightTrayRef = useRef<HTMLDivElement>(null)
  const leftTrayRef = useRef<HTMLDivElement>(null)
  const startXRef = useRef(0)
  const startYRef = useRef(0)
  const baseOffsetRef = useRef(0)
  const offsetRef = useRef(0)
  const directionRef = useRef<'none' | 'horizontal' | 'vertical'>('none')
  const longPressTimerRef = useRef<number | null>(null)
  const suppressClickRef = useRef(false)
  const deepHapticRef = useRef(false)
  const rightHapticRef = useRef(false)
  const [trayOpen, setTrayOpen] = useState(false)
  const [deepArchive, setDeepArchive] = useState(false)
  const [pinReady, setPinReady] = useState(false)

  const openWidth = canDelete ? LEFT_OPEN_PX : LEFT_OPEN_SINGLE_PX

  const paint = useCallback((offset: number, animate: boolean) => {
    offsetRef.current = offset
    const fg = foregroundRef.current
    if (fg) {
      fg.style.transition = animate ? 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none'
      fg.style.transform = offset === 0 ? '' : `translate3d(${offset}px, 0, 0)`
    }
    if (leftTrayRef.current) {
      leftTrayRef.current.style.opacity = offset > 2 ? String(Math.min(1, offset / RIGHT_TRIGGER_PX)) : '0'
    }
    if (rightTrayRef.current) {
      rightTrayRef.current.style.opacity = offset < -2 ? String(Math.min(1, Math.abs(offset) / 48)) : '0'
    }
  }, [])

  const close = useCallback(() => {
    setTrayOpen(false)
    setDeepArchive(false)
    setPinReady(false)
    paint(0, true)
    if (closeActiveSwipeRow === close) closeActiveSwipeRow = null
  }, [paint])

  const clearLongPress = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current)
      longPressTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    return () => {
      clearLongPress()
      if (closeActiveSwipeRow === close) closeActiveSwipeRow = null
    }
  }, [clearLongPress, close])

  const handleTouchStart = (event: React.TouchEvent) => {
    if (event.touches.length !== 1) return
    if (closeActiveSwipeRow && closeActiveSwipeRow !== close) {
      closeActiveSwipeRow()
    }
    const touch = event.touches[0]
    startXRef.current = touch.clientX
    startYRef.current = touch.clientY
    baseOffsetRef.current = offsetRef.current
    directionRef.current = 'none'
    deepHapticRef.current = false
    rightHapticRef.current = false

    clearLongPress()
    if (offsetRef.current === 0) {
      longPressTimerRef.current = window.setTimeout(() => {
        longPressTimerRef.current = null
        suppressClickRef.current = true
        haptic(14)
        onLongPress()
      }, LONG_PRESS_MS)
    }
  }

  const handleTouchMove = (event: React.TouchEvent) => {
    if (event.touches.length !== 1) return
    const touch = event.touches[0]
    const dx = touch.clientX - startXRef.current
    const dy = touch.clientY - startYRef.current

    if (Math.hypot(dx, dy) > LONG_PRESS_MOVE_TOLERANCE) {
      clearLongPress()
    }

    if (directionRef.current === 'none') {
      if (Math.abs(dy) > SWIPE_LOCK_PX && Math.abs(dy) >= Math.abs(dx)) {
        directionRef.current = 'vertical'
        if (trayOpen) close()
        return
      }
      if (Math.abs(dx) > SWIPE_LOCK_PX && Math.abs(dx) > Math.abs(dy) * 1.15) {
        directionRef.current = 'horizontal'
      } else {
        return
      }
    }

    if (directionRef.current !== 'horizontal') return

    let next = baseOffsetRef.current + dx
    if (next > 0) {
      if (!onPin) next = 0
      else next = Math.min(RIGHT_MAX_PX, next * 0.85)
    } else {
      if (!onArchive && !onDelete) next = 0
      else if (next < -LEFT_DEEP_TRIGGER_PX) {
        next = -LEFT_DEEP_TRIGGER_PX - (Math.abs(next) - LEFT_DEEP_TRIGGER_PX) * 0.25
      }
    }

    paint(next, false)

    const isPinReady = next >= RIGHT_TRIGGER_PX
    if (isPinReady !== rightHapticRef.current) {
      rightHapticRef.current = isPinReady
      if (isPinReady) haptic(10)
      setPinReady(isPinReady)
    }

    const isDeep = Boolean(onArchive) && next <= -LEFT_DEEP_TRIGGER_PX
    if (isDeep !== deepHapticRef.current) {
      deepHapticRef.current = isDeep
      if (isDeep) haptic(12)
      setDeepArchive(isDeep)
    }
  }

  const handleTouchEnd = () => {
    clearLongPress()
    if (directionRef.current !== 'horizontal') return
    directionRef.current = 'none'
    suppressClickRef.current = true
    window.setTimeout(() => {
      suppressClickRef.current = false
    }, 280)

    const offset = offsetRef.current
    if (offset >= RIGHT_TRIGGER_PX && onPin) {
      close()
      onPin()
      return
    }
    if (offset <= -LEFT_DEEP_TRIGGER_PX && onArchive) {
      close()
      onArchive()
      return
    }
    if (offset <= -LEFT_SNAP_THRESHOLD && (onArchive || onDelete)) {
      setTrayOpen(true)
      setDeepArchive(false)
      setPinReady(false)
      paint(-openWidth, true)
      closeActiveSwipeRow = close
      return
    }
    close()
  }

  return (
    <div
      className="relative overflow-hidden"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
      onClickCapture={(event) => {
        if (suppressClickRef.current) {
          event.preventDefault()
          event.stopPropagation()
          suppressClickRef.current = false
          return
        }
        if (trayOpen && foregroundRef.current?.contains(event.target as Node)) {
          event.preventDefault()
          event.stopPropagation()
          close()
        }
      }}
    >
      {/* Left reveal (swipe right): Pin / Unpin */}
      {onPin && (
        <div
          ref={leftTrayRef}
          aria-hidden="true"
          className={`pointer-events-none absolute inset-y-0 left-0 flex w-28 items-center pl-4 opacity-0 transition-colors ${
            pinReady ? 'bg-amber-500/25 text-amber-300' : 'bg-secondary/90 text-muted-foreground'
          }`}
        >
          <span
            className={`inline-flex items-center gap-1.5 text-[12px] font-medium transition-transform duration-150 ${pinReady ? 'scale-105' : ''}`}
          >
            {pinned ? <PinOff className="size-4" /> : <Pin className="size-4" />}
            {pinned ? '取消置顶' : '置顶'}
          </span>
        </div>
      )}

      {/* Right reveal (swipe left): Archive + Delete */}
      {(onArchive || onDelete) && (
        <div
          ref={rightTrayRef}
          className="absolute inset-y-0 right-0 flex items-stretch opacity-0"
          style={{ width: deepArchive ? '100%' : `${openWidth}px` }}
        >
          {onArchive && (
            <button
              type="button"
              tabIndex={trayOpen ? 0 : -1}
              onClick={() => {
                close()
                onArchive()
              }}
              className={`flex flex-1 flex-col items-center justify-center gap-1 px-2 text-[11px] font-medium transition-colors ${
                deepArchive ? 'bg-sky-500/30 text-sky-200' : 'bg-sky-500/18 text-sky-300 active:bg-sky-500/30'
              }`}
            >
              {archived ? <ArchiveRestore className="size-4" /> : <Archive className="size-4" />}
              <span>{archived ? '恢复' : '归档'}</span>
            </button>
          )}
          {canDelete && onDelete && !deepArchive && (
            <button
              type="button"
              tabIndex={trayOpen ? 0 : -1}
              onClick={() => {
                close()
                onDelete()
              }}
              className="flex w-[64px] shrink-0 flex-col items-center justify-center gap-1 bg-destructive/22 px-2 text-[11px] font-medium text-destructive active:bg-destructive/35"
            >
              <Trash2 className="size-4" />
              <span>删除</span>
            </button>
          )}
        </div>
      )}

      <div ref={foregroundRef} className="relative bg-background will-change-transform">
        {children}
      </div>
    </div>
  )
}
