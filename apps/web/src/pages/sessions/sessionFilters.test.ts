import type { SessionSummary } from '@aiveos/protocol'
import { describe, expect, it } from 'vitest'
import {
  countSessionStatuses,
  filterAndSortSessions,
  isNeedsAttention,
  matchesLocalSearch,
  mergeSearchResults,
} from './sessionFilters'

function makeSession(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: 's1',
    provider: 'codex',
    title: 'Default title',
    preview: 'Default preview',
    cwd: 'D:\\code\\dyb\\vibemobile',
    status: 'idle',
    needsAttention: false,
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  }
}

describe('sessionFilters', () => {
  it('matches local search across title, preview, and project directory name', () => {
    const row = makeSession({
      title: 'Fix mobile header',
      preview: 'Add pull to refresh gesture',
      cwd: 'D:\\code\\dyb\\faiveos-mobile',
    })
    expect(matchesLocalSearch(row, 'HEADER')).toBe(true)
    expect(matchesLocalSearch(row, 'refresh')).toBe(true)
    expect(matchesLocalSearch(row, 'faiveos')).toBe(true)
    expect(matchesLocalSearch(row, 'zzzz-no-such-session')).toBe(false)
  })

  it('merges server and local hits without duplicates and keeps empty results empty', () => {
    const a = makeSession({ id: 'a', title: 'Alpha', cwd: '/repo/mobile' })
    const b = makeSession({ id: 'b', title: 'Beta', preview: 'touch swipe', cwd: '/repo/web' })
    const merged = mergeSearchResults({
      activeSearch: 'mobile',
      settledQuery: 'mobile',
      serverSessions: [a],
      baseSessions: [a, b],
    })
    expect(merged.map((s) => s.id)).toEqual(['a'])

    const previewHit = mergeSearchResults({
      activeSearch: 'swipe',
      settledQuery: 'swipe',
      serverSessions: [],
      baseSessions: [a, b],
    })
    expect(previewHit.map((s) => s.id)).toEqual(['b'])

    const miss = mergeSearchResults({
      activeSearch: 'zzzz-no-such-session-zzzz',
      settledQuery: 'zzzz-no-such-session-zzzz',
      serverSessions: [],
      baseSessions: [a, b],
    })
    expect(miss).toEqual([])
  })

  it('counts attention, working, and unread sessions accurately', () => {
    const rows = [
      makeSession({ id: '1', status: 'waitingApproval' }),
      makeSession({ id: '2', status: 'working' }),
      makeSession({ id: '3', status: 'idle', needsAttention: true }),
      makeSession({ id: '4', status: 'idle' }),
    ]
    expect(isNeedsAttention(rows[0])).toBe(true)
    expect(isNeedsAttention(rows[2])).toBe(true)
    expect(countSessionStatuses(rows, new Set(['2', '4']))).toEqual({
      attentionCount: 2,
      workingCount: 1,
      unreadCount: 2,
    })
  })

  it('filters by status and keeps pinned sessions ahead of recency order', () => {
    const rows = [
      makeSession({ id: 'old-pinned', pinned: true, updatedAt: 100 }),
      makeSession({ id: 'new-idle', updatedAt: 500 }),
      makeSession({ id: 'mid-working', status: 'working', updatedAt: 300 }),
    ]
    expect(filterAndSortSessions(rows, 'all', new Set()).map((s) => s.id)).toEqual([
      'old-pinned',
      'new-idle',
      'mid-working',
    ])
    expect(filterAndSortSessions(rows, 'working', new Set()).map((s) => s.id)).toEqual(['mid-working'])
  })
})
