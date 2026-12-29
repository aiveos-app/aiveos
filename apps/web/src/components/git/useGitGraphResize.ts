import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from 'react'

const STORAGE_KEY = 'aiveos.git.graphRatio.v1'
export const DEFAULT_GRAPH_RATIO = 1 / 3
const MIN_RATIO = 0.15
const MAX_RATIO = 0.8

function clampRatio(value: number): number {
  return Math.min(MAX_RATIO, Math.max(MIN_RATIO, value))
}

function readStoredRatio(): number {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    const parsed = raw ? Number(raw) : Number.NaN
    return Number.isFinite(parsed) ? clampRatio(parsed) : DEFAULT_GRAPH_RATIO
  } catch {
    return DEFAULT_GRAPH_RATIO
  }
}

function saveRatio(value: number): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, value.toFixed(4))
  } catch {
    // Storage may be unavailable in locked-down webviews.
  }
}

export function useGitGraphResize() {
  const splitRef = useRef<HTMLDivElement>(null)
  const graphRef = useRef<HTMLElement>(null)
  const [ratio, setRatio] = useState(readStoredRatio)
  const [dragging, setDragging] = useState(false)
  const cleanupRef = useRef<(() => void) | null>(null)
  const frame = useRef<number | null>(null)

  const commitRatio = (next: number) => {
    const clamped = clampRatio(next)
    setRatio(clamped)
    saveRatio(clamped)
  }

  useEffect(
    () => () => {
      cleanupRef.current?.()
      if (frame.current !== null) cancelAnimationFrame(frame.current)
    },
    [],
  )

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    const totalHeight = splitRef.current?.getBoundingClientRect().height ?? 0
    const startHeight = graphRef.current?.getBoundingClientRect().height ?? totalHeight * ratio
    if (totalHeight <= 0) return

    cleanupRef.current?.()
    const startY = event.clientY
    let liveRatio: number | null = null
    setDragging(true)
    const prevCursor = document.body.style.cursor
    const prevSelect = document.body.style.userSelect
    document.body.style.cursor = 'row-resize'
    document.body.style.userSelect = 'none'

    const finish = (save: boolean) => {
      cleanupRef.current = null
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      if (frame.current !== null) cancelAnimationFrame(frame.current)
      frame.current = null
      document.body.style.cursor = prevCursor
      document.body.style.userSelect = prevSelect
      setDragging(false)
      splitRef.current?.style.removeProperty('--git-graph-live-height')
      if (save && liveRatio !== null) commitRatio(liveRatio)
    }

    const onMove = (moveEvent: globalThis.PointerEvent) => {
      const nextHeight = startHeight + (startY - moveEvent.clientY)
      liveRatio = clampRatio(nextHeight / totalHeight)
      if (frame.current !== null) return
      frame.current = requestAnimationFrame(() => {
        frame.current = null
        if (liveRatio !== null) {
          splitRef.current?.style.setProperty('--git-graph-live-height', `${(liveRatio * 100).toFixed(2)}%`)
        }
      })
    }

    const onUp = () => finish(true)
    const onCancel = () => finish(false)

    cleanupRef.current = () => finish(false)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault()
    commitRatio(ratio + (event.key === 'ArrowUp' ? 0.05 : -0.05))
  }

  return {
    splitRef,
    graphRef,
    ratio,
    dragging,
    resetRatio: () => commitRatio(DEFAULT_GRAPH_RATIO),
    handleProps: {
      onPointerDown,
      onDoubleClick: () => commitRatio(DEFAULT_GRAPH_RATIO),
      onKeyDown,
    },
  }
}
