/**
 * Shared state types, context contract, and pure helpers for `ClaudeProvider`.
 */
import { createHash } from 'node:crypto'
import type { Options, PermissionMode, PermissionResult, Query, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import type { AgentEvent, AgentInput, ApprovalPolicy, SessionStatus, TranscriptTurn } from '@aiveos/protocol'
import { claudeProfileOptions, type AgentConnection } from '../agents/profileRuntime.js'
import { resolveClaudeBin } from '../agents/runtime.js'
import { MAX_PER_MESSAGE, type ImageStore } from '../images/store.js'
import type { SessionPrefsStore } from '../providers/sessionPrefs.js'
import type { SessionMcpServer, TurnOptions } from '../providers/types.js'
import { ClaudeEventMapper } from './mapClaudeEvents.js'
import { claudeFullAccessAvailable } from './runtime.js'
import { UUID_RE } from './transcript.js'
import type { TurnInput } from './turnInput.js'

export interface ClaudeProviderOptions {
  connection?: AgentConnection
  /** Workspace roots the agent may operate in. First entry is the default. */
  workspaceRoots: string[]
  /**
   * Where to remember each session's model and effort. Omitted keeps them in
   * memory only, which is what tests want — see `sessionPrefs.ts` for why the
   * Claude side needs this at all when Codex does not.
   */
  stateDir?: string
  /** Runtime packs directory; `current` is re-read on every spawn. */
  agentsDir?: string
  onLog?: (line: string) => void
  /**
   * For the few lines an operator should see at the default log level. `onLog`
   * is a diagnostic firehose — it carries the CLI's stderr straight through —
   * so the deployment routes it to `debug`, which means anything written there
   * is invisible unless someone opted into `AIVEOS_LOG=debug`. Restoring a
   * session that may act unattended is not that kind of message.
   */
  onNotice?: (line: string) => void
  /** Per-session MCP resolver (returns an HTTP MCP server only for isolated Bot sessions). */
  resolveSessionMcp?: (sessionId: string) => SessionMcpServer | undefined
}

export interface PendingApproval {
  requestId: string
  sessionId: string
  turnId: string
  toolName: string
  input: Record<string, unknown>
  suggestions: unknown
  /**
   * The CLI's `tool_use` id, which is what the transcript card is keyed by
   * (`claude:tool:<toolUseId>`).
   *
   * Kept separately from `requestId` because the two are not the same value:
   * `requestId` prefers the callback's own `requestId` when the CLI supplies
   * one, so the sheet's `itemId` used to point at a card that does not exist.
   */
  toolUseId?: string
  resolve: (result: PermissionResult | null) => void
  /** Detaches the abort listener once the approval is settled. */
  detach: () => void
}

export interface PendingPush {
  turnId: string
  commandUuid: string
  input: AgentInput[]
  turnInput: AgentInput[]
  lessonContext?: string
  handoffContext?: string
  dispatchId?: string
  onDispatchAccepted?: (turnId: string) => void
  onDispatchRejected?: TurnOptions['onDispatchRejected']
}

export interface LiveRun {
  turnId: string
  commandUuid: string
  query: Query
  interrupted: boolean
  input: TurnInput
  managed?: boolean
  /**
   * Every uuid this run has sent into the CLI: the opening prompt, plus each
   * message folded in by `steer`.
   *
   * A subprocess can write a `result` for a turn the CLI started on its own —
   * the queued `<task-notification>` it drains on resume is the common case —
   * and that frame arrives BEFORE the real turn's frames. Only a result that
   * echoes one of these uuids ends this run; see `spawnClaudeTurn`.
   */
  uuids: Set<string>
  /** False after the turn's result frame; the process may still be draining. */
  accepting: boolean
}

export interface LiveSession {
  id: string
  cwd: string
  title: string | null
  model: string | null
  /**
   * The model's context window, learned from the last result's `modelUsage`.
   *
   * Cleared when the model changes: a window observed for one model must not
   * size the compaction budget of another. Until the first result of a turn
   * arrives there is no value, and the CLI's own policy applies.
   */
  contextWindow?: number
  /** Reasoning effort the user picked, or null for the model's default. */
  effort: string | null
  permissionMode: PermissionMode
  createdAt: number
  updatedAt: number
  status: SessionStatus
  mapper: ClaudeEventMapper
  /** The turn currently running, or null when nothing is in flight. */
  run: LiveRun | null
  /** Runs whose result arrived but whose subprocess has not exited yet. */
  draining: Map<string, LiveRun>
  /**
   * The newest turn, kept after it ends so the transcript can render it.
   *
   * This cannot be derived from `run`. `turn.completed` is emitted from inside
   * the frame loop while the subprocess is still draining, and the CLI's JSONL
   * lags the turn it records — so right after a turn there is a window where
   * the turn is over but not yet on disk, and a reload in that window would
   * find it in neither place. Tracking the turn itself, plus the `commandUuid`
   * that marks where the replay must stop, closes that window.
   */
  lastTurn: {
    turnId: string
    commandUuid: string
    status: TranscriptTurn['status']
    /**
     * When the prompt was accepted. Kept separately from `updatedAt`, which is
     * bumped by every frame and is therefore the last activity, not the start.
     */
    startedAt: number
    completedAt: number | null
  } | null
  /** Turns pushed while another was running; each gets its own subprocess. */
  pending: PendingPush[]
  approvals: Map<string, PendingApproval>
  /** True once a subprocess has been started for this session, ever. */
  started: boolean
  /** True once a `system:init` frame has proven the CLI came up. */
  sawInit: boolean
  /**
   * The CLI's slash commands, as published by `system:init`.
   *
   * Per session rather than per provider even though the CLI's list is global:
   * a session that has never run a turn has none to show, and the composer only
   * ever asks about the session it is in. Kept after the turn ends so
   * `replayLiveState` can hand it back to a page that reloaded.
   */
  commands: string[]
}

export const ATTENTION: SessionStatus[] = ['waitingApproval', 'waitingInput']

/** Internal dependency surface shared by the Claude provider's helper modules. */
export interface ClaudeContext {
  readonly id: string
  readonly roots: string[]
  readonly sessions: Map<string, LiveSession>
  readonly acceptedDispatches: Set<string>
  readonly sessionFiles: Map<string, string>
  readonly prefs: SessionPrefsStore
  readonly images?: ImageStore
  readonly connection?: AgentConnection
  readonly resolveSessionMcp?: (sessionId: string) => SessionMcpServer | undefined
  readonly resolvedModels: Map<string, string>
  readonly permissionModes: () => ApprovalPolicy[]
  setCliVersion(version: string): void
  emitEvent(event: AgentEvent): void
  log(line: string): void
  notice(line: string): void
  profileContextWindow(model?: string | null): number | undefined
  baseOptions(cwd: string, lessonContext?: string): Options
  makeMapper(sessionId: string): ClaudeEventMapper
}

// ------------------------------------------------------------------ helpers

export function contextWindowField(value: any): { contextWindow?: number } {
  const candidate =
    value?.contextWindow ??
    value?.context_window ??
    value?.context_length ??
    value?.max_context_length ??
    value?.maxContextLength ??
    value?.limits?.context
  return typeof candidate === 'number' && Number.isSafeInteger(candidate) && candidate > 0
    ? { contextWindow: candidate }
    : {}
}

export function dispatchUuid(sessionId: string, dispatchId: string): string {
  if (UUID_RE.test(dispatchId)) return dispatchId.toLowerCase()
  const hex = createHash('sha256')
    .update(JSON.stringify([sessionId, dispatchId]))
    .digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

export function startupFailureMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (/cannot be used with root\/sudo privileges/i.test(message)) {
    return '当前执行机以 root 运行，Claude Code 无法使用「完全访问」。请选择「按需确认」后重新发送。'
  }
  const detail = message
    .split(/\r?\n|\s+stderr:/i, 1)[0]
    ?.trim()
    .slice(0, 500)
  return detail ? `Claude Code 启动失败。${detail}` : 'Claude Code 启动失败。'
}

// Claude persists steered input as a normal user message. Keep a deterministic
// prefix on those UUIDs so the original run can be reconstructed after restart.
export function steerUuidPrefix(openingUuid: string): string {
  const hex = createHash('sha256').update(`aiveos:steer:${openingUuid}`).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-`
}

export function effectivePermissionMode(mode: PermissionMode): PermissionMode {
  return mode === 'bypassPermissions' && !claudeFullAccessAvailable() ? 'default' : mode
}

/**
 * Store the images of one outgoing message and return their tokens, in the
 * order they were attached.
 *
 * Called BEFORE `beginTurn`, and that order is load-bearing: the mapper keeps
 * the item it builds for the whole life of the session (it is the live replay
 * source), so a raw `data:` URL handed to it would sit in memory until the
 * session was closed.
 *
 * Rejected images are simply absent from the result. Sending a message must
 * never fail because one of its pictures was unreadable.
 */
export function storeSessionImages(images: ImageStore | undefined, input: AgentInput[]): string[] {
  if (!images) return []
  const tokens: string[] = []
  for (const part of input) {
    if (part.type !== 'image') continue
    if (tokens.length >= MAX_PER_MESSAGE) break
    const token = images.put(part.url)
    if (token) tokens.push(token)
  }
  return tokens
}

export function requireLiveSession(ctx: ClaudeContext, sessionId: string): LiveSession {
  const session = ctx.sessions.get(sessionId)
  if (!session) throw new Error(`unknown session ${sessionId}`)
  return session
}

/** An empty prompt stream: starts the CLI, runs no turn, ends when closed. */
export async function* emptyStream(): AsyncGenerator<SDKUserMessage> {
  // Intentionally yields nothing.
}

export function buildClaudeBaseOptions(
  ctx: ClaudeContext,
  agentsDir: string | undefined,
  cwd: string,
  lessonContext?: string,
): Options {
  const executable = resolveClaudeBin(agentsDir)
  return {
    cwd,
    ...claudeProfileOptions(ctx.connection?.()),
    ...(executable ? { pathToClaudeCodeExecutable: executable } : {}),
    includePartialMessages: true,
    systemPrompt: { type: 'preset', preset: 'claude_code', ...(lessonContext ? { append: lessonContext } : {}) },
    permissionMode: 'default',
    stderr: (data: string) => ctx.log(`[claude] ${data}`),
  }
}

export function createClaudeMapper(ctx: ClaudeContext, sessionId: string): ClaudeEventMapper {
  return new ClaudeEventMapper({
    threadId: sessionId,
    emit: (event) => {
      const live = ctx.sessions.get(sessionId)
      if (live) {
        if (event.kind === 'session.status') live.status = event.status
        if (event.kind === 'usage.updated' && event.usage.contextWindow) {
          live.contextWindow = event.usage.contextWindow
          if (live.model) ctx.prefs.set(sessionId, { contextWindow: live.contextWindow, contextModel: live.model })
        }
        if (event.kind === 'turn.completed' && live.lastTurn?.turnId === event.turnId) {
          live.lastTurn = { ...live.lastTurn, status: event.status, completedAt: Date.now() }
        }
        live.updatedAt = Date.now()
      }
      ctx.emitEvent(event)
    },
  })
}
