import { runnerStorageKey } from './runner'

/** Scoped sessionStorage key for reattaching to the same shell after a reload. */
export function terminalSessionKey(runnerId: string, terminalKey?: string) {
  const base = 'aiveos.terminalId'
  return runnerStorageKey(terminalKey ? `${base}.${terminalKey}` : base, runnerId)
}
