import type { AgentItem, ModelInfo, SessionStatus, SessionSummary } from '@aiveos/protocol'
import type { FileRef } from '../../lib/fileLink'

export const PAGE_ITEMS = 60
export const AGY_SEND_NOTICE_DELAY_MS = 1000

export const EMPTY_MODELS: ModelInfo[] = []
export const EMPTY_COMMANDS: string[] = []

export function isStaleTurnError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /this turn is no longer active|回合已结束|no active turn/i.test(message)
}

export function isUnsupportedConversationSteerError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /unknown message type/i.test(message) && message.includes('conversation.steer')
}

export type SessionRename = { threadId: string; title: string }
export type SendNotice = { kind: 'error' | 'unconfirmed'; message: string }
export type OptimisticInput = { text: string; images: string[]; at: number }

export type ExportChoice =
  | { kind: 'session' }
  | { kind: 'turn'; id: string; items: AgentItem[]; label: string; cursor?: string }

export interface ChatProps {
  threadId?: string
  embedded?: boolean
  touchLayout?: boolean
  visible?: boolean
  showPaneTitle?: boolean
  toolbarHost?: HTMLElement | null
  onViewState?: (state: 'loading' | 'ready' | 'readOnly' | 'error') => void
  onSessionMeta?: (session: SessionSummary, status: SessionStatus) => void
  onOpenFileTab?: (ref: FileRef) => void
  onOpenProjectArea?: (cwd: string, area: 'files' | 'git') => void
  onSelectSession?: (session: SessionSummary) => void
  onExit?: () => void
}
