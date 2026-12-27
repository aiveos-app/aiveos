import type { ProviderId } from '@aiveos/protocol'

/** `'all'` is a first-class value, not "no provider selected". */
export type ProviderFilter = 'all' | ProviderId

const FILTER_STORAGE_KEY = 'aiveos.sessionProviderFilter'

/**
 * How long typing settles before the list is refetched.
 */
export const SEARCH_DEBOUNCE_MS = 250
export const SESSION_LIMIT = 60

// Read at module scope, not in an effect, so the first paint already shows the
// remembered filter. Reading it after mount would render "全部" and then swap
// to the real selection on the next frame.
export function readStoredFilter(): ProviderFilter {
  try {
    return (globalThis.localStorage?.getItem(FILTER_STORAGE_KEY) as ProviderFilter) || 'all'
  } catch {
    // Private browsing and locked-down WebViews may reject storage reads.
    return 'all'
  }
}

export function persistFilter(filter: ProviderFilter): void {
  try {
    globalThis.localStorage?.setItem(FILTER_STORAGE_KEY, filter)
  } catch {
    // …and writes. A filter that does not survive a reload is not worth an error.
  }
}

/** Which list this position belongs to — the rows only mean the same thing
 *  under the same filter and the same project. */
export function listKey(cwd: string | undefined, archived: boolean, provider: ProviderFilter): string {
  return `${cwd ?? ''}|${archived}|${provider}`
}

/**
 * Where the list was scrolled to, remembered across a detour into a chat.
 */
export type ListScroll = { key: string; id: string | null; offset: number; top: number }

let listScroll: ListScroll | null = null

export function getListScroll(): ListScroll | null {
  return listScroll
}

export function setListScroll(next: ListScroll | null): void {
  listScroll = next
}
