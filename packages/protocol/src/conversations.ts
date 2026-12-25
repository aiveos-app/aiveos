import type { ApprovalPolicy, SandboxMode } from './api.js'
import type { ProviderId } from './events.js'

export interface ConversationTarget {
  provider: ProviderId
  model?: string
  useDefaultModel?: boolean
  effort?: string
}

export interface ConversationAgent {
  provider: ProviderId
  model?: string | null
}

export type ConversationOperationStatus =
  | 'queued'
  | 'dispatching'
  | 'accepted'
  | 'completed'
  | 'failed'
  | 'uncertain'
  | 'cancelled'

export interface ConversationOperationSummary {
  id: string
  queuePosition?: number
  target: ConversationTarget
  status: ConversationOperationStatus
  submitted?: boolean
  effectivePermissions?: { approvalPolicy?: ApprovalPolicy; sandbox?: SandboxMode }
  preview?: string
  turnId?: string
  error?: string
  retryable?: boolean
}
