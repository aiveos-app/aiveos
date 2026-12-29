/** Session summaries, transcripts, and WebSocket message DTOs. */
import type { ConversationOperationSummary, ConversationTarget } from '../conversations.js'
import type { AgentEvent, AgentInput, AgentItem, ApprovalDecision, SessionStatus, TurnStatus } from '../events.js'
import type { ApprovalPolicy, ProviderId, SandboxMode } from '../primitives.js'

export interface SessionSummary {
  id: string
  provider: ProviderId
  conversationManaged?: boolean
  /** False when the provider cannot delete its native conversation history. */
  canDelete?: boolean
  title: string
  preview: string
  cwd: string
  projectId?: string | null
  status: SessionStatus
  model?: string | null
  /** Known model context window, when the provider or profile can determine it. */
  contextWindow?: number
  createdAt: number
  updatedAt: number
  /** True when the agent is blocked waiting on the user. */
  needsAttention: boolean
  archived?: boolean
  pinned?: boolean
  /** Current/default reasoning effort for the selected model, when known. */
  reasoningEffort?: string | null
  sandbox?: SandboxMode | null
  approvalPolicy?: ApprovalPolicy | null
  /** Supported choices for this session, when determined by the runtime. */
  permissionModes?: ApprovalPolicy[]
}

export interface TranscriptTurn {
  id: string
  provider?: ProviderId
  model?: string | null
  status: TurnStatus
  items: AgentItem[]
  /** Earlier items in this same turn are reachable through the page's nextCursor. */
  hasEarlierItems?: boolean
  startedAt?: number | null
  completedAt?: number | null
  durationMs?: number | null
}

export interface Transcript {
  session: SessionSummary
  turns: TranscriptTurn[]
  operations?: ConversationOperationSummary[]
  /** The session's provider can create a branch ending at a selected turn. */
  canForkFromTurn?: boolean
  nextCursor?: string | null
  hasMore?: boolean
}

export interface CreateSessionOptions {
  provider: ProviderId
  cwd: string
  model?: string
  sandbox?: SandboxMode
  approvalPolicy?: ApprovalPolicy
}

// -------------------------------------------------------- ws: client -> server

export type SessionColor = 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple' | 'pink'

export interface SessionFavorite {
  id: string
  provider: ProviderId
  title: string
  cwd?: string
  model?: string
  createdAt: number
  updatedAt: number
  favoritedAt: number
}

export type SessionFavoriteInput = Omit<SessionFavorite, 'id' | 'favoritedAt'>

export type ClientMessage =
  | { type: 'session.color'; threadId: string; color: SessionColor | null }
  | { type: 'session.favorite'; threadId: string; favorite: SessionFavoriteInput | null }
  | { type: 'session.unread'; threadId: string; unread: boolean }
  | { type: 'session.unread.clearAll'; threadIds?: string[] }
  | { type: 'subscribe'; threadId: string }
  | { type: 'unsubscribe'; threadId: string }
  | {
      type: 'startTurn'
      threadId: string
      input: AgentInput[]
      model?: string
      effort?: string
      approvalPolicy?: ApprovalPolicy
      sandbox?: SandboxMode
    }
  | { type: 'steer'; threadId: string; turnId: string; input: AgentInput[]; target?: ConversationTarget }
  | {
      type: 'conversation.send'
      threadId: string
      clientMessageId: string
      input: AgentInput[]
      target: ConversationTarget
      approvalPolicy?: ApprovalPolicy
      sandbox?: SandboxMode
    }
  | { type: 'conversation.cancel'; threadId: string; operationId: string }
  | { type: 'conversation.steer'; threadId: string; operationId: string }
  | { type: 'conversation.confirm'; threadId: string; clientMessageId: string }
  | { type: 'conversation.resolve'; threadId: string; operationId: string; action: 'check' | 'discard' }
  | { type: 'conversation.retry'; threadId: string; operationId: string; clientMessageId: string }
  | { type: 'interrupt'; threadId: string; turnId: string }
  | {
      type: 'answerApproval'
      requestId: string
      decision: ApprovalDecision
      answers?: string[][]
    }
  | { type: 'ping' }

export type ClientRequest = ClientMessage & { clientRequestId?: string }

// -------------------------------------------------------- ws: server -> client

export type ServerMessage =
  | {
      type: 'hello'
      subscribed: string[]
      pendingApprovalIds?: string[]
      sessionColors?: Record<string, SessionColor>
      sessionFavorites?: SessionFavorite[]
      sessionUnread?: string[]
    }
  | { type: 'session.color'; threadId: string; color: SessionColor | null }
  | { type: 'session.favorite'; threadId: string; favorite: SessionFavorite | null }
  | { type: 'session.unread'; threadId: string; unread: boolean }
  | { type: 'session.unread.snapshot'; threadIds: string[] }
  | { type: 'event'; event: AgentEvent }
  | { type: 'ack'; requestId: string; ok: true; data?: unknown }
  | { type: 'nack'; requestId: string; ok: false; error: string }
  | { type: 'pong' }

export interface BackgroundTerminalInfo {
  itemId: string
  processId: string
  command: string
  cwd?: string | null
  osPid?: number | null
  cpuPercent?: number | null
  rssKb?: number | null
}

export interface BackgroundTerminalsResponse {
  supported: boolean
  data: BackgroundTerminalInfo[]
}
