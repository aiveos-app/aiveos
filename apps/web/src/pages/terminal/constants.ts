export type ServerMessage =
  | { type: 'ready'; id: string; shell: string; cwd: string; attached: boolean; pid?: number }
  | { type: 'snapshot'; data: string }
  | { type: 'output'; data: string }
  | { type: 'exit'; exitCode: number }
  | { type: 'error'; message: string }
  | { type: 'pong' }

export type TerminalStatus = 'connecting' | 'open' | 'exited' | 'error'

/** Reconnect attempts before giving up and showing the retry screen. */
export const MAX_ATTEMPTS = 5
export const MAX_BACKOFF = 8_000

/** Control codes for the keys a phone keyboard simply does not have. */
export const TERMINAL_KEYS: { label: string; seq: string }[] = [
  { label: 'Esc', seq: '\x1b' },
  { label: 'Tab', seq: '\t' },
  { label: 'Ctrl+C', seq: '\x03' },
  { label: '↑', seq: '\x1b[A' },
  { label: '↓', seq: '\x1b[B' },
  { label: '←', seq: '\x1b[D' },
  { label: '→', seq: '\x1b[C' },
  { label: 'Ctrl+D', seq: '\x04' },
  { label: 'Ctrl+Z', seq: '\x1a' },
  { label: '|', seq: '|' },
  { label: '~', seq: '~' },
  { label: '/', seq: '/' },
]
