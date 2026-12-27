/**
 * The provider contract.
 *
 * A provider adapts one agent backend (Codex today; Claude, or anything else
 * later) to a normalized surface. Everything above this interface — routes,
 * the WebSocket hub, and the entire web client — is provider-agnostic.
 *
 * To add a provider:
 *   1. implement `AgentProvider`
 *   2. register it in providers/registry.ts
 *   3. list it in config (PROVIDERS)
 * No frontend changes required.
 */
import type {
  AgentEvent,
  AgentInput,
  ApprovalDecision,
  ApprovalPolicy,
  AccountQuota,
  BackgroundTerminalInfo,
  ModelInfo,
  Project,
  SandboxMode,
  SessionSummary,
  Transcript,
  TranscriptTurn,
} from '@aiveos/protocol'

export interface ProviderProbe {
  id: string
  displayName: string
  available: boolean
  version?: string
  authenticated?: boolean
  permissionModes?: ApprovalPolicy[]
  detail?: string
}

export interface ListSessionsOptions {
  cwd?: string
  limit?: number
  archived?: boolean
  /**
   * Case-insensitive substring to filter titles by.
   *
   * What it matches is the provider's business and the two do differ: Codex
   * forwards it as the app-server's own `searchTerm`, which matches ONLY the
   * extracted thread title, while Claude filters the `SDKSessionInfo` list it
   * already holds in memory and can also look at the summary and first prompt.
   * A client therefore must not promise that a hit is in the message body —
   * neither provider searches transcripts.
   */
  search?: string
}

export interface SessionMcpServer {
  name: string
  url: string
  headers?: Record<string, string>
}

export interface CreateSessionOptions {
  cwd: string
  model?: string
  sandbox?: SandboxMode
  approvalPolicy?: ApprovalPolicy
  /** Scoped per-session MCP injected only for isolated Bot sessions (never written to global config). */
  mcpServer?: SessionMcpServer
}

export interface TurnOptions {
  model?: string
  effort?: string
  approvalPolicy?: ApprovalPolicy
  sandbox?: SandboxMode
  lessonContext?: string
  /** Scoped historical context consumed alongside this turn's user input. */
  handoffContext?: string
  /** Stable caller-generated identity for reconciling this native dispatch. */
  dispatchId?: string
  /** Called after the native agent confirms it consumed the corresponding submission. */
  onDispatchAccepted?: (turnId: string) => void
  /** Called when a deferred native dispatch is proven to have been rejected before execution. */
  onDispatchRejected?: (reason: string) => void
}

export type TurnPermissions = Pick<TurnOptions, 'approvalPolicy' | 'sandbox'>

/** The provider can prove that it did not dispatch the requested turn. */
export class ProviderDispatchRejectedError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'ProviderDispatchRejectedError'
  }
}

export class SessionInUseError extends Error {
  readonly code = 'session_in_use'

  constructor(readonly sessionId: string) {
    super('This session is open in another Codex client and cannot be resumed concurrently.')
    this.name = 'SessionInUseError'
  }
}

export class SessionProviderMismatchError extends Error {
  readonly code = 'session_provider_mismatch'

  constructor(readonly sessionId: string) {
    super('此会话的 provider key 与当前配置不同，可查看历史，或创建副本后使用当前配置继续对话。')
    this.name = 'SessionProviderMismatchError'
  }
}

/**
 * The provider has no record of this session.
 *
 * Its own error rather than `null` because the interface cannot return `null`
 * from every method that can meet an unknown id — `deleteSession` and
 * `renameSession` return nothing. Thrown where the provider only finds out
 * mid-call, so the routes can answer 404 instead of the 500 a raw backend
 * error would produce. Both providers are expected to throw this for an id
 * they do not know, and to prefix nothing: the id is in `sessionId`.
 */
export class SessionNotFoundError extends Error {
  readonly code = 'session_not_found'

  constructor(readonly sessionId: string) {
    super(`session not found: ${sessionId}`)
    this.name = 'SessionNotFoundError'
  }
}

/**
 * The provider no longer holds this approval, so it can never be answered.
 *
 * Its own error rather than a plain one because the hub has to tell two cases
 * apart that otherwise look identical: "this request is gone" means the hub
 * must drop the entry AND broadcast `approval.resolved`, or the phone keeps a
 * sheet it can never dismiss and every client that connects afterwards is
 * served it again. Any other failure must leave the sheet alone — a live
 * approval whose answer merely failed would otherwise be dropped, leaving the
 * turn blocked with nothing on screen to unblock it.
 */
export class UnknownApprovalError extends Error {
  readonly code = 'unknown_approval'

  constructor(readonly requestId: string) {
    super(`no pending approval ${requestId}`)
    this.name = 'UnknownApprovalError'
  }
}

export interface AgentProvider {
  readonly id: string
  readonly displayName: string
  readonly supportsLessonContext?: boolean
  /** Permission modes that can be determined from the Runner environment. */
  readonly permissionModes?: ApprovalPolicy[]

  /** Health, version and auth state. Must never throw. */
  probe(): Promise<ProviderProbe>

  start(): Promise<void>
  stop(): Promise<void>

  /** Subscribe to normalized events. Returns an unsubscribe function. */
  subscribe(listener: (event: AgentEvent) => void): () => void

  /** Providers that prefetch their catalogue expose its original discovery time. */
  readonly modelsUpdatedAt?: number
  listModels(model?: string, refresh?: boolean): Promise<ModelInfo[]>
  /** Optional on-demand model metadata lookup (e.g. lazy effort discovery). */
  inspectModel?(model: string): Promise<ModelInfo | null>
  accountQuota?(refresh: boolean): Promise<AccountQuota | null>
  listProjects(): Promise<Project[]>

  listSessions(opts?: ListSessionsOptions): Promise<SessionSummary[]>
  getSession(sessionId: string): Promise<SessionSummary | null>
  /**
   * A page of turns in render order (oldest first).
   *
   * `cursor` is the `nextCursor` of the previous page, opaque to the route and
   * to the client. A provider that cannot page must return `hasMore` without a
   * cursor rather than a cursor nobody can spend.
   */
  getTranscript(
    sessionId: string,
    opts?: {
      /** Page size in turns, when `targetItems` is absent. */
      limit?: number
      /**
       * Maximum rendered items, taking precedence over `limit`. A byte budget
       * can shorten a page. A partial turn keeps its ID and marks
       * `hasEarlierItems` so the next page can complete it.
       */
      targetItems?: number
      cursor?: string
    },
  ): Promise<Transcript | null>
  createSession(opts: CreateSessionOptions): Promise<SessionSummary>
  /** Establish (or re-establish) a live subscription to a session. */
  resumeSession(
    sessionId: string,
    opts?: { model?: string; approvalPolicy?: ApprovalPolicy },
  ): Promise<SessionSummary | null>
  /** Refresh persisted history on an explicit page open, if the provider caches it. */
  refreshSession?(sessionId: string): Promise<SessionSummary | null>
  /** Copy a session's history into a new session that can be controlled independently. */
  forkSession?(sessionId: string): Promise<SessionSummary>
  forkSessionFromTurn?(sessionId: string, turnId: string, title: string): Promise<SessionSummary>
  renameSession(sessionId: string, name: string): Promise<void>
  deleteSession(sessionId: string): Promise<void>
  archiveSession?(sessionId: string, archived?: boolean): Promise<void>
  /**
   * Pin a session to the top of the list, or unpin it.
   *
   * Optional only because a provider could in principle have nowhere to put it;
   * both of today's implement it against `sessionPrefs.ts`, since neither the
   * app-server nor the Claude SDK has the concept. A route that finds it absent
   * must answer honestly rather than report a success — a pin that silently
   * does nothing is worse than a button that is not offered.
   */
  pinSession?(sessionId: string, pinned: boolean): Promise<void>

  /** The local profile and native history namespace used when resuming a session. */
  historyScope?(): string
  /** Null requests a fresh native session when the runtime only selects its default on creation. */
  resolveDefaultModel?(cwd: string): Promise<string | { model: string; effort?: string } | null>
  /** A more restrictive usable permission when the requested permission cannot run. */
  normalizeTurnPermissions?(permissions: TurnPermissions): TurnPermissions | undefined
  /** Whether the provider still owns queued, live or draining work for this session. */
  hasPendingTurnWork?(sessionId: string): boolean
  startTurn(
    sessionId: string,
    input: AgentInput[],
    opts?: TurnOptions,
  ): Promise<{ turnId: string; nativeAccepted?: boolean }>
  /** Positive native evidence that a submission was accepted. Missing evidence leaves its outcome unknown. */
  findDispatchedTurn?(sessionId: string, dispatchId: string): Promise<{ turnId: string } | null>
  /** Read a dispatched turn, including any later inputs the native log stores separately. */
  getDispatchedTranscriptTurn?(
    sessionId: string,
    dispatchId: string,
    nativeTurnId: string,
    input?: AgentInput[],
  ): Promise<TranscriptTurn | null>
  steer(sessionId: string, turnId: string, input: AgentInput[]): Promise<void>
  interrupt(sessionId: string, turnId: string): Promise<void>

  /**
   * `answers` carries the user's choices for a request that asked a question
   * rather than permission (see `ApprovalRequest.questions`), one entry per
   * question in order. Optional because most requests are verdicts: a provider
   * that has no use for it must still accept it, and one that needs it must
   * cope with it being absent (an older client).
   */
  answerApproval(requestId: string, decision: ApprovalDecision, answers?: string[][]): Promise<void>

  /** Re-subscribe every known session. Called after a backend reconnect. */
  resubscribeAll?(): Promise<void>

  /** List live background terminal processes associated with a session (when supported). */
  listBackgroundTerminals?(sessionId: string): Promise<BackgroundTerminalInfo[]>
  /** Terminate a live background terminal process owned by a session. */
  terminateBackgroundTerminal?(sessionId: string, processId: string): Promise<{ terminated: boolean }>
}
