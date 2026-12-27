import { filePathKey } from '../../../lib/fileLink'

export type TerminalMeta<Status extends string = string> = {
  status: Status
  label: string
  shell: string
  pid?: number
}
export type TerminalScope = { runnerId: string; cwd: string }

export interface TerminalTabLike {
  id: string
  cwd?: string
  shell?: string
  customTitle?: string
  runnerId?: string
}

export const TERMINAL_TOOLBAR_BUTTON =
  'flex h-6 shrink-0 items-center justify-center gap-1 rounded px-1.5 text-xs text-muted-foreground hover:bg-secondary hover:text-foreground'

export function directoryName(cwd: string) {
  return cwd.split(/[\\/]/).filter(Boolean).at(-1) || cwd || '工作区'
}

export function shellName(shell: string) {
  return (
    shell
      .split(/[\\/]/)
      .pop()
      ?.replace(/\.exe$/i, '') || 'Shell'
  )
}

export function terminalScopeKey(runnerId: string, cwd: string) {
  return JSON.stringify([runnerId, filePathKey(cwd)])
}
