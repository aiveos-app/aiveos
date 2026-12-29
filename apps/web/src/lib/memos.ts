import {
  memoTargetKey,
  toggleMarkdownTaskLine,
  type CreateMemoRequest,
  type MemoIndexEntry,
  type MemoItem,
  type MemoTarget,
  type MemoTargetSnapshot,
  type UpdateMemoRequest,
} from '@aiveos/protocol'
import { create } from 'zustand'
import { api } from './api'
import { registerLogoutCleanup } from './runtime'

export type MemoSheetRequest =
  | {
      mode: 'target'
      target: MemoTarget
      targetSnapshot?: MemoTargetSnapshot
      /** Optional cascade context when opening from a session. */
      cascade?: { runnerId: string; projectPath?: string; sessionId?: string }
    }
  | {
      mode: 'memo'
      memoId: string
      initialMemo?: MemoItem
    }
  | {
      mode: 'create'
      target: MemoTarget
      targetSnapshot?: MemoTargetSnapshot
      initialTitle?: string
      initialContent?: string
    }
  | {
      mode: 'all'
    }

interface MemoStoreState {
  byTargetKey: Record<string, MemoIndexEntry>
  total: number
  open: number
  indexLoaded: boolean
  indexLoading: boolean
  revision: number
  /** Lightweight cache of recently touched memos so open tabs & sheets stay in sync. */
  cache: Record<string, MemoItem>
  sheet: MemoSheetRequest | null
  error: string | null

  loadIndex: (force?: boolean) => Promise<void>
  openTargetSheet: (
    target: MemoTarget,
    targetSnapshot?: MemoTargetSnapshot,
    cascade?: { runnerId: string; projectPath?: string; sessionId?: string },
  ) => void
  openMemoSheet: (memoId: string, initialMemo?: MemoItem) => void
  openCreateSheet: (opts: {
    target: MemoTarget
    targetSnapshot?: MemoTargetSnapshot
    initialTitle?: string
    initialContent?: string
  }) => void
  openAllSheet: () => void
  closeSheet: () => void

  createMemo: (body: CreateMemoRequest) => Promise<MemoItem>
  updateMemo: (id: string, body: UpdateMemoRequest) => Promise<MemoItem>
  deleteMemo: (id: string) => Promise<void>
  toggleTaskLine: (memo: MemoItem, taskIndex: number) => Promise<MemoItem>
  rememberMemos: (items: MemoItem[]) => void
  clearError: () => void
}

let inflightIndex: Promise<void> | null = null
const MAX_CACHE_ENTRIES = 200

function trimCache(cache: Record<string, MemoItem>): Record<string, MemoItem> {
  const keys = Object.keys(cache)
  if (keys.length <= MAX_CACHE_ENTRIES) return cache
  const sorted = keys.sort((a, b) => (cache[b]?.updatedAt ?? 0) - (cache[a]?.updatedAt ?? 0))
  const next: Record<string, MemoItem> = {}
  for (const key of sorted.slice(0, MAX_CACHE_ENTRIES)) next[key] = cache[key]
  return next
}

function applyIndexDelta(
  state: Pick<MemoStoreState, 'byTargetKey' | 'total' | 'open'>,
  prev: MemoItem | undefined,
  next: MemoItem | undefined,
): Pick<MemoStoreState, 'byTargetKey' | 'total' | 'open'> {
  const byTargetKey = { ...state.byTargetKey }
  let total = state.total
  let open = state.open

  const adjust = (key: string, totalDelta: number, openDelta: number) => {
    const cur = byTargetKey[key] ?? { total: 0, open: 0 }
    const nextTotal = Math.max(0, cur.total + totalDelta)
    const nextOpen = Math.max(0, cur.open + openDelta)
    if (nextTotal === 0) delete byTargetKey[key]
    else byTargetKey[key] = { total: nextTotal, open: nextOpen }
    total = Math.max(0, total + totalDelta)
    open = Math.max(0, open + openDelta)
  }

  if (prev) adjust(prev.targetKey, -1, prev.done ? 0 : -1)
  if (next) adjust(next.targetKey, 1, next.done ? 0 : 1)
  return { byTargetKey, total, open }
}

export const useMemoStore = create<MemoStoreState>((set, get) => ({
  byTargetKey: {},
  total: 0,
  open: 0,
  indexLoaded: false,
  indexLoading: false,
  revision: 0,
  cache: {},
  sheet: null,
  error: null,

  async loadIndex(force = false) {
    if (!force && get().indexLoaded) return
    if (inflightIndex) return inflightIndex
    set({ indexLoading: true })
    inflightIndex = api
      .memoIndex()
      .then((res) => {
        set({
          byTargetKey: res.byTargetKey,
          total: res.total,
          open: res.open,
          indexLoaded: true,
          indexLoading: false,
        })
      })
      .catch(() => {
        set({ indexLoading: false })
      })
      .finally(() => {
        inflightIndex = null
      })
    return inflightIndex
  },

  openTargetSheet: (target, targetSnapshot, cascade) =>
    set({ sheet: { mode: 'target', target, targetSnapshot, cascade }, error: null }),
  openMemoSheet: (memoId, initialMemo) =>
    set((s) => ({
      sheet: { mode: 'memo', memoId, initialMemo },
      cache: initialMemo ? trimCache({ ...s.cache, [memoId]: initialMemo }) : s.cache,
      error: null,
    })),
  openCreateSheet: ({ target, targetSnapshot, initialTitle, initialContent }) =>
    set({
      sheet: { mode: 'create', target, targetSnapshot, initialTitle, initialContent },
      error: null,
    }),
  openAllSheet: () => set({ sheet: { mode: 'all' }, error: null }),
  closeSheet: () => set({ sheet: null }),

  async createMemo(body) {
    set({ error: null })
    const { memo } = await api.createMemo(body)
    set((s) => ({
      ...applyIndexDelta(s, undefined, memo),
      cache: trimCache({ ...s.cache, [memo.id]: memo }),
      revision: s.revision + 1,
    }))
    return memo
  },

  async updateMemo(id, body) {
    set({ error: null })
    const previous = get().cache[id]
    const { memo } = await api.updateMemo(id, body)
    set((s) => ({
      ...(previous ? applyIndexDelta(s, previous, memo) : {}),
      cache: trimCache({ ...s.cache, [memo.id]: memo }),
      revision: s.revision + 1,
    }))
    if (!previous) void get().loadIndex(true)
    return memo
  },

  async deleteMemo(id) {
    set({ error: null })
    const previous = get().cache[id]
    await api.deleteMemo(id)
    set((s) => {
      const nextCache = { ...s.cache }
      delete nextCache[id]
      return {
        ...(previous ? applyIndexDelta(s, previous, undefined) : {}),
        cache: nextCache,
        revision: s.revision + 1,
      }
    })
    if (!previous) void get().loadIndex(true)
  },

  async toggleTaskLine(memo, taskIndex) {
    const nextContent = toggleMarkdownTaskLine(memo.content, taskIndex)
    if (nextContent === memo.content) return memo
    return get().updateMemo(memo.id, { content: nextContent })
  },

  rememberMemos: (items) => {
    if (!items.length) return
    set((s) => {
      const next = { ...s.cache }
      for (const item of items) next[item.id] = item
      return { cache: trimCache(next) }
    })
  },

  clearError: () => set({ error: null }),
}))

const EMPTY_COUNT: MemoIndexEntry = { total: 0, open: 0 }

export function useMemoTargetCount(target: MemoTarget | string | null | undefined): MemoIndexEntry {
  const key = typeof target === 'string' ? target : target ? memoTargetKey(target) : ''
  return useMemoStore((s) => (key ? (s.byTargetKey[key] ?? EMPTY_COUNT) : EMPTY_COUNT))
}

export function clearMemoStore() {
  inflightIndex = null
  useMemoStore.setState({
    byTargetKey: {},
    total: 0,
    open: 0,
    indexLoaded: false,
    indexLoading: false,
    revision: 0,
    cache: {},
    sheet: null,
    error: null,
  })
}

registerLogoutCleanup(clearMemoStore)
