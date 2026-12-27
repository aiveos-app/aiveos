import type { AgentItem } from '@aiveos/protocol'
import { createStore, useStore } from 'zustand'
import { runnerId } from './runner'
import { useRunnerId } from './runnerScope'
import { applyChatEvent } from './store/applyEvent'
import {
  dedupePrependedItems,
  hasContent,
  itemKey,
  MAX_STREAM_CHARS,
  mergeResyncedItems,
  withStreamedFallback as applyStreamedFallback,
} from './store/transcript'
import type { ChatState, LiveTurn, Stream, TurnTime } from './store/types'
import { createTurnIndex } from './turnIndex'

export type { Stream, TurnTime }

// ---------------------------------------------------------------- buffers
//
// Deltas arrive many times per second. Writing each one straight into the
// store would re-render the transcript per token and lock up a phone on long
// output, so they accumulate here and are flushed at most once per frame.

export function createChatStore(initialThreadId: string | null = null) {
  return createStore<ChatState>((set, get) => {
    /** Mutable working copy — never handed to React directly. */
    let workingItems: AgentItem[] = []
    const itemIndexMap = new Map<string, number>()
    const workingStreams = new Map<string, Stream>()
    const turnIndex = createTurnIndex()
    const turnErrorIds = new Map<string, string>()
    let itemsDirty = false
    let dirty = false
    let flushHandle: number | null = null
    let visible = true

    function rebuildItemIndex(): void {
      itemIndexMap.clear()
      for (let i = 0; i < workingItems.length; i++) {
        itemIndexMap.set(itemKey(workingItems[i]), i)
      }
    }

    /** Upsert by id in O(1), preserving insertion order. */
    function upsertItem(item: AgentItem): void {
      const key = itemKey(item)
      const index = itemIndexMap.get(key)
      if (index === undefined) {
        itemIndexMap.set(key, workingItems.length)
        workingItems.push(item)
      } else {
        workingItems[index] = item
      }
      itemsDirty = true
    }

    function appendDelta(itemId: string, channel: Stream['channel'], text: string): void {
      const existing = workingStreams.get(itemId)
      if (!existing) {
        workingStreams.set(itemId, { text, channel, hasText: text.trim().length > 0 })
        return
      }
      if (existing.text.length > MAX_STREAM_CHARS) return
      // Keep buffers immutable so a selector can skip unaffected rows.
      workingStreams.set(itemId, {
        channel: existing.channel,
        text: existing.text + text,
        hasText: existing.hasText || text.trim().length > 0,
      })
    }

    function withStreamedFallback(item: AgentItem): AgentItem {
      return applyStreamedFallback(item, workingStreams)
    }

    function materializeAndClearStreams(): void {
      if (workingStreams.size) {
        workingItems = workingItems.map((item) => {
          const completed = withStreamedFallback(item)
          if (completed !== item) itemsDirty = true
          return completed
        })
      }
      workingStreams.clear()
    }

    function streamsToRecord(): Record<string, Stream> {
      return Object.fromEntries(workingStreams)
    }

    const flush = () => {
      flushHandle = null
      if (!dirty) return
      dirty = false
      const items = itemsDirty ? [...workingItems] : get().items
      itemsDirty = false
      set((state) => ({
        items,
        streams: streamsToRecord(),
        streamVersion: state.streamVersion + 1,
      }))
    }

    const scheduleFlush = (deltaOnly = false) => {
      dirty = true
      // Keep collecting tokens for hidden conversations without continuously
      // re-rendering their Markdown. Item and turn events still publish snapshots.
      if (!visible && deltaOnly) return
      if (flushHandle !== null) return
      if (typeof requestAnimationFrame === 'function' && document.visibilityState === 'visible') {
        flushHandle = requestAnimationFrame(flush)
      } else {
        // Backgrounded tabs throttle rAF to a stop; fall back to a timer so the
        // transcript is up to date the moment the user returns.
        flushHandle = window.setTimeout(flush, 50)
      }
    }

    /**
     * Load a transcript snapshot into the store (used when opening a session).
     *
     * `live` carries the turn the transcript ended on when that turn is still
     * `inProgress`. It matters because the snapshot is loaded over HTTP while the
     * events for a running turn arrive over the socket, so the two can be missed:
     * a page reloaded mid-turn would otherwise land with `turnId: null`, and the
     * Composer's stop button returns early on a null turn id — the button renders,
     * looks enabled, and silently does nothing.
     *
     * Deliberately not defaulted to "the last turn": a finished turn's id would
     * make the stop button target work that is already over.
     */
    function loadTranscript(threadId: string, items: AgentItem[], live?: LiveTurn): void {
      if (threadId !== get().threadId) turnIndex.clear()
      workingItems = [...items]
      rebuildItemIndex()
      itemsDirty = false
      workingStreams.clear()
      set({
        threadId,
        items: [...workingItems],
        streams: {},
        plan: [],
        diff: '',
        // Cleared, not kept: nothing in a transcript carries usage (Codex's thread
        // record has no token counts and Claude has no thread record at all), so
        // after a reload the chip is empty until the next `usage.updated`. Showing
        // the previous session's numbers until then would be worse than showing
        // none, and `resyncTranscript` deliberately leaves this alone so a socket
        // blip mid-turn does not blank a figure that is still true.
        usage: null,
        retryNotice: null,
        // Cleared too, and it comes back on its own: opening a session replays
        // `commands.updated` from the provider's own record of the CLI's list.
        commands: [],
        turnId: live?.turnId ?? null,
        turnStatus: live?.turnStatus ?? null,
      })
    }

    /**
     * Adopt the end time a transcript page reports for its turns.
     *
     * Kept separate from `loadTranscript` because paging calls it too: an older
     * page brings turns the store never saw live. A turn the page gives no
     * `completedAt` for is left alone — if nothing ever stamped it, the actions
     * row renders without a clock rather than with a guess.
     */
    function mergeTurnTimes(threadId: string, turns: { id: string; completedAt?: number | null }[]): void {
      const state = get()
      // The response can land after the reader opened another conversation; item
      // ids are only unique within a thread, so times must not cross either.
      if (state.threadId !== threadId) return
      const next = { ...state.turnTimes }
      let changed = false
      for (const turn of turns) {
        if (typeof turn.completedAt !== 'number') continue
        next[turn.id] = { ...next[turn.id], completedAt: turn.completedAt }
        changed = true
      }
      if (changed) set({ turnTimes: next })
    }

    /**
     * Put an older page at the head of the transcript, after the user scrolled up
     * far enough to ask for it.
     *
     * Deduplicated by id: Codex can continue inside a turn, and the Claude cursor
     * counts from the newest end, so a turn that starts while the user is paging
     * shifts every later page by one and can overlap. Keeping the copy already on
     * screen is right — it may carry live text a re-read would not have.
     *
     * The thread id guards against late responses from a previous load.
     */
    function prependTranscriptItems(threadId: string, items: AgentItem[]): number {
      if (get().threadId !== threadId) return 0
      const fresh = dedupePrependedItems(workingItems, items)
      if (fresh.length === 0) return 0
      workingItems = [...fresh, ...workingItems]
      rebuildItemIndex()
      itemsDirty = false
      set({ items: [...workingItems] })
      return fresh.length
    }

    /**
     * Merge a fresh transcript snapshot into the transcript already on screen,
     * after the socket came back.
     */
    function resyncTranscript(
      threadId: string,
      items: AgentItem[],
      live?: LiveTurn,
      obsolete?: ReadonlySet<string>,
    ): void {
      if (get().threadId !== threadId) return
      workingItems = mergeResyncedItems(workingItems, items, obsolete)
      rebuildItemIndex()
      itemsDirty = false

      for (const item of items) {
        if (hasContent(item)) workingStreams.delete(itemKey(item))
      }

      set((state) => ({
        threadId,
        items: [...workingItems],
        streams: streamsToRecord(),
        streamVersion: state.streamVersion + 1,
        turnId: live?.turnId ?? null,
        turnStatus: live?.turnStatus ?? null,
      }))
    }

    const eventContext = {
      get,
      set: (partial: Partial<ChatState>) => set(partial),
      indexItem: turnIndex.indexItem,
      turnErrorIds,
      appendDelta,
      upsertItem,
      withStreamedFallback,
      deleteStream: (itemId: string) => {
        workingStreams.delete(itemId)
      },
      materializeAndClearStreams,
      scheduleFlush,
    }

    return {
      threadId: initialThreadId,
      items: [],
      streams: {},
      status: 'idle',
      turnId: null,
      turnStatus: null,
      retryNotice: null,
      plan: [],
      diff: '',
      usage: null,
      commands: [],
      turnTimes: {},
      turnTargets: {},
      streamVersion: 0,

      setVisible(nextVisible) {
        visible = nextVisible
        if (visible && dirty && flushHandle === null) flush()
      },

      reset(threadId) {
        turnIndex.clear()
        turnErrorIds.clear()
        workingItems = []
        itemIndexMap.clear()
        workingStreams.clear()
        itemsDirty = false
        dirty = false
        if (flushHandle !== null) {
          if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(flushHandle)
          clearTimeout(flushHandle)
          flushHandle = null
        }
        set({
          threadId,
          items: [],
          streams: {},
          status: 'idle',
          turnId: null,
          turnStatus: null,
          retryNotice: null,
          plan: [],
          diff: '',
          usage: null,
          commands: [],
          turnTimes: {},
          turnTargets: {},
          streamVersion: 0,
        })
      },

      indexTurns(threadId, turns) {
        const state = get()
        if (state.threadId !== threadId) return
        turnIndex.indexTurns(turns)
        const attributed = turns.filter((turn) => turn.provider)
        if (attributed.length) {
          const turnTargets = { ...state.turnTargets }
          for (const turn of attributed) {
            if (turn.provider) turnTargets[turn.id] = { provider: turn.provider, model: turn.model }
          }
          set({ turnTargets })
        }
      },
      turnIdOfItem: turnIndex.turnIdOfItem,
      applyEvent: (event) => applyChatEvent(eventContext, event),
      loadTranscript,
      mergeTurnTimes,
      prependTranscriptItems,
      resyncTranscript,
    }
  })
}

export type ChatStore = ReturnType<typeof createChatStore>
const mountedChats = createStore<ReadonlyMap<string, ChatStore>>(() => new Map())
const emptyChat = createChatStore()

export function registerChatStore(threadId: string, store: ChatStore, scope = runnerId): () => void {
  const key = JSON.stringify([scope, threadId])
  mountedChats.setState((stores) => new Map(stores).set(key, store), true)
  return () => {
    mountedChats.setState((stores) => {
      if (stores.get(key) !== store) return stores
      const next = new Map(stores)
      next.delete(key)
      return next
    }, true)
  }
}

export function useMountedChat<T>(threadId: string | undefined, selector: (state: ChatState) => T): T {
  const scope = useRunnerId()
  const key = threadId ? JSON.stringify([scope, threadId]) : undefined
  const store = useStore(mountedChats, (stores) => (key ? stores.get(key) : undefined))
  return useStore(store ?? emptyChat, selector)
}
