import { filePathKey } from '../fileLink'
import { runnerId } from '../runner'
import { terminalSessionKey } from '../terminalSession'
import type { TerminalTab, WorkbenchState } from './types'

export function createTerminal(
  state: WorkbenchState,
  cwd?: string,
  shell?: string,
  scope?: string,
): Partial<WorkbenchState> {
  const nextNum =
    state.terminals.reduce((max, term) => {
      const match = term.id.match(/^term-(\d+)$/)
      return match ? Math.max(max, Number(match[1])) : max
    }, 0) + 1
  const created: TerminalTab = {
    id: `term-${nextNum}`,
    title: `终端 ${nextNum}`,
    runnerId: scope,
    cwd,
    shell,
    lastSelected: Math.max(0, ...state.terminals.map((term) => term.lastSelected ?? 0)) + 1,
  }
  // A closed tab's ID may be reused; it must never attach its predecessor's shell.
  try {
    globalThis.sessionStorage?.removeItem(terminalSessionKey(scope ?? runnerId, created.id))
  } catch {
    // Storage may be unavailable.
  }
  return { terminals: [...state.terminals, created], activeTerminalId: created.id, terminalOpen: true }
}

export function activateTerminal(state: WorkbenchState, id: string): Partial<WorkbenchState> {
  if (!state.terminals.some((term) => term.id === id)) return {}
  if (state.activeTerminalId === id) return { terminalOpen: true }
  const lastSelected = Math.max(0, ...state.terminals.map((term) => term.lastSelected ?? 0)) + 1
  return {
    activeTerminalId: id,
    terminalOpen: true,
    terminals: state.terminals.map((term) => (term.id === id ? { ...term, lastSelected } : term)),
  }
}

export function openTerminalForState(state: WorkbenchState, cwd: string, scope?: string): Partial<WorkbenchState> {
  const key = filePathKey(cwd)
  const candidates = state.terminals.filter(
    (term) => term.runnerId === scope && term.cwd && filePathKey(term.cwd) === key,
  )
  const current = candidates.find((term) => term.id === state.activeTerminalId)
  const existing = current ?? candidates.sort((a, b) => (b.lastSelected ?? 0) - (a.lastSelected ?? 0))[0]
  return existing ? activateTerminal(state, existing.id) : createTerminal(state, cwd, undefined, scope)
}

export function closeTerminalState(state: WorkbenchState, id: string): Partial<WorkbenchState> {
  if (state.terminals.length <= 1) {
    return { terminalOpen: false }
  }
  const index = state.terminals.findIndex((t) => t.id === id)
  if (index === -1) return {}
  const terminals = state.terminals.filter((t) => t.id !== id)
  const closing = state.terminals[index]
  const key = filePathKey(closing.cwd ?? '')
  const sameScope = terminals
    .filter((term) => term.runnerId === closing.runnerId && filePathKey(term.cwd ?? '') === key)
    .sort((a, b) => (b.lastSelected ?? 0) - (a.lastSelected ?? 0))
  const activeTerminalId =
    state.activeTerminalId === id
      ? (sameScope[0] ?? terminals[Math.min(index, terminals.length - 1)]).id
      : state.activeTerminalId
  return { terminals, activeTerminalId }
}
