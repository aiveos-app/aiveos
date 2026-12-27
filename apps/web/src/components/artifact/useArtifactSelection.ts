import { useCallback, useState, type RefObject } from 'react'
import type { ArtifactBlock } from '../../lib/artifacts'
import type { SelectionDraft } from './ArtifactBlockList'

export function useArtifactSelection({
  blocks,
  enabled,
  containerRef,
}: {
  blocks: ArtifactBlock[]
  enabled: boolean
  containerRef: RefObject<HTMLDivElement | null>
}) {
  const [floatingSelection, setFloatingSelection] = useState<SelectionDraft | null>(null)

  const handleMouseUp = useCallback(() => {
    if (!enabled || !containerRef.current) return
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed) {
      setFloatingSelection(null)
      return
    }
    const text = sel.toString().trim()
    if (text.length < 2) {
      setFloatingSelection(null)
      return
    }
    const anchor = sel.anchorNode
    const anchorEl = anchor instanceof HTMLElement ? anchor : anchor?.parentElement
    const blockEl = anchorEl?.closest<HTMLElement>('[data-artifact-block]')
    if (!blockEl || !containerRef.current.contains(blockEl)) {
      setFloatingSelection(null)
      return
    }
    const blockIndex = Number(blockEl.dataset.artifactBlock)
    if (!Number.isInteger(blockIndex)) return
    const block = blocks[blockIndex]
    const range = sel.getRangeAt(0)
    const rect = range.getBoundingClientRect()
    const hostRect = containerRef.current.getBoundingClientRect()
    setFloatingSelection({
      blockIndex,
      heading: block?.heading,
      quote: text.slice(0, 300),
      top: Math.max(8, rect.top - hostRect.top + containerRef.current.scrollTop - 38),
      left: Math.max(12, Math.min(rect.left - hostRect.left, Math.max(12, hostRect.width - 140))),
    })
  }, [blocks, containerRef, enabled])

  return {
    floatingSelection,
    clearFloatingSelection: useCallback(() => setFloatingSelection(null), []),
    handleMouseUp,
  }
}
