/** Runner scope is part of the URL, so bookmarks and separate tabs cannot drift. */
export function scopeFromPath(pathname: string): string {
  return /^\/r\/([a-zA-Z0-9_-]{1,64})(?:\/|$)/.exec(pathname)?.[1] ?? ''
}

/**
 * Current router path/search/hash, honoring hash routing (`#/...`) when running
 * inside a packaged native shell (Capacitor / Electron) where `location.pathname`
 * stays at `/`.
 */
export function currentRouteLocation(): { pathname: string; search: string; hash: string } {
  if (typeof location === 'undefined') return { pathname: '/', search: '', hash: '' }
  if (location.hash.startsWith('#/')) {
    const parsed = new URL(location.hash.slice(1), 'http://localhost')
    return { pathname: parsed.pathname, search: parsed.search, hash: parsed.hash }
  }
  return { pathname: location.pathname, search: location.search, hash: location.hash }
}

/**
 * Everything after `/r/<scope>` — the path a runner switch must keep.
 *
 * Deliberately takes the pathname rather than reading `location` here: the
 * suffix at *switch time* is what matters. React Router changes the URL with
 * pushState and does not reload the module, so a value captured at import time
 * is the URL the tab was opened with, not the page the user is looking at.
 */
export function pathAfterScope(pathname: string, search = '', hash = ''): string {
  const scope = scopeFromPath(pathname)
  const base = scope ? `/r/${scope}` : ''
  const rest = pathname.slice(base.length) || '/'
  return `${rest.startsWith('/') ? rest : `/${rest}`}${search}${hash}`
}

/** Full URL for the same page on another runner. Read at call time, not import. */
export function runnerSwitchUrl(id: string): string {
  const current = currentRouteLocation()
  const suffix = pathAfterScope(current.pathname, current.search, current.hash)
  return `/r/${encodeURIComponent(id)}${suffix}`
}

export const runnerId = typeof location === 'undefined' ? '' : scopeFromPath(currentRouteLocation().pathname)
export const runnerBase = runnerId ? `/r/${runnerId}` : ''
export const runnerPath = (path: string, scope = runnerId) => (scope ? `/r/${encodeURIComponent(scope)}${path}` : path)
export const runnerStorageKey = (key: string, scope = runnerId) => (scope ? `${key}.${scope}` : key)

export type { RunnerInfo } from '@aiveos/protocol'
