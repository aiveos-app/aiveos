import { isMemoVaultLockedError, isMemoVaultUninitializedError } from './memoStoreHelpers'
import { workbenchNamespace } from './runtime'

let controller = new AbortController()
let accessLost: ((state: 'locked' | 'uninitialized') => void) | undefined

export function onMemoAccessLost(listener: NonNullable<typeof accessLost>) {
  accessLost = listener
}

export function notifyMemoAccessLost() {
  accessLost?.('locked')
}

/** A generation spans one account and one vault unlock. Cancel both transport and delayed continuations. */
export function memoSessionSignal(): AbortSignal {
  return controller.signal
}

export function invalidateMemoSession() {
  const previous = controller
  controller = new AbortController()
  previous.abort()
}

export async function inMemoSession<T>(result: Promise<T>, signal = memoSessionSignal()): Promise<T> {
  try {
    const value = await result
    signal.throwIfAborted()
    return value
  } catch (err) {
    signal.throwIfAborted()
    if (isMemoVaultLockedError(err)) accessLost?.(isMemoVaultUninitializedError(err) ? 'uninitialized' : 'locked')
    throw err
  }
}

export function memoRequestInit(init: RequestInit = {}): RequestInit {
  const session = memoSessionSignal()
  const namespace = workbenchNamespace()
  const headers = new Headers(init.headers)
  if (namespace) headers.set('X-AiveOS-Memo-Scope', encodeURIComponent(namespace))
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  return {
    ...init,
    headers,
    signal: AbortSignal.any([session, AbortSignal.timeout(30_000), ...(init.signal ? [init.signal] : [])]),
  }
}
