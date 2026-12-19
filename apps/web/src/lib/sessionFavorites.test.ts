import { afterEach, describe, expect, it } from 'vitest'
import { clearSessionFavorites, receiveFavorite, receiveFavorites, useSessionFavorites } from './sessionFavorites'

afterEach(() => {
  clearSessionFavorites()
})

describe('sessionFavorites store', () => {
  it('stores per-scope server snapshots sorted by favoritedAt desc and handles incremental broadcasts', () => {
    receiveFavorites('local', [
      { id: 's1', provider: 'codex', title: 'Older', createdAt: 10, updatedAt: 10, favoritedAt: 100 },
      { id: 's2', provider: 'claude', title: 'Newer', createdAt: 20, updatedAt: 20, favoritedAt: 200 },
    ])

    const state = useSessionFavorites.getState()
    expect(state.supported.has('local')).toBe(true)
    expect(state.saved.get('local')?.map((s) => s.id)).toEqual(['s2', 's1'])

    // Add a third favorite via broadcast
    receiveFavorite('local', 's3', {
      id: 's3',
      provider: 'opencode',
      title: 'Newest',
      createdAt: 30,
      updatedAt: 30,
      favoritedAt: 300,
    })
    expect(
      useSessionFavorites
        .getState()
        .saved.get('local')
        ?.map((s) => s.id),
    ).toEqual(['s3', 's2', 's1'])

    // Remove s2 via broadcast
    receiveFavorite('local', 's2', null)
    expect(
      useSessionFavorites
        .getState()
        .saved.get('local')
        ?.map((s) => s.id),
    ).toEqual(['s3', 's1'])
  })
})
