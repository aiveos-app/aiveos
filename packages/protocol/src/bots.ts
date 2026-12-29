import type { ApprovalPolicy, SandboxMode } from './api.js'
import type { ApprovalRequest, ProviderId, SessionStatus, TurnStatus } from './events.js'

export type BotAction = 'observe' | 'read' | 'send' | 'create'

export interface BotGrantScope {
  sessions: string[]
  projects?: string[]
}

export interface BotGrantSummary {
  grantId: string
  botId: string
  botName: string
  botRunnerId: string
  targetRunnerId: string
  scope: BotGrantScope
  actions: BotAction[]
  createdAt: number
  updatedAt: number
  expiresAt?: number
}

export interface UpsertBotGrantRequest {
  grantId?: string
  botId: string
  botName: string
  botRunnerId: string
  targetRunnerId: string
  scope: BotGrantScope
  actions: BotAction[]
  expiresAt?: number
}

export interface IssueBotGrantResponse {
  grant: BotGrantSummary
  token: string
}

export interface BotAuditEntry {
  id: number
  at: number
  grantId: string
  botId: string
  action: string
  sessionId?: string
  detail?: Record<string, unknown>
}

export type BotHostMode = 'hub' | 'runner'

export interface BotTargetBinding {
  grantId: string
  targetRunnerId: string
  targetRunnerName?: string
  scope: BotGrantScope
  actions: BotAction[]
  expiresAt?: number
  createdAt: number
  updatedAt: number
}

export interface BotSummary {
  id: string
  name: string
  description?: string
  icon?: string
  enabled: boolean
  externalMcpEnabled: boolean
  hostMode: BotHostMode
  hostRunnerId?: string
  mcpTokenPrefix: string
  mcpTokenExpiresAt?: number
  mcpTokenGraceUntil?: number
  mcpLastUsedAt?: number
  mcpLastIp?: string
  createdAt: number
  updatedAt: number
  targets: BotTargetBinding[]
}

export interface ListBotsResponse {
  hostMode: BotHostMode
  mcpPath: string
  data: BotSummary[]
}

export interface CreateBotRequest {
  name: string
  description?: string
  icon?: string
  enabled?: boolean
  externalMcpEnabled?: boolean
  mcpTokenTtlMs?: number
}

export interface CreateBotResponse {
  bot: BotSummary
  mcpToken: string
  mcpPath: string
}

export interface UpdateBotRequest {
  name?: string
  description?: string
  icon?: string
  enabled?: boolean
  externalMcpEnabled?: boolean
}

export interface RotateBotTokenRequest {
  /** Token lifetime in ms (5 min .. 365 days). Defaults to 7 days. */
  ttlMs?: number
  /** Grace window in ms keeping the previous external token valid while clients update. 0 = revoke immediately. */
  graceMs?: number
  /** Also revoke all active built-in session tokens (`abs_...`) for this Bot. */
  revokeSessionTokens?: boolean
}

export interface RotateBotTokenResponse {
  bot: BotSummary
  mcpToken: string
  mcpPath: string
  expiresAt: number
  graceUntil?: number
}

export interface RevokeBotTokenRequest {
  /** Also revoke all active built-in session tokens (`abs_...`) for this Bot. */
  revokeSessionTokens?: boolean
}

export interface RevokeBotTokenResponse {
  bot: BotSummary
  revokedSessions: number
}

export interface RefreshBotMcpTokenResponse {
  mcpToken: string
  mcpTokenPrefix: string
  expiresAt: number
  graceUntil?: number
}

export interface BindBotTargetRequest {
  grantId?: string
  targetRunnerId: string
  targetRunnerName?: string
  /** Provided directly in Hosted/manual mode when target Runner issued the grant out-of-band. */
  grantToken?: string
  scope: BotGrantScope
  actions: BotAction[]
  expiresAt?: number
}

export interface BotPeerSessionItem {
  runnerId: string
  runnerName?: string
  sessionId: string
  title: string
  provider: ProviderId
  cwd: string
  status: SessionStatus | 'unconfirmed'
  updatedAt: number
  pendingApprovals: number
  lastHumanAt?: number
  preview?: string
}

export interface BotPeerApprovalItem {
  runnerId: string
  runnerName?: string
  requestId: string
  threadId: string
  title?: string
  type: ApprovalRequest['type']
  detail?: string
  reason?: string | null
  questions?: ApprovalRequest['questions']
}

export interface BotPeerTranscriptItem {
  kind: string
  role?: 'user' | 'assistant'
  name?: string
  title?: string
  text?: string
  input?: string
  command?: string
  exitCode?: number | null
  status?: string
  error?: string
  diff?: string
  query?: string
  attempts?: number
  imagesCount?: number
  files?: string[]
}

export interface BotPeerTranscriptTurn {
  id: string
  status: TurnStatus
  error?: string
  items: BotPeerTranscriptItem[]
}

export interface BotPeerTranscriptSummary {
  runnerId: string
  runnerName?: string
  sessionId: string
  title: string
  provider: ProviderId
  status: SessionStatus
  turns: BotPeerTranscriptTurn[]
  hasMore?: boolean
  nextCursor?: string
  truncated?: boolean
}

export interface BotPeerSendRequest {
  grantToken?: string
  sessionId: string
  text: string
  mode?: 'if_idle' | 'queue' | 'steer'
  idempotencyKey: string
  provider?: string
  model?: string
  effort?: string
  sandbox?: SandboxMode
  approvalPolicy?: ApprovalPolicy
}

export type BotPeerSendResponse =
  | {
      ok: true
      dispatched: boolean
      steered?: boolean
      operationId?: string
      queuePosition?: number
      sessionId: string
    }
  | {
      ok: false
      blocked: 'waiting_human' | 'human_active' | 'session_archived' | 'elevation_requires_human' | 'unsupported'
      reason: string
      approval?: ApprovalRequest
    }

export interface BotPeerInterruptRequest {
  grantToken?: string
  sessionId: string
}

export interface BotPeerInterruptResponse {
  ok: true
  interrupted: boolean
  sessionId: string
  status: SessionStatus
}

export interface BotPeerSessionDetailResponse {
  session: BotPeerSessionItem
  pendingApprovals: BotPeerApprovalItem[]
  lastTurn?: BotPeerTranscriptTurn
}

export interface BotPeerGitStatusResponse {
  runnerId: string
  runnerName?: string
  sessionId: string
  cwd: string
  isRepo: boolean
  repoRoot: string
  branch: string | null
  upstream: string | null
  ahead: number
  behind: number
  dirty: boolean
  stagedCount: number
  unstagedCount: number
  untrackedCount: number
  files: { path: string; status: string; staged: boolean; unstaged: boolean }[]
}

export interface BotPeerGitDiffResponse {
  runnerId: string
  runnerName?: string
  sessionId: string
  cwd: string
  path?: string
  staged: boolean
  truncated?: boolean
  diff: string
}

export interface BotPeerCreateSessionRequest {
  grantToken?: string
  cwd: string
  provider?: string
  model?: string
  effort?: string
  initialPrompt?: string
  sandbox?: SandboxMode
  approvalPolicy?: ApprovalPolicy
}

export interface BotPeerModelInfo {
  id: string
  displayName: string
  defaultEffort?: string
  efforts?: string[]
  contextWindow?: number
}

export interface BotPeerProviderModels {
  id: ProviderId
  displayName: string
  available: boolean
  authenticated?: boolean
  isDefault?: boolean
  models: BotPeerModelInfo[]
}

export interface BotPeerModelsResponse {
  runnerId: string
  runnerName?: string
  defaultProvider: ProviderId | null
  providers: BotPeerProviderModels[]
}

export interface BotPeerCreateSessionResponse {
  session: BotPeerSessionItem
  dispatched: boolean
}

export type BotAttentionKind = 'approval' | 'waiting_input' | 'error' | 'completed' | 'offline'

export interface BotAttentionItem {
  id: string
  botId?: string
  botName?: string
  runnerId: string
  runnerName?: string
  sessionId?: string
  title: string
  provider?: ProviderId
  kind: BotAttentionKind
  reason: string
  updatedAt: number
  approvalRequestId?: string
}

export interface BotSessionRecord {
  sessionId: string
  botId: string
  botName: string
  runnerId: string
  provider: ProviderId
  title: string
  cwd: string
  status?: SessionStatus
  createdAt: number
  updatedAt: number
}

export interface CreateBotChatRequest {
  runnerId?: string
  provider?: string
  model?: string
}

export interface CreateBotChatResponse {
  session: {
    id: string
    provider: ProviderId
    title: string
    cwd: string
    status: SessionStatus
    updatedAt: number
  }
  botSession: BotSessionRecord
  runnerId: string
}
