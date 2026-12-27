import type { SessionColor } from '@aiveos/protocol'
import { create } from 'zustand'
import { registerLogoutCleanup } from './runtime'

export const useColors = create<{
  saved: Map<string, Map<string, SessionColor>>
  pending: Map<string, SessionColor | null>
  error?: string
}>(() => ({ saved: new Map(), pending: new Map() }))

export function receiveColors(scope: string, colors: Record<string, SessionColor>) {
  useColors.setState(({ saved }) => ({ saved: new Map(saved).set(scope, new Map(Object.entries(colors))) }))
}

export function receiveColor(scope: string, id: string, color: SessionColor | null) {
  useColors.setState(({ saved }) => {
    const entries = new Map(saved.get(scope))
    if (color) entries.set(id, color)
    else entries.delete(id)
    return { saved: new Map(saved).set(scope, entries) }
  })
}

export function useSessionColor(scope: string, id: string) {
  const key = JSON.stringify([scope, id])
  return useColors(({ saved, pending }) => (pending.has(key) ? pending.get(key) : saved.get(scope)?.get(id)))
}

export function clearSessionColors() {
  useColors.setState({ saved: new Map(), pending: new Map(), error: undefined })
}

registerLogoutCleanup(clearSessionColors)
