import { runnerPath } from '../runner'
import { discoveryRead, runnerRead } from '../runnerReads'
import { runnerWorkbenchSignal, workbenchRuntime } from '../runtime'

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export type RequestOptions = { hub?: boolean; management?: boolean }
export type RunnerRequestFn = <T>(path: string, init?: RequestInit, options?: RequestOptions) => Promise<T>

export function requestRunnerHttp(scope: string, path: string, init: RequestInit = {}) {
  return fetch(runnerPath(path, scope), {
    // The session lives in an httpOnly cookie.
    credentials: 'include',
    headers: init.body ? { 'Content-Type': 'application/json' } : undefined,
    ...init,
  })
}

export async function requestForRunner<T>(
  scope: string,
  path: string,
  init: RequestInit = {},
  options: RequestOptions = {},
): Promise<T> {
  // Scoped mobile navigation reloads the page. Bound Hub boot reads as well
  // as Runner discovery, without sharing the Runner's congestion/backoff.
  if (
    (!init.method || init.method === 'GET') &&
    ['/api/auth/mode', '/api/auth/me', '/api/hub', '/api/runners'].includes(path)
  ) {
    return discoveryRead(init.signal, (signal) => performRequest<T>(scope, path, { ...init, signal }, options), 'Hub')
  }
  if (
    scope &&
    !options.management &&
    !options.hub &&
    (!init.method || init.method === 'GET') &&
    (path === '/api/providers' || path === '/api/projects' || path.split('?')[0] === '/api/sessions')
  )
    return runnerRead(scope, init.signal, (signal) => performRequest<T>(scope, path, { ...init, signal }, options))
  return performRequest<T>(scope, path, init, options)
}

async function performRequest<T>(
  scope: string,
  path: string,
  init: RequestInit = {},
  options: RequestOptions = {},
): Promise<T> {
  // Hub-level endpoints: auth, mode detection and runner management. Everything
  // else belongs to the runner bound to this client. `hub: true` forces
  // the Hub even from a runner page (used for the separate Hub update row).
  const hubLevel =
    options.hub ||
    path.startsWith('/api/auth/') ||
    path === '/api/hub' ||
    path === '/api/runners' ||
    path.startsWith('/api/runners/')
  const availability = hubLevel || options.management ? undefined : runnerWorkbenchSignal(scope)
  availability?.throwIfAborted()
  if (availability) {
    init = { ...init, signal: init.signal ? AbortSignal.any([init.signal, availability]) : availability }
  }
  const transport = workbenchRuntime().transport
  const res =
    transport && (transport.handlesAllRequests || (scope && !hubLevel))
      ? await transport.request(hubLevel ? '' : scope, path, init, options.management)
      : await requestRunnerHttp(hubLevel ? '' : scope, path, init)

  if (res.status === 401) {
    throw new ApiError('unauthorized', 401, 'unauthorized')
  }

  const text = await res.text()
  let body: unknown = null
  if (text) {
    try {
      body = JSON.parse(text)
    } catch {
      body = text
    }
  }

  if (!res.ok) {
    const details = body && typeof body === 'object' ? (body as Record<string, unknown>) : undefined
    const error = typeof details?.error === 'string' ? details.error : undefined
    const code = typeof details?.code === 'string' ? details.code : error
    const message = typeof details?.message === 'string' ? details.message : (error ?? code ?? `HTTP ${res.status}`)
    throw new ApiError(message, res.status, code, details)
  }
  return body as T
}

export function requestHub<T>(path: string, init?: RequestInit) {
  return requestForRunner<T>('', path, init, { hub: true })
}

export const qs = (params: Record<string, string | number | boolean | undefined>) => {
  const search = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') search.set(k, String(v))
  }
  const s = search.toString()
  return s ? `?${s}` : ''
}
