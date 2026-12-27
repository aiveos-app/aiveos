/**
 * REST + WebSocket DTOs shared by the server and the web client.
 */
import type {
  AgentEvent,
  AgentInput,
  AgentItem,
  ApprovalDecision,
  ProviderId,
  SessionStatus,
  TurnStatus,
} from './events.js'
import type { ConversationOperationSummary, ConversationTarget } from './conversations.js'

// -------------------------------------------------------------- provider

export interface ProviderStatus {
  id: ProviderId
  displayName: string
  available: boolean
  version?: string
  authenticated?: boolean
  conversationSwitch?: boolean
  conversationReceipts?: boolean
  /** Permission choices reported by the agent runtime, when available. */
  permissionModes?: ApprovalPolicy[]
  /** Human-readable reason when `available` is false. */
  detail?: string
}

// ------------------------------------------------------------ agent runtime

/**
 * Runtime packs let the agent binaries update without reinstalling the app.
 *
 * `source` is the half that matters: `runtime` means the process is using a
 * pack under `<stateDir>/agents`, `bundled` means it fell back to the copy in
 * `node_modules`, and `missing` means neither could be resolved. A pack that is
 * installed but not active is listed in `installed`, not in `active`.
 */
export type AgentRuntimeId = 'codex' | 'claude' | 'opencode'
export type AgentProfileId = AgentRuntimeId | 'antigravity'
export type AgentNetworkProxyId = 'codex' | 'antigravity'

export interface AgentNetworkProxyStatus {
  url: string
  hasCredentials: boolean
  noProxy: string
  restartRequired: boolean
  managed: boolean
  available: boolean
}

export interface AgentNetworkProxyRequest {
  /** Omit to keep the saved address and credentials. An empty string clears the address. */
  url?: string
  noProxy: string
}

export interface AgentRuntimeStatus {
  id: AgentRuntimeId
  displayName: string
  /** Version executing right now, or null when nothing usable was found. */
  active: string | null
  source: 'runtime' | 'bundled' | 'missing'
  /** Patch-level range this build supports and installs, e.g. `~0.166.0`. */
  supported: string
  /** Whether `active` falls inside `supported`. */
  satisfied: boolean
  /** Versions already installed as runtime packs. */
  installed: string[]
  /** An install/switch job is in flight. */
  updating: boolean
  /** Last job failure; cleared when a new one starts. */
  error: string | null
}

export interface AgentsResponse {
  data: AgentRuntimeStatus[]
}

// ---------------------------------------------------------- agent profiles

/** A provider profile managed on the runner for one agent CLI. */
export interface AgentProfile {
  id: string
  name: string
  baseUrl: string | null
  model: string | null
  /** Models manually saved for this provider profile. */
  models: string[]
  /** Context window sizes learned from the provider's model catalogue. */
  modelContextWindows?: Record<string, number>
  hasApiKey: boolean
  active: boolean
  updatedAt: number
}

export interface AgentProfilesResponse {
  data: Record<AgentProfileId, AgentProfile[]>
  active: Record<AgentProfileId, string | null>
  /** Attached services keep their own configuration and cannot apply profiles. */
  limitations?: Partial<Record<AgentProfileId, string>>
  native?: Partial<Record<AgentProfileId, NativeAgentProfile>>
}

export interface AntigravityKeyStatus {
  hasApiKey: boolean
  baseUrl: string | null
}

export interface AntigravityConnectionRequest {
  apiKey?: string | null
  baseUrl?: string
}

export interface AntigravityNativeLoginPending {
  loginId: string
  authUrl: string
  expiresAt: number
}

export interface AntigravityNativeLoginStatus {
  available: boolean
  /** Null when agy cannot verify saved credentials. */
  authenticated: boolean | null
  /** Account summary reported by `agy login --status`, when signed in. */
  account: string | null
  /** Active `agy login --no-browser` session waiting for an authorization code. */
  pending: AntigravityNativeLoginPending | null
}

export interface AntigravityNativeLoginSubmitRequest {
  loginId: string
  code: string
}

export interface NativeAgentProvider {
  id: string
  name: string
  baseUrl: string | null
  hasApiKey: boolean
  models: string[]
}

export interface NativeAgentProfile extends AgentProfile {
  sourcePath: string
  exists: boolean
  revision: string
  providerId: string | null
  providers: NativeAgentProvider[]
  modelAliases: Record<string, string>
  keyEditable: boolean
  keySource: string | null
  error?: string
}

export interface AgentProfileRequest {
  name?: string
  baseUrl?: string
  apiKey?: string
  model?: string
  /** Optimistic concurrency token, required when editing native files. */
  revision?: string
  providerId?: string
  modelAliases?: Record<string, string>
  /** Model ids to keep available in the provider/session picker. */
  models?: string[]
  /** Context windows keyed by model id, learned from the provider catalogue. */
  modelContextWindows?: Record<string, number>
}

// ------------------------------------------------------------ app updates

export type UpdateScope = 'hub' | 'runner' | 'standalone'
export type UpdateManager = 'pm2' | 'docker' | 'nssm' | 'unknown'
export type UpdateChannel = 'stable' | 'latest'
export type UpdateStatusName = 'queued' | 'running' | 'succeeded' | 'failed' | 'rolled_back'
export type UpdatePhase =
  | 'queued'
  | 'downloading'
  | 'verifying'
  | 'extracting'
  | 'installing'
  | 'building'
  | 'restarting'
  | 'healthcheck'
  | 'done'
  | 'rolling_back'
  | 'rolled_back'
  | 'failed'

export interface UpdateCurrentInfo {
  serverVersion: string
  webVersion: string | null
  commit: string | null
  dirty: boolean
  channel: UpdateChannel
}

export interface UpdateTargetInfo {
  serverVersion: string
  webVersion: string
  commit: string | null
  channel: UpdateChannel
  tag: string
  file: string
  sha256: string
  bytes: number
}

export interface UpdateReleaseInfo {
  serverVersion: string
  webVersion: string
  commit: string | null
  channel: UpdateChannel
  tag: string
  createdAt: string | null
  /** The tagged release page or the source commit of a rolling development build. */
  detailsUrl?: string
  artifact: {
    file: string
    sha256: string
    bytes: number
  }
}

/**
 * One update job. Written by the updater and read by whichever process is
 * serving the UI, including the new one after the restart — that is why it is
 * a file under `stateDir` and not process memory.
 */
export interface UpdateJob {
  format: 1
  id: string
  scope: UpdateScope
  role: 'hub' | 'runner'
  status: UpdateStatusName
  phase: UpdatePhase
  target: UpdateTargetInfo
  current: UpdateCurrentInfo
  workerPid: number | null
  startedAt: number
  updatedAt: number
  finishedAt: number | null
  error: string | null
}

export interface UpdateStatus {
  scope: UpdateScope
  role: 'hub' | 'runner'
  /** The Hub's default runner: it ships with the Hub and must not update alone. */
  sharedInstall: boolean
  supported: boolean
  manager: UpdateManager
  reason: string | null
  manualCommand: string | null
  current: UpdateCurrentInfo
  /** Channel currently being checked. It can differ from the installed channel. */
  channel: UpdateChannel
  latest: UpdateReleaseInfo | null
  latestFromCache?: boolean
  /** Only a ready candidate is actionable on managers that prepare updates. */
  preparation?: 'preparing' | 'retrying' | 'ready'
  preparationError?: string
  updateAvailable: boolean
  checking: boolean
  feedError: string | null
  job: UpdateJob | null
  logTail: string | null
  /** Active AiveOS turns or approvals on the execution service. Absent on older servers. */
  activeTasks?: boolean
}

export interface UpdateSelection {
  channel: UpdateChannel
  commit: string
  tag: string
  /** Start only if the execution service still reports no active tasks. */
  requireIdle?: boolean
}

export interface AccountQuota {
  /** Unix milliseconds, including resetsAt. */
  updatedAt: number
  source?: string
  expiresAt?: number
  details?: string[]
  windows: {
    remaining: number
    minutes?: number
    resetsAt?: number
    label?: string
    group?: string
    models?: string[]
    detail?: string
  }[]
  stale?: boolean
}

export interface ModelInfo {
  id: string
  displayName: string
  /** Reasoning effort levels this model advertises, cheapest first. */
  efforts?: string[]
  /** The provider's default effort when a turn does not override it. */
  defaultEffort?: string
  /** Maximum context window reported by the provider, in tokens. */
  contextWindow?: number
}

/** A workspace root the agent may operate in. */
export interface Project {
  id: string
  name: string
  path: string
  isGitRepo: boolean
  gitBranch?: string | null
}

/** A Runner-local display name for a project or session working directory. */
export interface ProjectName {
  path: string
  name: string
}

// ----------------------------------------------------------------- health

/**
 * Which build one half of the app is running.
 *
 * This exists because a deployment is TWO halves that go stale independently:
 * the web `dist` is read from disk on every request, so rebuilding the front end
 * takes effect immediately, while the server loads its `dist` once at process
 * start. So "am I running the latest code?" has two different answers at the same
 * moment, and only the build itself can supply them.
 *
 * `commit` is deliberately nullable: the Docker build does not copy `.git`, so
 * there is nothing to ask. Consumers must compare commits only when BOTH sides
 * have one, and must never treat a null as "different".
 */
export interface BuildInfo {
  version: string
  /** Short commit the build came from, when the build could see a git repo. */
  commit: string | null
  /** True when the tree had uncommitted changes — the commit alone then lies. */
  dirty: boolean
  /**
   * When the build ran, or null when there was no build: `vite serve` compiles
   * on the fly, and a server reporting null is running its sources (`tsx watch`)
   * or a hand-rolled `tsc` output that never went through `postbuild`.
   */
  builtAt: number | null
}

/**
 * `GET /api/health` — unauthenticated, so it carries nothing secret.
 */
export interface HealthResponse {
  ok: true
  /** Seconds since the process started; 0 right after a restart. */
  uptime: number
  /** The build the running process loaded — fixed at startup, on purpose. */
  build: BuildInfo
  /**
   * The stamp sitting in `dist` right now. Different from `build` means the
   * backend was rebuilt but the service was never restarted, which is the
   * failure this whole pair of fields exists to make visible. Null when there
   * is no such file (development).
   */
  buildOnDisk: BuildInfo | null
  providers: { id: ProviderId; ready: boolean | null }[]
  roots: string[]
  terminal: { enabled: boolean; reason?: string }
}

// --------------------------------------------------------------- sessions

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
  /**
   * Hidden from the list unless the caller asks for archived ones.
   *
   * The two providers disagree about where this lives, and that is deliberate:
   * Codex has it in the app-server (`thread/archive` / `thread/unarchive`), so
   * the flag is read straight off the thread. Claude has no such concept, so
   * its provider keeps the flag in `providers/sessionPrefs.ts` instead. Either
   * way it is reported here, because the client cannot tell the difference and
   * must not have to.
   *
   * Omitted rather than `false` in the common case: this rides on every summary
   * and the listing of 50 sessions should not carry 50 falses.
   */
  archived?: boolean
  /**
   * Pinned to the top of the list, above the "recently touched" order.
   *
   * Purely this app's own state — neither backend has a notion of it — so both
   * providers keep it in `sessionPrefs.ts`. See the eviction caveat there.
   */
  pinned?: boolean
  /** Current/default reasoning effort for the selected model, when known. */
  reasoningEffort?: string | null
  /**
   * The permission level this backend last drove the session with, when it
   * knows one.
   *
   * A starting point for the picker, not a claim about the machine: it is what
   * this backend last SENT, and the next message re-asserts whatever the picker
   * shows. So the load-bearing invariant is "the card on screen == the pair in
   * the next `turn/start`", which holds regardless of what anything else has
   * done to the same session since (a desktop client, say). That is why these
   * two fields seed the composer instead of the composer's own default — it is
   * what stops a session created with 完全访问 from being silently downgraded by
   * the first message.
   *
   * Both providers learn it the same way, from `providers/sessionPrefs.ts`,
   * because neither backing store can report it: Claude's SDK knows nothing
   * about how a session was configured, and a Codex `Thread` has no
   * sandbox/approvalPolicy field. The two halves are kept independent rather
   * than collapsed into a level, because the app-server treats them that way.
   *
   * Claude and supported Antigravity environments use `approvalPolicy: 'auto'`.
   * Antigravity also exposes its native planning and edit approval modes.
   *
   * `undefined` means "not known" and is a real answer — a session this backend
   * never drove, one whose entry was evicted, or a Codex pair outside the three
   * cards the composer can express (it offers sandbox and approval policy as
   * two independent choices, so nine combinations can be created and only three
   * are expressible here). Consumers must fall back to their own default, never
   * to the last level the user picked — and an unrecognized pair must never
   * light up the unattended one.
   */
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
  /**
   * Opaque cursor for loading the next (older) page, passed back verbatim as
   * the `cursor` query parameter of `GET /api/sessions/:id`.
   *
   * May point inside a turn; clients must never parse it.
   */
  nextCursor?: string | null
  /**
   * Older history exists, possibly within the first returned turn.
   *
   * Separate from `nextCursor`, and not merely "is there a cursor": a provider
   * with no paging of its own can say "there is more" without being able to
   * hand out a cursor, and the client must then show the missing turns as
   * unreachable rather than offering a button that cannot work.
   *
   * Omitted when false, since this rides on every transcript.
   */
  hasMore?: boolean
}

export interface CreateSessionOptions {
  provider: ProviderId
  cwd: string
  model?: string
  sandbox?: SandboxMode
  approvalPolicy?: ApprovalPolicy
}

export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'
/**
 * The union includes provider-specific modes. Each provider validates the
 * selections it can apply.
 *
 * It travels in this field rather than in one of its own because the pair is the
 * only channel a permission level has: the composer sends `(sandbox,
 * approvalPolicy)` on every turn and the session reports the same pair back, so
 * "the card on screen == the pair in the next turn/start" stays literally true
 * with one source. A second field would give the card two sources and an
 * untested precedence rule between them.
 *
 * This package cannot enforce anything (types only). The enforcement points are
 * `codex/permission.ts`'s `isApprovalPolicy` — called by `CodexProvider` wherever
 * a client-supplied value would otherwise reach the app-server — and the web
 * app's `permissionCardsFor`, which does not offer the card for a provider that
 * has no such mode.
 */
export type ApprovalPolicy = 'untrusted' | 'on-request' | 'never' | 'auto' | 'accept-edits' | 'plan'

// ------------------------------------------------------------------ files

export interface FileEntry {
  name: string
  path: string
  type: 'file' | 'directory'
  size?: number
}

export interface FileContent {
  path: string
  text: string
  truncated: boolean
  bytes: number
  /**
   * A short digest of the bytes this text was decoded from, for the save path's
   * optimistic-concurrency check.
   *
   * Necessary rather than polite: an agent is usually editing the same tree, so
   * a phone that saved what it read ten minutes ago would silently revert
   * everything written in between. Sent back with the save, and a mismatch is a
   * 409 the client resolves by re-reading — never by overwriting.
   *
   * Absent for a file too large to read whole (`truncated`), which is also the
   * one case that cannot be saved at all.
   */
  rev?: string
}

// --------------------------------------------------- Codex global documents

export type CodexGlobalCategory = 'rules' | 'skills' | 'memory' | 'hooks'

export interface CodexGlobalEntry {
  id: string
  category: CodexGlobalCategory
  title: string
  path: string
  relativePath: string
  source: string
  exists: boolean
  bytes: number
  updatedAt: number
}

export type GlobalSettingsAgent = AgentProfileId

export interface AgentGlobalCatalog {
  configDir?: string
  codexHome?: string
  entries: CodexGlobalEntry[]
  warnings: string[]
  memoryEnabled: boolean | null
}

export interface CodexGlobalCatalog extends AgentGlobalCatalog {
  codexHome: string
}

export interface CodexGlobalDocument {
  entry: CodexGlobalEntry
  text: string
  revision: string
  truncated: boolean
  editable: boolean
  /** Files belonging to the selected skill, including its SKILL.md. */
  files: CodexGlobalEntry[]
}

export interface CodexMcpSettings {
  revision: string
  projects?: string[]
  project?: string
  sources?: string[]
  source?: string
  servers: {
    name: string
    transport: 'stdio' | 'http' | 'sse' | 'ws' | null
    enabled: boolean
    editable: boolean
  }[]
}

export interface CodexMcpDocument {
  text: string
  revision: string
}

export type CodexMcpChange = { name: string; revision: string; project?: string; source?: string } & (
  | { action: 'save'; text: string; create: boolean }
  | { action: 'remove' }
  | { action: 'toggle'; enabled: boolean }
)

export interface CodexMcpStatus {
  connected: boolean
  auth: 'unknown' | 'unsupported' | 'notLoggedIn' | 'bearerToken' | 'oAuth'
  tools: string[]
}

export interface CodexPlugins {
  plugins: {
    id: string
    name: string
    marketplace: string
    description?: string
    version?: string
    installed: boolean
    enabled: boolean
    available: boolean
    removable?: boolean
  }[]
  loadErrors: number
  configurations?: { path: string; text: string; revision: string }[]
}

export type CodexPluginChange =
  | { action: 'install' | 'uninstall'; id: string }
  | { action: 'toggle'; id: string; enabled: boolean }
  | { action: 'addMarketplace'; source: string }
  | { action: 'installFromSource'; source: string }
  | { action: 'saveConfig'; path: string; text: string; revision: string }

export interface CodexHook {
  key: string
  hash: string
  event: string
  source: string
  path: string
  command: string
  matcher: string | null
  group?: string
  enabled: boolean
  managed: boolean
  trust: 'managed' | 'untrusted' | 'trusted' | 'modified' | null
}

export interface CodexHooksSettings {
  enabled: boolean
  revision: string
  file: CodexGlobalDocument | null
  inline: string
  hooks: CodexHook[]
  warnings: string[]
}

export type CodexHooksChange =
  | { action: 'toggle'; enabled: boolean; revision: string }
  | { action: 'saveFile' | 'saveInline'; text: string; revision: string }
  | { action: 'trust'; key: string; hash: string }
  | { action: 'toggleHook'; key: string; hash: string; enabled: boolean }

// --------------------------------------------------------------- runners

export interface RunnerInfo {
  workbenchP2p?: boolean
  /** Existing direct peers authorized for this login while the Runner control link is offline. */
  offlinePeerIds?: string[]
  id: string
  name: string
  online: boolean
  lastSeen: number | null
  /**
   * Present only on runners whose credentials live in the Hub's store (i.e.
   * created from the settings page or `create-runner.mjs`). The Hub's default
   * local runner is managed by the Hub process and has no flag.
   */
  managed?: boolean
  /** Older Hubs omit this field. */
  workbenchEnabled?: boolean
}

export interface CreateRunnerRequest {
  name: string
}

export interface RenameRunnerRequest {
  name: string
}

export interface SetRunnerWorkbenchRequest {
  workbenchEnabled: boolean
}

/** The only response that ever carries a plaintext token; it is not stored. */
export interface RunnerTokenResponse {
  id: string
  name: string
  token: string
}

// ------------------------------------------------------------------- auth

export interface LoginRequest {
  pin: string
}
export interface LoginResponse {
  ok: true
  expiresAt: number
  /** Returned only when the client requests Bearer token auth (`X-AiveOS-Auth: bearer`). */
  token?: string
}
export interface MediaTicketResponse {
  ticket: string
  expiresAt: number
}
export interface PairingCodeResponse {
  code: string
  expiresAt: number
}
export interface PairingExchangeRequest {
  code: string
}
export interface QrLoginChallengeResponse {
  id: string
  secret: string
  expiresAt: number
}
export interface QrLoginPollResponse {
  status: 'pending' | 'approved' | 'expired'
  expiresAt?: number
}
export interface PushTokenRequest {
  platform: 'android' | 'ios'
  token: string
  deviceId?: string
}
export type AuthSessionVia = 'pin' | 'pairing' | 'qr'

export interface AuthSessionInfo {
  id: string
  /** Friendly device label derived from client header or User-Agent. */
  label: string
  via: AuthSessionVia
  ip?: string
  createdAt: number
  lastSeenAt: number
  expiresAt: number
  current: boolean
}

export interface AuthSessionsResponse {
  data: AuthSessionInfo[]
}

export interface MeResponse {
  authenticated: boolean
  sessionId?: string
  sessionVia?: AuthSessionVia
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
  | { type: 'conversation.confirm'; threadId: string; clientMessageId: string }
  | { type: 'conversation.resolve'; threadId: string; operationId: string; action: 'check' | 'discard' }
  | { type: 'conversation.retry'; threadId: string; operationId: string; clientMessageId: string }
  | { type: 'interrupt'; threadId: string; turnId: string }
  | {
      type: 'answerApproval'
      requestId: string
      decision: ApprovalDecision
      /**
       * Chosen option labels, one entry per `ApprovalRequest.questions` entry,
       * in the same order — empty for a request with no questions, and for any
       * request whose answer is a verdict rather than a choice.
       *
       * Positional rather than keyed by question text: the text is prose the
       * agent wrote, and a provider that needs it as a key can reconstruct that
       * pairing itself (Claude's does). Multipart answers — the ones where the
       * user picked several options — are the whole array for that question,
       * not a pre-joined string: joining is the provider's encoding to choose.
       */
      answers?: string[][]
    }
  | { type: 'ping' }

/**
 * A client message as it appears on the wire: the union above plus the
 * correlation id the client generates. The server MUST echo it back verbatim
 * in the `ack`/`nack`, otherwise the client cannot match the reply to the
 * request it is waiting on and the command hangs.
 *
 * This field is deliberately NOT called `requestId`: `answerApproval` already
 * has a `requestId` meaning the id of the approval being answered. Two
 * different things under one name in the same object is not a hypothetical
 * hazard — the client builds its envelope by spreading the message and adding
 * the correlation id, so the later property silently wins and the approval id
 * is lost on the wire.
 */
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

// ------------------------------------------------------------ git & worktree

export interface GitFileStatus {
  /** Path relative to the Git repository root, POSIX slashes. */
  path: string
  /** Original relative path when renamed or copied. */
  origPath?: string
  /** Absolute path on the runner filesystem. */
  fullPath: string
  /** Single-character index (staged) status from `git status --porcelain=v1`. */
  index: string
  /** Single-character working-tree (unstaged) status from `git status --porcelain=v1`. */
  working: string
  untracked: boolean
  staged: boolean
  unstaged: boolean
}

export interface GitStatusResponse {
  isRepo: boolean
  repoRoot: string
  branch: string | null
  upstream: string | null
  ahead: number
  behind: number
  /** Optional for runners predating the staged-content check. */
  stagedRevision?: string
  files: GitFileStatus[]
}

export interface GitBranchesResponse {
  current: string | null
  branches: string[]
}

export interface GitCommitResult {
  hash: string
  summary: string
}

export interface GitWorktree {
  path: string
  head: string
  branch: string | null
  detached: boolean
  bare: boolean
  main: boolean
}

export interface GitWorktreesResponse {
  repoRoot: string
  worktrees: GitWorktree[]
}

// ------------------------------------------------------------ workspace search

export interface FileFindEntry {
  /** Absolute path on the runner filesystem. */
  path: string
  /** Path relative to the searched root, POSIX slashes. */
  relativePath: string
  name: string
}

export interface FileFindResponse {
  root: string
  data: FileFindEntry[]
  truncated: boolean
}

export interface FileSearchMatch {
  /** Absolute path on the runner filesystem. */
  path: string
  /** Path relative to the searched root, POSIX slashes. */
  relativePath: string
  line: number
  column: number
  text: string
}

export interface FileSearchResponse {
  root: string
  data: FileSearchMatch[]
  truncated: boolean
}

// --------------------------------------------------------------- port preview

export interface PreviewPortInfo {
  port: number
  address: string
  pid?: number
  process?: string
}

export interface PreviewPortsResponse {
  data: PreviewPortInfo[]
}
