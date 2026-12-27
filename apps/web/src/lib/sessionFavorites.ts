import type { SessionFavorite } from '@aiveos/protocol'
import { create } from 'zustand'
import { registerLogoutCleanup } from './runtime'

export const useSessionFavorites = create<{
  saved: Map<string, SessionFavorite[]>
  supported: Set<string>
  pending: Map<string, SessionFavorite | null>
  error?: string
}>(() => ({ saved: new Map(), supported: new Set(), pending: new Map() }))

export function receiveFavorites(scope: string, favorites: SessionFavorite[]) {
  const sorted = [...favorites].sort((a, b) => b.favoritedAt - a.favoritedAt)
  useSessionFavorites.setState(({ saved, supported }) => ({
    saved: new Map(saved).set(scope, sorted),
    supported: new Set(supported).add(scope),
  }))
}

export function receiveFavorite(scope: string, id: string, favorite: SessionFavorite | null) {
  useSessionFavorites.setState(({ saved, supported }) => {
    const nextList = (saved.get(scope) ?? []).filter((item) => item.id !== id)
    if (favorite) nextList.unshift(favorite)
    nextList.sort((a, b) => b.favoritedAt - a.favoritedAt)
    return {
      saved: new Map(saved).set(scope, nextList),
      supported: new Set(supported).add(scope),
    }
  })
}

export function clearSessionFavorites() {
  useSessionFavorites.setState({ saved: new Map(), supported: new Set(), pending: new Map(), error: undefined })
}

registerLogoutCleanup(clearSessionFavorites)
