/** Shared page-level contracts injected from App into desktop shell components. */
import type { RunnerInfo } from '@aiveos/protocol'

export interface SettingsRunnerTarget {
  runners: readonly RunnerInfo[]
  onSelectRunner: (runnerId: string) => void
  onRunnerRemoved: (runnerId: string) => void
}

export type TerminalStatus = 'connecting' | 'open' | 'exited' | 'error'

export interface TerminalPageProps {
  terminalKey?: string
  initialCwd?: string
  initialShell?: string
  embedded?: boolean
  visible?: boolean
  inputEnabled?: boolean
  touchControls?: boolean
  autoFocus?: boolean
  onStatusChange?: (status: TerminalStatus, label: string, cwd: string, shell: string, pid?: number) => void
}
