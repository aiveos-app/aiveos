import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MemoItem } from '@aiveos/protocol'
import { api } from './api'
import { clearMemoStore, useMemoStore } from './memos'
import { extractCardPreview } from '../components/memos/memoUiUtils'

const SAMPLE_MEMO: MemoItem = {
  id: 'memo_1',
  target: { type: 'session', runnerId: 'local', sessionId: 'sess-1' },
  targetKey: 'session:local:sess-1',
  targetSnapshot: { sessionTitle: 'Debug Login' },
  content: '# Auth checklist\n- [ ] Check cookie\n- [x] Verify JWT\nExtra note #auth',
  tags: ['auth'],
  pinned: false,
  done: false,
  createdAt: 1000,
  updatedAt: 2000,
}

describe('useMemoStore', () => {
  beforeEach(() => {
    clearMemoStore()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('loads index and updates target counts optimistically across create, update, toggleTaskLine, and delete', async () => {
    vi.spyOn(api, 'memoIndex').mockResolvedValue({
      byTargetKey: {},
      total: 0,
      open: 0,
    })
    vi.spyOn(api, 'createMemo').mockResolvedValue({ memo: SAMPLE_MEMO })
    vi.spyOn(api, 'updateMemo').mockImplementation(async (_id, patch) => ({
      memo: {
        ...SAMPLE_MEMO,
        ...(patch.content !== undefined ? { content: patch.content } : {}),
        ...(patch.done !== undefined ? { done: patch.done } : {}),
        updatedAt: 3000,
      },
    }))
    vi.spyOn(api, 'deleteMemo').mockResolvedValue({ ok: true })

    await useMemoStore.getState().loadIndex()
    expect(useMemoStore.getState().indexLoaded).toBe(true)

    const created = await useMemoStore.getState().createMemo({
      target: SAMPLE_MEMO.target,
      content: SAMPLE_MEMO.content,
    })
    expect(created.id).toBe('memo_1')
    expect(useMemoStore.getState().total).toBe(1)
    expect(useMemoStore.getState().open).toBe(1)
    expect(useMemoStore.getState().byTargetKey['session:local:sess-1']).toEqual({ total: 1, open: 1 })

    const toggled = await useMemoStore.getState().toggleTaskLine(created, 0)
    expect(toggled.content).toContain('- [x] Check cookie')

    await useMemoStore.getState().updateMemo('memo_1', { done: true })
    expect(useMemoStore.getState().open).toBe(0)
    expect(useMemoStore.getState().byTargetKey['session:local:sess-1']).toEqual({ total: 1, open: 0 })

    await useMemoStore.getState().deleteMemo('memo_1')
    expect(useMemoStore.getState().total).toBe(0)
    expect(useMemoStore.getState().byTargetKey['session:local:sess-1']).toBeUndefined()
  })

  it('extracts card title, interactive tasks, and snippet cleanly', () => {
    const preview = extractCardPreview(SAMPLE_MEMO.content)
    expect(preview.title).toBe('Auth checklist')
    expect(preview.tasks).toEqual([
      { index: 0, checked: false, text: 'Check cookie' },
      { index: 1, checked: true, text: 'Verify JWT' },
    ])
    expect(preview.snippet).toBe('Check cookie · Verify JWT')
  })
})
