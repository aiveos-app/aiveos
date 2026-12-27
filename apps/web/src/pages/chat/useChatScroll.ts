import type { AgentItem, ConversationOperationSummary, PlanStep, Transcript } from '@aiveos/protocol'
import { type MutableRefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useRunnerApi } from '../../lib/api'
import type { ChatStore } from '../../lib/store'
import { PAGE_ITEMS } from './types'

export interface UseChatScrollOptions {
  threadId?: string
  chatStore: ChatStore
  loadedThread: MutableRefObject<string | null>
  items: AgentItem[]
  plan: PlanStep[]
  loading: boolean
  running: boolean
  visible: boolean
  inlineDispatchOperation: ConversationOperationSummary | undefined
}

export function useChatScroll({
  threadId,
  chatStore,
  loadedThread,
  items,
  plan,
  loading,
  running,
  visible,
  inlineDispatchOperation,
}: UseChatScrollOptions) {
  const api = useRunnerApi()

  const [hasOlder, setHasOlder] = useState(false)
  const [olderCursor, setOlderCursor] = useState<string | null>(null)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [olderError, setOlderError] = useState<string | null>(null)
  const [isAtBottom, setIsAtBottom] = useState(true)

  const scrollRef = useRef<HTMLDivElement>(null)
  const rememberedScrollTop = useRef(0)
  const rememberedScrollHeight = useRef(0)
  const restoreScroll = useRef(false)
  const pinnedToBottom = useRef(true)
  const initialScrollPending = useRef(false)

  const loadingOlderRef = useRef(false)
  const hasOlderRef = useRef(false)
  const olderCursorRef = useRef<string | null>(null)
  const partialTurn = useRef<string | null>(null)
  const olderErrorRef = useRef(false)
  const olderAnchor = useRef<{ height: number; top: number } | null>(null)

  const resetScrollState = useCallback(() => {
    setHasOlder(false)
    setOlderCursor(null)
    hasOlderRef.current = false
    olderCursorRef.current = null
    partialTurn.current = null
    olderErrorRef.current = false
    setOlderError(null)
    setLoadingOlder(false)
    loadingOlderRef.current = false
    olderAnchor.current = null
    rememberedScrollTop.current = 0
    rememberedScrollHeight.current = 0
    initialScrollPending.current = true
    pinnedToBottom.current = true
    setIsAtBottom(true)
  }, [])

  const applyInitialCursor = useCallback((transcript: Transcript) => {
    hasOlderRef.current = transcript.hasMore === true
    olderCursorRef.current = transcript.hasMore === true ? (transcript.nextCursor ?? null) : null
    partialTurn.current = transcript.turns[0]?.hasEarlierItems ? transcript.turns[0].id : null
    setHasOlder(hasOlderRef.current)
    setOlderCursor(olderCursorRef.current)
  }, [])

  const applyResyncCursor = useCallback((transcript: Transcript, gap: boolean) => {
    // Preserve a deeper cursor already loaded by the reader unless the latest page has a gap.
    if (gap || !olderCursorRef.current) {
      hasOlderRef.current = transcript.hasMore === true
      olderCursorRef.current = hasOlderRef.current ? (transcript.nextCursor ?? null) : null
      partialTurn.current = transcript.turns[0]?.hasEarlierItems ? transcript.turns[0].id : null
      setHasOlder(hasOlderRef.current)
      setOlderCursor(olderCursorRef.current)
    }
  }, [])

  const getExportTurnCursor = useCallback(
    (id: string) => (partialTurn.current === id ? (olderCursorRef.current ?? undefined) : undefined),
    [],
  )

  const loadOlder = useCallback(async () => {
    const el = scrollRef.current
    const cursor = olderCursorRef.current
    if (!threadId || !el || !cursor || loadingOlderRef.current) return

    loadingOlderRef.current = true
    olderErrorRef.current = false
    setLoadingOlder(true)
    setOlderError(null)

    try {
      const transcript = await api.session(threadId, { items: PAGE_ITEMS, cursor })
      if (loadedThread.current !== threadId || olderCursorRef.current !== cursor) return

      const anchor = scrollRef.current
      if (anchor?.clientHeight) olderAnchor.current = { height: anchor.scrollHeight, top: anchor.scrollTop }
      else if (rememberedScrollHeight.current) {
        olderAnchor.current = { height: rememberedScrollHeight.current, top: rememberedScrollTop.current }
      }

      const nextItems: AgentItem[] = transcript.turns.flatMap((turn) => turn.items)
      chatStore.getState().indexTurns(threadId, transcript.turns)
      chatStore.getState().mergeTurnTimes(threadId, transcript.turns)
      const added = chatStore.getState().prependTranscriptItems(threadId, nextItems)
      if (added === 0) olderAnchor.current = null

      hasOlderRef.current = transcript.hasMore === true
      const nextCursor = transcript.hasMore === true ? (transcript.nextCursor ?? null) : null
      olderCursorRef.current = added === 0 && nextCursor === cursor ? null : nextCursor
      partialTurn.current = transcript.turns[0]?.hasEarlierItems ? transcript.turns[0].id : null
      setHasOlder(hasOlderRef.current)
      setOlderCursor(olderCursorRef.current)
    } catch (err) {
      olderAnchor.current = null
      olderErrorRef.current = true
      setOlderError((err as Error).message)
    } finally {
      if (loadedThread.current === threadId) {
        loadingOlderRef.current = false
        setLoadingOlder(false)
      }
    }
  }, [api, chatStore, loadedThread, threadId])

  // Restore the reading position or keep pinned to the bottom before the browser paints.
  useLayoutEffect(() => {
    if (!visible) {
      restoreScroll.current = true
      return
    }
    const el = scrollRef.current
    if (!el?.clientHeight) return
    const anchor = olderAnchor.current
    olderAnchor.current = null
    if (anchor) {
      el.scrollTop = el.scrollHeight - anchor.height + anchor.top
    } else if (!initialScrollPending.current && pinnedToBottom.current) {
      el.scrollTop = el.scrollHeight
    } else if (restoreScroll.current && !initialScrollPending.current) {
      el.scrollTop = rememberedScrollTop.current
    }
    restoreScroll.current = false
    rememberedScrollHeight.current = el.scrollHeight
    rememberedScrollTop.current = el.scrollTop
  }, [items, plan, loading, running, visible, inlineDispatchOperation])

  // Keep asking until the transcript overflows on large displays.
  useEffect(() => {
    const el = scrollRef.current
    if (!visible || !el?.clientHeight || loadingOlder || !hasOlder || !olderCursor || olderError) return
    if (el.scrollHeight > el.clientHeight + 1) return
    void loadOlder()
  }, [items, loadingOlder, hasOlder, olderCursor, olderError, loadOlder, visible])

  const onScroll = useCallback(() => {
    const el = scrollRef.current
    if (!visible || !el?.clientHeight) return
    rememberedScrollHeight.current = el.scrollHeight
    rememberedScrollTop.current = el.scrollTop
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80
    pinnedToBottom.current = nearBottom
    setIsAtBottom(nearBottom)

    if (
      el.scrollTop < 160 &&
      !initialScrollPending.current &&
      hasOlderRef.current &&
      olderCursorRef.current &&
      !loadingOlderRef.current &&
      !olderErrorRef.current
    ) {
      void loadOlder()
    }
  }, [loadOlder, visible])

  const pinToBottom = useCallback(() => {
    pinnedToBottom.current = true
    setIsAtBottom(true)
    const el = scrollRef.current
    if (el?.clientHeight) {
      el.scrollTop = el.scrollHeight
      rememberedScrollHeight.current = el.scrollHeight
      rememberedScrollTop.current = el.scrollTop
    }
  }, [])

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    pinnedToBottom.current = true
    setIsAtBottom(true)
  }, [])

  useEffect(() => {
    const el = scrollRef.current
    if (!visible || !el?.clientHeight || !pinnedToBottom.current || !initialScrollPending.current) return

    let secondFrame = 0
    const firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        if (!scrollRef.current) return
        scrollRef.current.scrollTop = scrollRef.current.scrollHeight
        initialScrollPending.current = false
        pinnedToBottom.current = true
        setIsAtBottom(true)
      })
    })
    return () => {
      window.cancelAnimationFrame(firstFrame)
      if (secondFrame) window.cancelAnimationFrame(secondFrame)
    }
  }, [items, plan, loading, visible])

  useEffect(() => {
    if (!visible) return
    let frame = 0
    const unsubscribe = chatStore.subscribe((state, previous) => {
      if (state.streams === previous.streams || frame || initialScrollPending.current || !pinnedToBottom.current) return
      frame = window.requestAnimationFrame(() => {
        frame = 0
        const el = scrollRef.current
        if (pinnedToBottom.current && el?.clientHeight) el.scrollTop = el.scrollHeight
      })
    })
    return () => {
      unsubscribe()
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [chatStore, visible])

  useEffect(() => {
    if (!inlineDispatchOperation || !pinnedToBottom.current) return
    const el = scrollRef.current
    if (el?.clientHeight) el.scrollTop = el.scrollHeight
  }, [inlineDispatchOperation])

  return {
    scrollRef,
    hasOlder,
    olderCursor,
    loadingOlder,
    olderError,
    isAtBottom,
    loadOlder,
    onScroll,
    pinToBottom,
    scrollToBottom,
    resetScrollState,
    applyInitialCursor,
    applyResyncCursor,
    getExportTurnCursor,
  }
}
