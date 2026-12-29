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
  const drag = useRef<{ startY: number; startHeight: number; totalHeight: number } | null>(null)
  const liveRatio = useRef<number | null>(null)
  const frame = useRef<number | null>(null)

  const commitRatio = (next: number) => {
    const clamped = clampRatio(next)
    setRatio(clamped)
    saveRatio(clamped)
  }

  const finishDrag = (save: boolean) => {
    const finalRatio = liveRatio.current
    if (frame.current !== null) cancelAnimationFrame(frame.current)
    frame.current = null
    drag.current = null
    liveRatio.current = null
    splitRef.current?.style.removeProperty('--git-graph-live-height')
    if (save && finalRatio !== null) commitRatio(finalRatio)
  }

  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current)
    },
    [],
  )

  const onPointerDown = (event: PointerEvent<HTMLHRElement>) => {
    if (event.button !== 0) return
    const totalHeight = splitRef.current?.getBoundingClientRect().height ?? 0
    const startHeight = graphRef.current?.getBoundingClientRect().height ?? totalHeight * ratio
    if (totalHeight <= 0) return
    drag.current = { startY: event.clientY, startHeight, totalHeight }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const onPointerMove = (event: PointerEvent<HTMLHRElement>) => {
    const state = drag.current
    if (!state) return
    const nextHeight = state.startHeight + (state.startY - event.clientY)
    liveRatio.current = clampRatio(nextHeight / state.totalHeight)
    if (frame.current !== null) return
    frame.current = requestAnimationFrame(() => {
      frame.current = null
      if (liveRatio.current !== null) {
        splitRef.current?.style.setProperty('--git-graph-live-height', `${(liveRatio.current * 100).toFixed(2)}%`)
      }
    })
  }

  const onKeyDown = (event: KeyboardEvent<HTMLHRElement>) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault()
    commitRatio(ratio + (event.key === 'ArrowUp' ? 0.05 : -0.05))
  }

  return {
    splitRef,
    graphRef,
    ratio,
    resetRatio: () => commitRatio(DEFAULT_GRAPH_RATIO),
    handleProps: {
      onPointerDown,
      onPointerMove,
      onPointerUp: () => finishDrag(true),
      onPointerCancel: () => finishDrag(false),
      onLostPointerCapture: () => finishDrag(false),
      onDoubleClick: () => commitRatio(DEFAULT_GRAPH_RATIO),
      onKeyDown,
    },
  }
}
