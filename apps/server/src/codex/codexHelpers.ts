/**
 * Shared state types, error predicates, and pure helpers for `CodexProvider`.
 */
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import path from 'node:path'
import type { AgentEvent, AgentInput, SessionStatus, SessionSummary } from '@aiveos/protocol'
import { codexNativeModelProvider } from '../agents/codexNativeProvider.js'
import type { NativeAgentConfigStore } from '../agents/nativeConfig.js'
import type { AgentConnection } from '../agents/profileRuntime.js'
import { MAX_PER_MESSAGE, type ImageStore } from '../images/store.js'
import type { SessionPrefsStore } from '../providers/sessionPrefs.js'
import type { TurnRetryStore } from '../providers/turnRetries.js'
import { SessionNotFoundError, type SessionMcpServer } from '../providers/types.js'
import type { AppServerClient, ServerRequestContext } from './AppServerClient.js'
import type { MapItemOptions } from './mapEvents.js'
import { permissionPairFrom, type PermissionPair } from './permission.js'
import type { CodexQuota } from './quota.js'
import type { AppServerSupervisor } from './supervisor.js'

export interface CodexProviderOptions {
  connection?: AgentConnection
  proxyEnv?: () => NodeJS.ProcessEnv | undefined
  attachUrl?: string
  port?: number
  /** Explicit Codex entry point (CODEX_BIN), overriding runtime packs. */
  bin?: string
  /** Runtime packs directory; the app-server reads `current` on every spawn. */
  agentsDir?: string
  /** Workspace roots the agent may operate in. First entry is the default. */
  workspaceRoots: string[]
  /**
   * Where to keep the per-thread memory of what each session was last driven
   * with. Omitting it (tests, one-shot scripts) keeps the store in memory, so
   * nothing outside the service can read or overwrite a real state directory.
   */
  stateDir?: string
  onLog?: (line: string) => void
  /**
   * A line an operator should see at the default log level, as opposed to
   * `onLog`'s diagnostics. Falls back to the log channel below so a caller that
   * wired only `onLog` still receives it — a restored 完全访问 must not be
   * droppable by omission (same reasoning as `ClaudeProviderOptions.onNotice`).
   */
  onNotice?: (line: string) => void
  /** Per-session MCP resolver (returns an HTTP MCP server only for isolated Bot sessions). */
  resolveSessionMcp?: (sessionId: string) => SessionMcpServer | undefined
}

export interface PendingApproval {
  threadId: string
  ctx: ServerRequestContext
  /**
   * The wire ids a question answer is filed under, in the order the sheet
   * showed them. Set only for `item/tool/requestUserInput`.
   *
   * Kept here because `ApprovalQuestion` has no id: the phone answers
   * positionally (`answers[i]` belongs to `questions[i]`), and the response
   * shape is a map keyed by id — so somebody has to remember what each position
   * is called on the wire, and only the provider ever saw the original payload.
   */
  questionIds?: string[]
}

/** Statuses that mean "the agent is blocked on a human". */
export const ATTENTION: SessionStatus[] = ['waitingApproval', 'waitingInput']
export const CODEX_MODEL_CACHE_TTL_MS = 2 * 60 * 60_000
export const RESUBSCRIBE_CONCURRENCY = 8

/** Internal dependency surface shared by the Codex provider's helper modules. */
export interface CodexContext {
  readonly id: 'codex'
  readonly client: AppServerClient
  readonly supervisor: AppServerSupervisor
  readonly quota: CodexQuota
  readonly pendingApprovals: Map<string, PendingApproval>
  readonly status: Map<string, SessionStatus>
  readonly acceptedDispatches: Map<string, string>
  readonly attached: Set<string>
  readonly retryNotices: Map<string, Extract<AgentEvent, { kind: 'error' }>>
  readonly retryHistory: TurnRetryStore
  readonly prefs: SessionPrefsStore
  readonly images?: ImageStore
  readonly noticed: Set<string>
  readonly connection?: AgentConnection
  readonly nativeConfig?: NativeAgentConfigStore
  readonly resolveSessionMcp?: (sessionId: string) => SessionMcpServer | undefined
  readonly ready: () => boolean
  readonly supportsLessonContext: () => boolean
  emitEvent(event: AgentEvent): void
  notice(line: string): void
  remembered(threadId: string): PermissionPair | null
  currentModelProvider(): string | undefined
  lastPair(threadId: string): Pick<SessionSummary, 'sandbox' | 'approvalPolicy'>
  filedAs(threadId: string): Pick<SessionSummary, 'pinned'>
  imageOptions(): MapItemOptions
  threadRpc<T>(threadId: string, method: string, params?: Record<string, unknown>): Promise<T>
  rememberDispatch(threadId: string, dispatchId: string, turnId: string): void
  clearApproval(requestId: string): void
  start(): Promise<void>
}

// --------------------------------------------------------- error predicates

// A thread created by `thread/start` has no conversation on disk until the
// first message is sent, and the app-server rejects several calls on it with
// a generic -32600. The code alone cannot distinguish these — every invalid
// request shares it — so the message is what we have to match on. If a Codex
// upgrade rewords these, the symptom is a 500 on opening a brand-new session,
// which is exactly what these predicates exist to prevent.
//
// Measured wordings, all meaning "nothing written yet": `no rollout found`
// (thread/resume on a fresh thread, and thread/delete + thread/fork on an id
// that does not exist) and `is not materialized yet` (thread/turns/list on a
// fresh thread). The third spelling below is kept on purpose: through 0.154.0
// thread/turns/list said `invalid paginated history lineage … missing source
// rollout`, and 0.162.1 reworded it to the `is not materialized yet` form.
// None of it is in the generated types — it was found by calling these on a
// session created seconds earlier, and missing one is a 500 on opening a
// brand-new session, which is what these predicates exist to prevent.
export function isUnmaterializedThreadError(err: unknown): boolean {
  const message = (err as Error)?.message ?? ''
  return (
    message.includes('no rollout found') ||
    message.includes('is not materialized yet') ||
    message.includes('missing source rollout')
  )
}

export function isActiveWriterError(err: unknown): boolean {
  return ((err as Error)?.message ?? '').includes('already has an active writer')
}

export function isProviderMismatchError(err: unknown): boolean {
  const message = (err as Error)?.message ?? ''
  return (
    /This chat uses .+, but your current provider is .+\. Switch to .+ to continue\./.test(message) ||
    /This chat uses model provider .+, which is no longer configured\./.test(message)
  )
}

/**
 * The app-server has no such thread: `no rollout found for thread id X` from
 * the calls that go through the rollout store (`thread/delete`, `thread/fork`),
 * `thread not loaded: X` from the ones that need it in memory (`thread/read`),
 * or `thread not found: X` from `turn/start` in newer app-server builds.
 * Measured, all are generic `-32600` errors.
 *
 * Spelled out rather than composed from `isUnmaterializedThreadError` above,
 * even though they overlap, because the two answer different questions and one
 * of those wordings must not leak: `missing source rollout` is only ever about
 * a missing *history*, so letting it count as "no such thread" would turn a
 * session that exists but has not been messaged into a 404.
 *
 * The overlap is real, though, and it is why `resumeSession` treats
 * `no rollout found` as a fallback rather than a failure: for THAT call it
 * means the thread exists and simply has no rollout yet. Whether the same words
 * mean "fresh" or "gone" is decided by which RPC said them, not by the text.
 */
export function isUnknownThreadError(err: unknown): boolean {
  const message = (err as Error)?.message ?? ''
  return (
    message.includes('no rollout found') ||
    message.includes('thread not found') ||
    message.includes('thread not loaded') ||
    message.includes('is not materialized yet')
  )
}

export async function codexThreadRpc<T>(
  client: AppServerClient,
  threadId: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  try {
    return (await client.request(method, { threadId, ...params })) as T
  } catch (err) {
    if (isUnknownThreadError(err)) throw new SessionNotFoundError(threadId)
    throw err
  }
}

// ------------------------------------------------------------------ helpers

/** Codex reports timestamps in seconds; the UI works in ms. */
export function toMillis(seconds: number | undefined | null): number {
  if (!seconds) return Date.now()
  // Heuristic: anything below this threshold is seconds, not ms.
  return seconds < 1e12 ? Math.round(seconds * 1000) : Math.round(seconds)
}

export function toCodexInput(input: AgentInput): unknown {
  if (input.type === 'text') return { type: 'text', text: input.text, text_elements: [] }
  // The server rejects remote image URLs; only data: URLs are accepted.
  return { type: 'image', url: input.url }
}

export function mcpConfigFor(mcp: SessionMcpServer | undefined): Record<string, unknown> | undefined {
  if (!mcp) return undefined
  return {
    mcp_servers: {
      [mcp.name]: {
        url: mcp.url,
        ...(mcp.headers ? { http_headers: mcp.headers } : {}),
      },
    },
  }
}

export function rememberedPermission(prefs: SessionPrefsStore, threadId: string): PermissionPair | null {
  const stored = prefs.get(threadId)
  if (!stored) return null
  return permissionPairFrom(stored.sandbox, stored.approvalPolicy)
}

export function lastPermissionPair(
  prefs: SessionPrefsStore,
  threadId: string,
): Pick<SessionSummary, 'sandbox' | 'approvalPolicy'> {
  const pair = rememberedPermission(prefs, threadId)
  if (!pair) return {}
  return { sandbox: pair.sandbox, approvalPolicy: pair.approvalPolicy }
}

export function filedAs(prefs: SessionPrefsStore, threadId: string): Pick<SessionSummary, 'pinned'> {
  const stored = prefs.get(threadId)
  return stored?.pinned ? { pinned: true } : {}
}

export function createImageOptions(store: ImageStore | undefined): MapItemOptions {
  if (!store) return {}
  let stored = 0
  return {
    onImage: (dataUrl) => {
      if (stored >= MAX_PER_MESSAGE) return null
      const token = store.put(dataUrl)
      if (token) stored += 1
      return token
    },
  }
}

export function rememberCodexDispatch(
  acceptedDispatches: Map<string, string>,
  threadId: string,
  dispatchId: string,
  turnId: string,
): void {
  const key = JSON.stringify([threadId, dispatchId])
  if (!acceptedDispatches.has(key) && acceptedDispatches.size >= 256) {
    const oldest = acceptedDispatches.keys().next().value
    if (oldest) acceptedDispatches.delete(oldest)
  }
  acceptedDispatches.set(key, turnId)
}

export function computeCodexHistoryScope(supervisor: AppServerSupervisor, connection?: AgentConnection): string {
  const profile = connection?.()
  const scope: (string | number | undefined)[] = []
  if (supervisor.isManaged) {
    const home = path.resolve(process.env.CODEX_HOME || path.join(homedir(), '.codex'))
    let modelProvider = supervisor.modelProvider
    if (!modelProvider) {
      try {
        modelProvider = codexNativeModelProvider(home, Boolean(profile?.baseUrl || profile?.apiKey))
      } catch {
        // An invalid config cannot supply a resumable scope until it is fixed.
      }
    }
    scope.push(home, modelProvider, profile?.id, profile?.updatedAt)
  } else {
    scope.push(supervisor.url)
  }
  return createHash('sha256').update(JSON.stringify(scope)).digest('hex')
}
