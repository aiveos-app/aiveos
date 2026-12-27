import { QuotaCache } from '../providers/accountQuota.js'
import { NativeAgentConfigStore } from '../agents/nativeConfig.js'
import { CodexQuota } from './quota.js'
import { TurnRetryStore } from '../providers/turnRetries.js'
/**
 * AgentProvider implementation backed by `codex app-server`.
 *
 * This is the only file that knows both worlds: it makes Codex RPC calls and
 * emits normalized AgentEvents. Swapping in a Claude provider later means
 * implementing the same interface in providers/types.ts — nothing above this
 * layer changes.
 */
import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import path from 'node:path'
import type {
  AgentEvent,
  AgentItem,
  AgentInput,
  ApprovalDecision,
  ModelInfo,
  Project,
  SessionSummary,
  SessionStatus,
  Transcript,
  TranscriptTurn,
  ApprovalPolicy,
  SandboxMode,
} from '@aiveos/protocol'
import { AppServerClient, type ServerRequestContext } from './AppServerClient.js'
import { AppServerSupervisor } from './supervisor.js'
import type { AgentConnection } from '../agents/profileRuntime.js'
import { CodexGlobalError, type GlobalSkillLocation } from '../agents/codexGlobal.js'
import { codexNativeModelProvider } from '../agents/codexNativeProvider.js'

const CODEX_REASONING_MODEL_RE = /^(?:gpt-(?:[5-9]|\d{2,})(?:[.-]|$)|o\d+(?:[.-]|$)|codex(?:[.-]|$))/i
const DEFAULT_CODEX_EFFORTS = ['low', 'medium', 'high', 'xhigh']

function effortFields(value: any): { efforts?: string[]; defaultEffort?: string } {
  const rawList =
    value?.supportedReasoningEfforts ??
    value?.supported_reasoning_efforts ??
    value?.reasoningEfforts ??
    value?.reasoning_efforts ??
    value?.efforts
  const efforts = Array.isArray(rawList)
    ? [
        ...new Set(
          rawList
            .map((e: any) =>
              typeof e === 'string' ? e.trim() : (e?.reasoningEffort ?? e?.reasoning_effort ?? e?.effort ?? '').trim(),
            )
            .filter(Boolean),
        ),
      ]
    : undefined
  const rawDefault =
    value?.defaultReasoningEffort ?? value?.default_reasoning_effort ?? value?.defaultEffort ?? value?.default_effort
  const defaultEffort = typeof rawDefault === 'string' && rawDefault.trim() ? rawDefault.trim() : undefined
  return {
    efforts: efforts?.length ? efforts : undefined,
    defaultEffort,
  }
}

function bareModelId(id: string): string {
  const trimmed = id.trim()
  const slash = trimmed.lastIndexOf('/')
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed
}

function modelVariantSuffix(bareId: string): string | null {
  const match = /^gpt-\d+(?:\.\d+)?-([a-z0-9-]+)$/i.exec(bareId)
  return match ? match[1].toLowerCase() : null
}

function enrichCodexModel(model: ModelInfo, catalog: ModelInfo[]): ModelInfo {
  if (model.efforts?.length) return model
  const bare = bareModelId(model.id).toLowerCase()
  const exact = catalog.find((item) => item.efforts?.length && bareModelId(item.id).toLowerCase() === bare)
  if (exact) {
    return {
      ...model,
      efforts: exact.efforts,
      defaultEffort: model.defaultEffort ?? exact.defaultEffort,
      ...(model.contextWindow || !exact.contextWindow ? {} : { contextWindow: exact.contextWindow }),
    }
  }
  if (!CODEX_REASONING_MODEL_RE.test(bare)) return model
  const suffix = modelVariantSuffix(bare)
  const sibling = suffix
    ? catalog.find((item) => item.efforts?.length && modelVariantSuffix(bareModelId(item.id)) === suffix)
    : undefined
  const fallback = sibling ?? catalog.find((item) => item.efforts?.length)
  return {
    ...model,
    efforts: fallback?.efforts ?? DEFAULT_CODEX_EFFORTS,
    defaultEffort: model.defaultEffort ?? fallback?.defaultEffort ?? 'medium',
  }
}

async function gatewayModels({ url, headers }: { url: URL; headers: Headers }): Promise<ModelInfo[]> {
  const base = url.pathname.replace(/\/+$/, '')
  const signal = AbortSignal.timeout(4000)
  for (const suffix of base.endsWith('/v1') ? ['/models'] : ['/models', '/v1/models']) {
    url.pathname = base + suffix
    const response = await fetch(url, { headers, signal, redirect: 'error' })
    if (response.status === 404 || response.status === 405) continue
    if (!response.ok) return []
    const payload = await response.json()
    const rows = Array.isArray(payload) ? payload : (payload?.data ?? payload?.models)
    if (!Array.isArray(rows)) return []
    return rows.flatMap((row): ModelInfo[] => {
      const id = typeof row === 'string' ? row : (row?.id ?? row?.model ?? row?.slug)
      if (
        typeof id !== 'string' ||
        !id.trim() ||
        id.trim() === 'codex-auto-review' ||
        row?.hidden ||
        row?.visibility === 'hide'
      )
        return []
      const parsedEfforts = effortFields(row)
      return [
        {
          id: id.trim(),
          displayName: id.trim(),
          ...(parsedEfforts.efforts ? { efforts: parsedEfforts.efforts } : {}),
          ...(parsedEfforts.defaultEffort ? { defaultEffort: parsedEfforts.defaultEffort } : {}),
          ...contextWindowField(row),
        },
      ]
    })
  }
  return []
}

function contextWindowField(value: any): { contextWindow?: number } {
  const candidate = value?.contextWindow ?? value?.context_window ?? value?.context_length ?? value?.max_context_length
  return typeof candidate === 'number' && Number.isSafeInteger(candidate) && candidate > 0
    ? { contextWindow: candidate }
    : {}
}
import {
  answersForQuestions,
  codexHandoffText,
  mapNotification,
  mapThreadStatus,
  normalizeApproval,
  normalizeItem,
  type MapItemOptions,
} from './mapEvents.js'
import {
  isApprovalPolicy,
  isUnattended,
  mergePermission,
  permissionPairFrom,
  sandboxPolicyFor,
  type PermissionPair,
} from './permission.js'
import {
  ProviderDispatchRejectedError,
  SessionInUseError,
  SessionNotFoundError,
  SessionProviderMismatchError,
  UnknownApprovalError,
  type CreateSessionOptions,
  type ListSessionsOptions,
  type SessionMcpServer,
  type TurnOptions,
} from '../providers/types.js'
import { listWorkspaceProjects } from '../providers/git.js'
import { codexItemPage, turnTime, type HistoryTurn } from './itemPage.js'
import { SessionPrefsStore } from '../providers/sessionPrefs.js'
import { capImages, MAX_PER_MESSAGE, ImageStore } from '../images/store.js'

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

interface PendingApproval {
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
const ATTENTION: SessionStatus[] = ['waitingApproval', 'waitingInput']
const CODEX_MODEL_CACHE_TTL_MS = 2 * 60 * 60_000
const RESUBSCRIBE_CONCURRENCY = 8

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
function isUnmaterializedThreadError(err: unknown): boolean {
  const message = (err as Error)?.message ?? ''
  return (
    message.includes('no rollout found') ||
    message.includes('is not materialized yet') ||
    message.includes('missing source rollout')
  )
}

function isActiveWriterError(err: unknown): boolean {
  return ((err as Error)?.message ?? '').includes('already has an active writer')
}

function isProviderMismatchError(err: unknown): boolean {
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
function isUnknownThreadError(err: unknown): boolean {
  const message = (err as Error)?.message ?? ''
  return (
    message.includes('no rollout found') ||
    message.includes('thread not found') ||
    message.includes('thread not loaded') ||
    message.includes('is not materialized yet')
  )
}

export class CodexProvider extends EventEmitter {
  readonly id = 'codex' as const
  readonly displayName = 'Codex'

  #quota = new CodexQuota(() => this.#client.request('account/rateLimits/read', {}))

  #gatewayQuota = new QuotaCache()
  #proxyEnv?: CodexProviderOptions['proxyEnv']

  async accountQuota(refresh: boolean) {
    const active = this.#connection?.()
    const env = { ...process.env, ...this.#proxyEnv?.() }
    if (active?.baseUrl)
      return this.#gatewayQuota.gateway(active.baseUrl, active.apiKey, env, refresh, undefined, active.name)
    const gateway = !active && this.#nativeConfig?.codexModelSource(true).gateway
    if (gateway) return this.#gatewayQuota.gateway(gateway.url.href, '', env, refresh, gateway.headers)
    const provider = this.#supervisor.modelProvider
    if (active?.apiKey || (provider && provider !== 'openai')) return null
    return this.#quota.read(refresh)
  }

  #client: AppServerClient
  #supervisor: AppServerSupervisor
  #roots: string[]
  #pendingApprovals = new Map<string, PendingApproval>()
  /** threadId -> live status, maintained from status-changed notifications. */
  #status = new Map<string, SessionStatus>()
  #acceptedDispatches = new Map<string, string>()
  /** Threads loaded in the current app-server process. */
  #attached = new Set<string>()
  #retryNotices = new Map<string, Extract<AgentEvent, { kind: 'error' }>>()
  #retryHistory: TurnRetryStore
  #prefs: SessionPrefsStore
  /**
   * Where the pictures a user attached are cached, or undefined when there is
   * no state directory (tests, one-shot scripts). Undefined means images are
   * simply not shown — never that a raw `data:` URL reaches an item.
   *
   * A separate instance from the route's, and safe because this class is
   * stateless: the files are the whole of it (see `images/store.ts`).
   */
  #images?: ImageStore
  #onNotice: (line: string) => void
  /**
   * Threads whose restored permission level has already been reported.
   *
   * Not a nicety: `resumeSession` runs on every open (the web calls it twice —
   * `POST /open` and then the WS `subscribe`), on every reconnect via
   * `resubscribeAll()`, and once more per extra client that subscribes. Warning
   * each time would turn a phone that reconnects on a flaky network into a
   * stream of `warn` lines, which is how a real warning gets ignored.
   */
  #noticed = new Set<string>()
  #userAgent?: string
  #started = false
  #restartQueue = Promise.resolve()
  #releaseOnReconnect = false
  #connection?: AgentConnection
  #nativeConfig?: NativeAgentConfigStore
  #gatewayContributedModels = false
  #lastModels: ModelInfo[] = []
  #lastModelsAt = 0
  #modelsPending?: Promise<ModelInfo[]>
  #resolveSessionMcp?: (sessionId: string) => SessionMcpServer | undefined

  constructor(opts: CodexProviderOptions) {
    super()
    this.#proxyEnv = opts.proxyEnv
    this.#connection = opts.attachUrl ? undefined : opts.connection
    if (!opts.attachUrl && opts.stateDir) this.#nativeConfig = new NativeAgentConfigStore(opts.stateDir)
    this.#roots = opts.workspaceRoots
    this.#retryHistory = new TurnRetryStore(
      opts.stateDir ? path.join(opts.stateDir, 'codex-retries.json') : undefined,
      opts.onLog,
    )
    this.#onNotice = opts.onNotice ?? ((line) => this.emit('log', line))
    this.#resolveSessionMcp = opts.resolveSessionMcp
    this.#prefs = new SessionPrefsStore(
      opts.stateDir ? path.join(opts.stateDir, 'codex-sessions.json') : undefined,
      opts.onLog,
    )
    this.#images = opts.stateDir ? new ImageStore(path.join(opts.stateDir, 'images'), opts.onLog) : undefined
    this.#supervisor = new AppServerSupervisor({
      attachUrl: opts.attachUrl,
      port: opts.port,
      bin: opts.bin,
      agentsDir: opts.agentsDir,
      stateDir: opts.stateDir,
      onLog: opts.onLog,
      connection: opts.connection,
      proxyEnv: opts.proxyEnv,
    })
    this.#client = new AppServerClient({
      url: this.#supervisor.url,
      beforeReady: (request) => this.#supervisor.configureClient(request),
    })
    this.#wire()
  }

  /**
   * What this backend last drove `threadId` with, or `null` when it has never
   * driven it (or the stored value is unusable).
   *
   * Deliberately not asked of the app-server: `Thread` has no such fields, and
   * the ones `thread/start`/`thread/resume` return are documented as legacy
   * with an unclear "current vs creation default" meaning.
   */
  #remembered(threadId: string): PermissionPair | null {
    const stored = this.#prefs.get(threadId)
    if (!stored) return null
    return permissionPairFrom(stored.sandbox, stored.approvalPolicy)
  }

  /**
   * Use the actual managed process's provider, including its original casing.
   * An external server owns provider selection, so leave its value untouched.
   */
  #currentModelProvider(): string | undefined {
    if (!this.#connection) return undefined
    return this.#supervisor.modelProvider
  }

  /**
   * The remembered pair shaped for a `SessionSummary`: both fields or neither.
   *
   * Never half of one. The picker matches a card on the exact pair, so half a
   * pair could not seed it, and an absent field already means "not known" to
   * every consumer. Spread into the summary literals below.
   */
  #lastPair(threadId: string): Pick<SessionSummary, 'sandbox' | 'approvalPolicy'> {
    const pair = this.#remembered(threadId)
    if (!pair) return {}
    return { sandbox: pair.sandbox, approvalPolicy: pair.approvalPolicy }
  }

  /**
   * How a session is filed in the list, shaped for a `SessionSummary`.
   *
   * `pinned` is ours — the app-server has no such concept — so it comes from
   * `sessionPrefs.ts` like the permission pair does, and is omitted (rather
   * than written as `false`) when it was never set.
   *
   * `archived` is NOT here, and that asymmetry with Claude is deliberate:
   * archiving is the app-server's own state, and `Thread` carries no flag for
   * it — the only way to learn it is to ask `thread/list` for the archive, so a
   * single-thread read genuinely cannot report it. Every consumer of the flag
   * is looking at a row from that list. Storing a copy here as well would give
   * the same fact two sources that can disagree, which is worse than a field
   * that is absent where it is not knowable.
   */
  #filedAs(threadId: string): Pick<SessionSummary, 'pinned'> {
    const stored = this.#prefs.get(threadId)
    return stored?.pinned ? { pinned: true } : {}
  }

  /**
   * The mapper options for one item, carrying this provider's image store.
   *
   * Built per item rather than once, so the per-message cap below is a cap on
   * one message's images. Fresh options per call also mean a reply that fails
   * to store does not consume another image's budget.
   *
   * With no store (no `stateDir`) this returns nothing at all, and
   * `normalizeItem` then never looks at the image parts — which is what keeps
   * a test or a one-shot script from dragging `data:` URLs onto the wire.
   */
  #imageOptions(): MapItemOptions {
    const store = this.#images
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

  /**
   * A thread-scoped request, with "there is no such thread" turned into
   * `SessionNotFoundError` so the routes can answer 404.
   *
   * The prose is the only signal available — every one of these arrives as a
   * generic `-32600`, so a code check cannot separate an unknown thread from
   * any other invalid request (same constraint as the predicates above).
   * Wrapped here rather than at each call site so the wording lives in one
   * place and a future RPC cannot forget it.
   */
  async #threadRpc<T>(threadId: string, method: string, params: Record<string, unknown> = {}): Promise<T> {
    try {
      return (await this.#client.request(method, { threadId, ...params })) as T
    } catch (err) {
      if (isUnknownThreadError(err)) throw new SessionNotFoundError(threadId)
      throw err
    }
  }

  // ------------------------------------------------------------- lifecycle

  #wire() {
    this.#client.on('notification', (method, params) => {
      if (method === 'account/updated') this.#quota.clear()
      if (method === 'account/rateLimits/updated') this.#quota.update(params?.rateLimits)
      if (method === 'item/started' || method === 'item/completed') {
        const dispatchId = params?.item?.clientId
        if (
          params?.item?.type === 'userMessage' &&
          typeof dispatchId === 'string' &&
          typeof params.threadId === 'string' &&
          typeof params.turnId === 'string'
        ) {
          this.#rememberDispatch(params.threadId, dispatchId, params.turnId)
        }
      }
      if (
        method === 'warning' &&
        typeof params?.message === 'string' &&
        /^Model metadata for .+ not found\. Defaulting to fallback metadata\b/.test(params.message)
      ) {
        this.#onNotice(`Codex: ${params.message}`)
        return
      }
      // Track status locally so session lists can badge "needs attention"
      // without polling every thread.
      if (method === 'thread/status/changed' && params?.threadId) {
        this.#status.set(params.threadId, mapThreadStatus(params.status))
        if (params.status?.type === 'notLoaded') this.#attached.delete(params.threadId)
        else this.#attached.add(params.threadId)
      }
      // Images are stored here, on the one funnel every live event passes
      // through, so a raw data URL can never reach an AgentEvent. Same call for
      // `item/started` and `item/completed` — the latter replaces the former
      // wholesale, so resolving in only one of them would blank the thumbnail.
      let event = mapNotification(method, params, this.#imageOptions())
      // The app-server records no time on a message item. A user message
      // echoed while a turn runs (a steer) is its own bubble, so it gets the
      // moment it was accepted rather than the turn's start. Stamped here, on
      // the one funnel live events pass through, and only when the item is a
      // user message: `normalizeItem` is shared with the history read, where
      // "now" would be a fabrication.
      if (
        event &&
        (event.kind === 'item.started' || event.kind === 'item.updated' || event.kind === 'item.completed') &&
        event.item.kind === 'message' &&
        event.item.role === 'user'
      ) {
        event = { ...event, item: { ...event.item, at: event.item.at ?? Date.now() } }
      }
      if (event) {
        if ('threadId' in event && event.threadId) {
          if (event.kind === 'error' && event.willRetry) {
            this.#retryNotices.set(event.threadId, event)
            if (event.turnId) {
              const item = this.#retryHistory.add({ ...event, threadId: event.threadId, turnId: event.turnId })
              this.emit('event', { kind: 'item.updated', threadId: event.threadId, turnId: event.turnId, item })
            }
          } else if (
            event.kind === 'delta' ||
            event.kind === 'turn.started' ||
            event.kind === 'turn.completed' ||
            event.kind === 'error'
          )
            this.#retryNotices.delete(event.threadId)
        }
        // The app-server resolves a request by itself sometimes — the turn is
        // interrupted, or the client that was being asked goes away. The
        // resulting `approval.resolved` is broadcast like any other, but the
        // pending entry has to go too, or `answerApproval` keeps accepting an
        // answer for a request that no longer exists.
        if (event.kind === 'approval.resolved') this.clearApproval(event.requestId)
        this.emit('event', event)
      }
    })

    this.#client.setServerRequestHandler((ctx) => this.#onServerRequest(ctx))

    this.#client.on('ready', (info) => {
      this.#quota.clear()
      this.#userAgent = info.userAgent
      this.emit('ready', info)
    })

    this.#client.on('reconnected', () => {
      // Subscriptions live in app-server memory and are gone after a restart.
      this.#attached.clear()
      if (this.#releaseOnReconnect) {
        this.#releaseOnReconnect = false
        return
      }
      this.emit('reconnected')
    })

    this.#client.on('disconnected', (err) => {
      this.#clearPendingApprovals()
      this.emit('disconnected', err)
    })
    this.#client.on('error', (err) => this.emit('error', err))
    this.#supervisor.on('log', (line: string) => this.emit('log', line))
  }

  #clearPendingApprovals(): void {
    if (this.#pendingApprovals.size === 0) return
    const pending = [...this.#pendingApprovals.entries()]
    this.#pendingApprovals.clear()
    for (const [requestId, entry] of pending) {
      this.emit('event', {
        kind: 'approval.resolved',
        threadId: entry.threadId,
        requestId,
      } satisfies AgentEvent)
    }
  }

  async start(): Promise<void> {
    if (this.#started) return
    await this.#supervisor.start()
    await this.#client.start()
    this.#started = true
  }

  async stop(): Promise<void> {
    this.#attached.clear()
    await this.#client.close()
    await this.#supervisor.stop()
    this.#started = false
  }

  /** Respawn with the current runtime/profile and wait for an authenticated connection. */
  restartAppServer(releaseSessions = false): Promise<void> {
    const restart = this.#restartQueue.then(async () => {
      this.#quota.clear()
      this.#lastModels = []
      this.#lastModelsAt = 0
      this.#gatewayContributedModels = false
      this.#clearPendingApprovals()
      if (releaseSessions) {
        this.#releaseOnReconnect = this.#started
        this.#attached.clear()
        this.#status.clear()
        this.#retryNotices.clear()
        this.#noticed.clear()
      }
      await this.#client.close()
      this.#started = false
      await this.#supervisor.restart()
      await this.#client.start()
      this.#started = true
    })
    this.#restartQueue = restart.catch(() => undefined)
    return restart
  }

  /** Subscribe to normalized events. Returns an unsubscribe function. */
  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.on('event', listener)
    return () => this.off('event', listener)
  }

  get ready(): boolean {
    return this.#client.isReady
  }

  get supportsLessonContext(): boolean {
    // The pinned app-server version is the first version verified by AiveOS
    // to render additionalContext marked untrusted as native tool output.
    const version = /^aiveos\/(\d+)\.(\d+)\.\d+(?:\s|$)/.exec(this.#userAgent ?? '')
    return this.ready && !!version && (Number(version[1]) > 0 || Number(version[2]) >= 174)
  }

  historyScope(): string {
    const profile = this.#connection?.()
    const scope: (string | number | undefined)[] = []
    if (this.#supervisor.isManaged) {
      const home = path.resolve(process.env.CODEX_HOME || path.join(homedir(), '.codex'))
      let modelProvider = this.#supervisor.modelProvider
      if (!modelProvider) {
        try {
          modelProvider = codexNativeModelProvider(home, Boolean(profile?.baseUrl || profile?.apiKey))
        } catch {
          // An invalid config cannot supply a resumable scope until it is fixed.
        }
      }
      scope.push(home, modelProvider, profile?.id, profile?.updatedAt)
    } else {
      scope.push(this.#supervisor.url)
    }
    return createHash('sha256').update(JSON.stringify(scope)).digest('hex')
  }

  hasPendingTurnWork(threadId: string): boolean {
    const status = this.#status.get(threadId)
    return status === 'working' || status === 'waitingApproval' || status === 'waitingInput'
  }

  #rememberDispatch(threadId: string, dispatchId: string, turnId: string): void {
    const key = JSON.stringify([threadId, dispatchId])
    if (!this.#acceptedDispatches.has(key) && this.#acceptedDispatches.size >= 256) {
      const oldest = this.#acceptedDispatches.keys().next().value
      if (oldest) this.#acceptedDispatches.delete(oldest)
    }
    this.#acceptedDispatches.set(key, turnId)
  }

  async findDispatchedTurn(threadId: string, dispatchId: string): Promise<{ turnId: string } | null> {
    const cached = this.#acceptedDispatches.get(JSON.stringify([threadId, dispatchId]))
    if (cached) return { turnId: cached }
    try {
      const result = await this.#client.request<{
        data?: { id: string; items?: { type: string; clientId?: string }[] }[]
      }>('thread/turns/list', { threadId, limit: 16, sortDirection: 'desc', itemsView: 'full' })
      const turn = result.data?.find((entry) =>
        entry.items?.some((item) => item.type === 'userMessage' && item.clientId === dispatchId),
      )
      if (typeof turn?.id !== 'string' || !turn.id) return null
      this.#rememberDispatch(threadId, dispatchId, turn.id)
      return { turnId: turn.id }
    } catch (err) {
      if (isUnmaterializedThreadError(err) || isUnknownThreadError(err)) return null
      throw err
    }
  }

  // --------------------------------------------------------------- probing

  get modelsUpdatedAt(): number | undefined {
    return this.#lastModelsAt || undefined
  }

  async probe() {
    try {
      if (!this.ready) await this.start()
      const fresh = this.#lastModels.length > 0 && Date.now() - this.#lastModelsAt < CODEX_MODEL_CACHE_TTL_MS
      const models = fresh ? this.#lastModels : await this.listModels()
      return {
        id: this.id,
        displayName: this.displayName,
        available: true,
        version: this.#userAgent ?? undefined,
        authenticated: true,
        detail: models.length ? undefined : 'no models reported',
      }
    } catch (err) {
      return {
        id: this.id,
        displayName: this.displayName,
        available: false,
        authenticated: false,
        detail: (err as Error).message,
      }
    }
  }

  async resolveDefaultModel(cwd: string): Promise<string> {
    const profile = this.#connection?.()
    if (profile?.model) return profile.model
    if (!this.ready) await this.start()
    const configured = await this.#client.request<{ config?: { model?: unknown } }>('config/read', { cwd })
    if (typeof configured.config?.model === 'string' && configured.config.model) return configured.config.model
    const fallback = (await this.#catalog()).visible.find((model) => model.isDefault)?.id
    if (!fallback) throw new Error('The Codex runtime did not report a default model')
    return fallback
  }

  async #catalog() {
    const models = new Map<string, ModelInfo & { isDefault?: boolean }>()
    const hidden = new Map<string, ModelInfo>()
    const seen = new Set<string>()
    let cursor: string | undefined
    do {
      const page: { data?: any[]; models?: any[]; nextCursor?: string | null } = await this.#client.request(
        'model/list',
        cursor ? { cursor } : {},
      )
      for (const m of page.data ?? page.models ?? []) {
        const id = m.id ?? m.model ?? m.slug
        if (!id || models.has(id)) continue
        const parsedEfforts = effortFields(m)
        const entry: ModelInfo & { isDefault?: boolean } = {
          id,
          displayName: m.displayName ?? m.name ?? id,
          efforts: parsedEfforts.efforts,
          defaultEffort: parsedEfforts.defaultEffort,
          ...contextWindowField(m),
          ...(m.isDefault ? { isDefault: true } : {}),
        }
        if (m.hidden) {
          if (!hidden.has(id)) hidden.set(id, entry)
          continue
        }
        models.set(id, entry)
      }
      cursor = page.nextCursor ?? undefined
      if (!cursor || seen.has(cursor)) break
      seen.add(cursor)
    } while (cursor)
    return { visible: [...models.values()], all: [...models.values(), ...hidden.values()] }
  }

  async listModels(_model?: string, refresh = false): Promise<ModelInfo[]> {
    if (!refresh && this.#modelsPending) return this.#modelsPending
    const pending = this.#fetchModels(refresh).finally(() => {
      if (this.#modelsPending === pending) this.#modelsPending = undefined
    })
    if (!refresh) this.#modelsPending = pending
    return pending
  }

  async #fetchModels(refresh: boolean): Promise<ModelInfo[]> {
    const hasPreviousCatalog = refresh && this.#lastModels.length > 0
    const profile = this.#connection?.()
    let source: ReturnType<NativeAgentConfigStore['codexModelSource']> | undefined
    try {
      if (!profile) source = this.#nativeConfig?.codexModelSource()
    } catch (error) {
      // A missing or unreadable local file must not disable the running app-server's catalog.
      if (hasPreviousCatalog) throw error
    }
    const [catalogResult, extra] = await Promise.all([
      this.#catalog(),
      source?.gateway ? gatewayModels(source.gateway).catch(() => []) : [],
    ])
    const catalog = catalogResult.visible
    const metadataSource = catalogResult.all
    // Some gateways never implement /models. Their native catalogue can
    // still change, but losing a previously available supplement is a failure.
    if (hasPreviousCatalog && !extra.length && (!catalog.length || (source?.gateway && this.#gatewayContributedModels)))
      return []
    const models: ModelInfo[] = catalog.map(({ isDefault: _, ...model }) => model)
    const known = new Set(models.map((model) => model.id))
    for (const model of extra) {
      if (!known.has(model.id)) models.push(enrichCodexModel(model, metadataSource))
      known.add(model.id)
    }
    this.#gatewayContributedModels = models.length > catalog.length
    // `model/list` is backed by Codex's local catalogue, which can contain
    // models from the native config and other profiles as well. When the
    // active profile has an explicit model list, that list is the authority
    // for the session picker; otherwise keep the catalogue fallback.
    let visible: ModelInfo[]
    if (profile?.models.length) {
      const byId = new Map(models.map((model) => [model.id, model]))
      visible = profile.models.map((id) => byId.get(id) ?? enrichCodexModel({ id, displayName: id }, metadataSource))
    } else {
      visible = models
    }
    const configured = profile?.model ?? source?.model
    let result = visible
    if (configured) {
      const entry =
        visible.find((model) => model.id === configured) ??
        enrichCodexModel({ id: configured, displayName: configured }, metadataSource)
      result = [entry, ...visible.filter((model) => model.id !== configured)]
    }
    if (result.length) {
      this.#lastModels = result
      this.#lastModelsAt = Date.now()
    }
    return result
  }

  async listGlobalSkills(): Promise<GlobalSkillLocation[]> {
    // Settings must remain usable while the agent is offline. This never
    // spawns a process just to browse global documents.
    if (!this.ready) throw new Error('Codex is offline')
    const result = (await this.#client.request('skills/list', { cwds: this.#roots, forceReload: true })) as {
      data?: Array<{ skills?: GlobalSkillLocation[] }>
    }
    return (result.data ?? []).flatMap((entry) => entry.skills ?? [])
  }

  requestGlobalSettings = <T>(method: string, params?: unknown): Promise<T> => {
    if (!this.ready) return Promise.reject(new CodexGlobalError('codex_global_offline', 503))
    return this.#client.request<T>(method, params)
  }

  async listProjects(): Promise<Project[]> {
    return listWorkspaceProjects(this.#roots)
  }

  // -------------------------------------------------------------- sessions

  async listSessions(opts: ListSessionsOptions = {}) {
    const res = (await this.#client.request('thread/list', {
      cwd: opts.cwd ?? undefined,
      limit: opts.limit ?? 50,
      // A Codex profile changes the credentials and endpoint used for the
      // next turn, but it does not define a separate conversation store. The
      // app-server defaults an omitted modelProviders filter to the currently
      // configured provider, which makes sessions disappear after switching
      // profiles (and also hides sessions created before the profile was
      // enabled). An explicitly empty list means "all providers".
      modelProviders: [],
      // NOTE: ThreadSortKey is snake_case on the wire — 'recency_at', not
      // 'recencyAt'. The server rejects the camelCase form with -32600.
      sortKey: 'recency_at',
      sortDirection: 'desc',
      // true = the archive, and ONLY the archive; false = everything else. The
      // two are disjoint sets, not a widening, which is why the flag below can
      // be filled in from the request.
      archived: opts.archived ?? false,
      // The app-server's own title filter. Its documented scope is the
      // EXTRACTED THREAD TITLE and it does not look at the transcript, so a hit
      // is not a promise that the word appears in the conversation — see
      // `ListSessionsOptions.search`. Empty string would be a filter matching
      // nothing on some servers, so it is sent as absent.
      searchTerm: opts.search || undefined,
    })) as any

    const data = res?.data ?? []
    return data.map((t: any): SessionSummary => {
      const status = this.#status.get(t.id) ?? mapThreadStatus(t.status)
      return {
        id: t.id,
        provider: this.id,
        title: t.name ?? t.preview?.slice(0, 60) ?? 'Untitled',
        preview: t.preview ?? '',
        cwd: t.cwd ?? '',
        projectId: t.cwd ?? null,
        status,
        model: t.model ?? null,
        reasoningEffort: t.reasoningEffort ?? null,
        createdAt: toMillis(t.createdAt),
        updatedAt: toMillis(t.recencyAt ?? t.updatedAt),
        needsAttention: ATTENTION.includes(status),
        ...this.#lastPair(t.id),
        ...this.#filedAs(t.id),
        // Every row of an archive listing is archived by construction — the
        // app-server filtered on exactly that. See `#filedAs` for why the flag
        // cannot come from the thread itself.
        ...(opts.archived ? { archived: true } : {}),
      }
    })
  }

  async getSession(threadId: string): Promise<SessionSummary | null> {
    let res: any
    try {
      res = await this.#client.request('thread/read', { threadId, includeTurns: false })
    } catch (err) {
      // `thread not loaded` here means the app-server has neither a rollout for
      // this id nor the thread in memory. A provider/model mismatch can leave
      // a perfectly valid saved thread unloaded, though, so ask the durable
      // list before declaring it gone. The list is explicitly unfiltered by
      // model provider for the same reason as `listSessions`.
      if (isUnknownThreadError(err)) return this.#sessionFromListing(threadId)
      throw err
    }
    const t = res?.thread
    if (!t) return null
    const status = this.#status.get(t.id) ?? mapThreadStatus(t.status)
    this.#status.set(t.id, status)
    // A disk read succeeds for unloaded threads too; it does not attach them.
    if (t.status?.type === 'notLoaded') this.#attached.delete(t.id)
    else this.#attached.add(t.id)
    return {
      id: t.id,
      provider: this.id,
      title: t.name ?? t.preview?.slice(0, 60) ?? 'Untitled',
      preview: t.preview ?? '',
      cwd: t.cwd ?? '',
      projectId: t.cwd ?? null,
      status,
      model: t.model ?? null,
      reasoningEffort: t.reasoningEffort ?? null,
      createdAt: toMillis(t.createdAt),
      updatedAt: toMillis(t.recencyAt ?? t.updatedAt),
      needsAttention: ATTENTION.includes(status),
      ...this.#lastPair(t.id),
      ...this.#filedAs(t.id),
    }
  }

  /**
   * Read metadata for a saved thread without loading it into the active
   * provider. This also supports servers that reject `thread/read` for an
   * unloaded thread. `thread/turns/list` can still read its persisted rollout.
   */
  async #sessionFromListing(threadId: string): Promise<SessionSummary | null> {
    if (threadId.startsWith('agy:') || threadId.startsWith('ses_')) return null
    for (const archived of [false, true]) {
      try {
        const res: any = await this.#client.request('thread/list', {
          limit: 200,
          modelProviders: [],
          sortKey: 'recency_at',
          sortDirection: 'desc',
          archived,
        })
        const t = (res?.data ?? []).find((item: any) => item?.id === threadId)
        if (!t) continue
        const status = this.#status.get(t.id) ?? mapThreadStatus(t.status)
        this.#status.set(t.id, status)
        return {
          id: t.id,
          provider: this.id,
          title: t.name ?? t.preview?.slice(0, 60) ?? 'Untitled',
          preview: t.preview ?? '',
          cwd: t.cwd ?? '',
          projectId: t.cwd ?? null,
          status,
          model: t.model ?? null,
          reasoningEffort: t.reasoningEffort ?? null,
          createdAt: toMillis(t.createdAt),
          updatedAt: toMillis(t.recencyAt ?? t.updatedAt),
          needsAttention: ATTENTION.includes(status),
          ...this.#lastPair(t.id),
          ...this.#filedAs(t.id),
          ...(archived ? { archived: true } : {}),
        }
      } catch {
        // The resume error is more useful to the caller if the app-server is
        // unavailable. A later retry can perform the same durable lookup.
      }
    }
    return null
  }

  async createSession(opts: CreateSessionOptions): Promise<SessionSummary> {
    const mcp = opts.mcpServer
    const sandbox = mcp ? 'read-only' : (opts.sandbox ?? 'workspace-write')
    // Narrowed, not merely defaulted: since the protocol's `ApprovalPolicy` also
    // carries Claude's `'auto'`, this is the point where a value the app-server
    // has no meaning for would otherwise be forwarded verbatim — and the
    // `permissionPairFrom` below would record nothing, leaving the payload and
    // the store disagreeing about what the thread is on.
    const approvalPolicy = isApprovalPolicy(opts.approvalPolicy) ? opts.approvalPolicy : 'on-request'
    const mcpConfig = mcp
      ? {
          mcp_servers: {
            [mcp.name]: {
              url: mcp.url,
              ...(mcp.headers ? { http_headers: mcp.headers } : {}),
            },
          },
        }
      : undefined
    const res = (await this.#client.request('thread/start', {
      cwd: opts.cwd,
      model: opts.model ?? undefined,
      // NOTE: thread/start takes `sandbox` (enum string), NOT `sandboxPolicy`
      // (object) — the object form is only valid on turn/start.
      sandbox,
      approvalPolicy,
      ...(mcpConfig ? { config: mcpConfig } : {}),
    })) as any

    const t = res.thread
    this.#status.set(t.id, 'idle')
    this.#attached.add(t.id)
    // Remember what `thread/start` was actually given — the defaults above are
    // ours, and after this call they are the thread's. Writing at creation
    // rather than at the first turn is the point: the phone may not send a
    // message for hours, and the composer seeds from this, so without it the
    // first message would go out as 按需确认 and downgrade the session the user
    // had just set up.
    const started = permissionPairFrom(sandbox, approvalPolicy)
    if (started) this.#prefs.set(t.id, started)
    return {
      id: t.id,
      provider: this.id,
      title: t.name ?? t.preview?.slice(0, 60) ?? 'New session',
      preview: t.preview ?? '',
      cwd: res.cwd ?? t.cwd ?? opts.cwd,
      projectId: res.cwd ?? opts.cwd,
      status: 'idle',
      model: res.model ?? null,
      reasoningEffort: t.reasoningEffort ?? null,
      createdAt: toMillis(t.createdAt ?? Date.now() / 1000),
      updatedAt: toMillis(t.updatedAt ?? Date.now() / 1000),
      needsAttention: false,
      ...this.#lastPair(t.id),
      ...this.#filedAs(t.id),
    }
  }

  /**
   * Load a session for interaction. `thread/resume` is what re-establishes the
   * subscription after an app-server restart, so this is called both when the
   * user opens a session and after every reconnect.
   */
  async resumeSession(
    threadId: string,
    opts: { model?: string; requireLoaded?: boolean } = {},
  ): Promise<SessionSummary | null> {
    let res: any
    try {
      const modelProvider = this.#currentModelProvider()
      const mcp = this.#resolveSessionMcp?.(threadId)
      const mcpConfig = mcp
        ? {
            mcp_servers: {
              [mcp.name]: {
                url: mcp.url,
                ...(mcp.headers ? { http_headers: mcp.headers } : {}),
              },
            },
          }
        : undefined
      res = await this.#client.request('thread/resume', {
        threadId,
        ...(modelProvider ? { modelProvider } : {}),
        ...(opts.model ? { model: opts.model } : {}),
        ...(mcpConfig ? { config: mcpConfig } : {}),
        excludeTurns: true,
      })
    } catch (err) {
      // A thread with no messages yet has no rollout to resume. It is still
      // live in the app-server (we just created it), so this is not a failure.
      // The read/list fallback below recovers both that metadata and saved
      // threads that could not be loaded with the selected provider. For an id
      // the app-server has never heard of, both lookups return null and the
      // route answers with a 404.
      if (isActiveWriterError(err)) throw new SessionInUseError(threadId)
      if (isProviderMismatchError(err)) {
        this.#attached.delete(threadId)
        throw new SessionProviderMismatchError(threadId)
      }
      // Other validation failures can be model-specific: let the user open
      // readable history and select a compatible model. Key mismatches above
      // require a copy and must not be mistaken for successful attachment.
      // This also recovers fresh threads with no rollout yet.
      let readable: SessionSummary | null = null
      try {
        readable = await this.getSession(threadId)
      } catch {
        // Preserve the original resume error below. A read failure can be a
        // transient app-server problem rather than evidence that the thread
        // is gone.
      }
      if (readable) {
        if (opts.requireLoaded && !this.#attached.has(threadId)) throw err
        return readable
      }
      if (isUnmaterializedThreadError(err)) return null
      // Anything else the app-server calls an unknown thread. Unreachable with
      // today's wording — `thread/resume` says `no rollout found`, which the
      // branch above takes — but this is the same class of answer as the RPCs
      // that go through `#threadRpc`, and a reworded message would otherwise
      // surface as a 500 on opening a session.
      if (isUnknownThreadError(err)) throw new SessionNotFoundError(threadId)
      throw err
    }
    const t = res?.thread
    const status = this.#status.get(threadId) ?? mapThreadStatus(t?.status)
    if (!t) return null
    this.#status.set(threadId, status)
    this.#attached.add(threadId)
    const retry = this.#retryNotices.get(threadId)
    if (retry) this.emit('event', retry)
    // One line per thread per process when the level we are about to put back on
    // screen is an unattended one. The screen says it too — the picker renders
    // 完全访问 in the warning colour for as long as the session is on it — this
    // is for whoever reads the service log. Gated because this method runs on
    // every open, every reconnect and once per extra subscriber; see `#noticed`.
    const remembered = this.#remembered(t.id)
    if (remembered && isUnattended(remembered) && !this.#noticed.has(t.id)) {
      this.#noticed.add(t.id)
      this.#onNotice(
        `session ${t.id} opens on ${remembered.sandbox}/${remembered.approvalPolicy}: unattended tool calls`,
      )
    }
    return {
      id: t.id,
      provider: this.id,
      title: t.name ?? t.preview?.slice(0, 60) ?? 'Untitled',
      preview: t.preview ?? '',
      cwd: res.cwd ?? t.cwd ?? '',
      projectId: res.cwd ?? t.cwd ?? null,
      status,
      model: res.model ?? t.model ?? null,
      reasoningEffort: t.reasoningEffort ?? null,
      createdAt: toMillis(t.createdAt),
      updatedAt: toMillis(t.recencyAt ?? t.updatedAt),
      needsAttention: ATTENTION.includes(status),
      ...this.#lastPair(t.id),
      ...this.#filedAs(t.id),
    }
  }

  forkSessionFromTurn(threadId: string, turnId: string, title: string): Promise<SessionSummary> {
    return this.forkSession(threadId, { turnId, title })
  }

  async forkSession(threadId: string, branch?: { turnId: string; title: string }): Promise<SessionSummary> {
    const modelProvider = this.#currentModelProvider()
    const model = this.#connection?.()?.model
    const res = await this.#threadRpc<any>(threadId, 'thread/fork', {
      ...(modelProvider ? { modelProvider } : {}),
      ...(model ? { model } : {}),
      ...(branch ? { lastTurnId: branch.turnId } : {}),
      excludeTurns: true,
      // A source thread may have an active goal. Copy it without immediately
      // starting work before the user sends the next message in the new thread.
      deferGoalContinuation: true,
    })

    const t = res.thread
    if (branch) {
      try {
        await this.renameSession(t.id, branch.title)
      } catch (err) {
        await this.deleteSession(t.id).catch(() => undefined)
        throw err
      }
    }
    const status = mapThreadStatus(t.status)
    this.#status.set(t.id, status)
    this.#attached.add(t.id)
    // Before the summary below, so the fork reports what it inherited instead of
    // nothing. The app-server copies the transcript; it copies no settings.
    this.#prefs.copy(threadId, t.id)
    return {
      id: t.id,
      provider: this.id,
      title: branch?.title ?? t.name ?? t.preview?.slice(0, 60) ?? 'Untitled',
      preview: t.preview ?? '',
      cwd: res.cwd ?? t.cwd ?? '',
      projectId: res.cwd ?? t.cwd ?? null,
      status,
      model: res.model ?? t.model ?? null,
      reasoningEffort: t.reasoningEffort ?? null,
      createdAt: toMillis(t.createdAt),
      updatedAt: toMillis(t.recencyAt ?? t.updatedAt),
      needsAttention: ATTENTION.includes(status),
      ...this.#lastPair(t.id),
      ...this.#filedAs(t.id),
    }
  }

  /** Re-subscribe every thread we know about. Called after a reconnect. */
  async resubscribeAll(): Promise<void> {
    const ids = [...this.#status.keys()]
    if (ids.length === 0) return
    const concurrency = Math.min(RESUBSCRIBE_CONCURRENCY, ids.length)
    let cursor = 0
    const worker = async () => {
      while (cursor < ids.length) {
        const threadId = ids[cursor++]
        if (!threadId) continue
        try {
          await this.resumeSession(threadId)
        } catch {
          // Thread may have been deleted while we were away; drop it.
          this.#status.delete(threadId)
          this.#attached.delete(threadId)
        }
      }
    }
    await Promise.all(Array.from({ length: concurrency }, worker))
  }

  async getTranscript(
    threadId: string,
    opts: { limit?: number; cursor?: string; targetItems?: number } = {},
  ): Promise<Transcript | null> {
    const session = await this.getSession(threadId)
    if (!session) return null

    if (opts.targetItems && opts.targetItems > 0) {
      return this.#transcriptByItems(session, threadId, Math.floor(opts.targetItems), opts.cursor)
    }

    let res: any
    let turns: TranscriptTurn[]
    try {
      // `nextCursor` from an earlier descending page continues after its
      // last turn, which is the older page the phone asked for. Without one
      // this is the newest page, exactly as before.
      ;({ res, turns } = await this.#listTurns(threadId, opts.limit ?? 30, opts.cursor))
    } catch (err) {
      // The server refuses to list turns on a thread that has none, rather
      // than returning an empty page. An empty transcript is the correct
      // answer for a session the user just created and has not messaged yet.
      if (isUnmaterializedThreadError(err)) return { session, turns: [], nextCursor: null }
      throw err
    }

    // The server returns newest-first; the UI renders oldest-first.
    turns.reverse()

    // `nextCursor` is the app-server's own cursor, handed to the client so it
    // can ask for the older page. `hasMore` is still separate and is still the
    // question the UI asks: a provider that has no cursor must be able to say
    // "older turns exist" without pretending they can be reached. Omitted when
    // false, as both providers do — see `Transcript.hasMore`.
    // A cursored page that came back empty must not hand the same cursor back:
    // repeating it would make the client ask forever. Only a fresh (cursorless)
    // page may legitimately be empty and still carry a cursor.
    const nextCursor = opts.cursor && turns.length === 0 ? null : (res?.nextCursor ?? null)
    return {
      session,
      turns,
      nextCursor,
      ...(nextCursor ? { hasMore: true } : {}),
    }
  }

  async #transcriptByItems(
    session: SessionSummary,
    threadId: string,
    limit: number,
    cursor?: string,
  ): Promise<Transcript> {
    try {
      const page = await codexItemPage(
        (method, params) => this.#client.request(method, params),
        threadId,
        limit,
        cursor,
        (item) => normalizeItem(item, this.#imageOptions()),
        (turn) => this.#diagnostics(threadId, turn),
      )
      return { session, ...page }
    } catch (err) {
      if (isUnmaterializedThreadError(err)) return { session, turns: [], nextCursor: null }
      throw err
    }
  }

  #diagnostics(threadId: string, turn: HistoryTurn): AgentItem[] {
    const retry = this.#retryHistory.get(threadId, turn.id)
    const items: AgentItem[] = retry ? [retry] : []
    if (turn.status === 'failed' || turn.error) {
      items.push({
        kind: 'error',
        id: `turn-error:${turn.id}`,
        message: turn.error?.message || '代理执行失败，未返回具体原因。',
      })
    }
    return items
  }

  /** One descending page of turns, mapped, still newest-first. */
  async #listTurns(
    threadId: string,
    limit: number,
    cursor: string | undefined,
  ): Promise<{ res: any; turns: TranscriptTurn[] }> {
    const res: any = await this.#client.request('thread/turns/list', {
      threadId,
      limit,
      sortDirection: 'desc',
      itemsView: 'full',
      ...(cursor ? { cursor } : {}),
    })
    const turns: TranscriptTurn[] = (res?.data ?? []).map((turn: any) => ({
      id: turn.id,
      status: turn.status,
      items: [
        ...(turn.items ?? []).map((item: unknown) => normalizeItem(item, this.#imageOptions())),
        ...this.#diagnostics(threadId, turn),
      ],
      startedAt: turnTime(turn.startedAt),
      completedAt: turnTime(turn.completedAt),
      durationMs: turn.durationMs ?? null,
    }))
    return { res, turns }
  }

  async renameSession(threadId: string, name: string): Promise<void> {
    await this.#threadRpc(threadId, 'thread/name/set', { name })
  }

  async deleteSession(threadId: string): Promise<void> {
    await this.#threadRpc(threadId, 'thread/delete')
    this.#status.delete(threadId)
    this.#attached.delete(threadId)
    this.#retryNotices.delete(threadId)
    // After the RPC, unlike Claude which forgets first: a delete that failed
    // leaves a live thread behind, and its remembered level should outlive the
    // attempt rather than be dropped by a call that never happened.
    this.#prefs.forget(threadId)
    this.#noticed.delete(threadId)
  }

  async archiveSession(threadId: string, archived = true): Promise<void> {
    await this.#threadRpc(threadId, archived ? 'thread/archive' : 'thread/unarchive')
    // Archiving hides a thread and keeps its record, so the memory stays too —
    // unarchiving puts the session back exactly as it was. (Spelled out because
    // `deleteSession` above forgets on purpose, and the asymmetry would
    // otherwise read as an oversight.)
  }

  /**
   * Purely ours — the app-server has no notion of a pinned thread — so this
   * writes to `sessionPrefs.ts` and touches nothing else. See `#filedAs` for how
   * it gets back onto a summary.
   *
   * Deliberately no existence check: the thread id may name a session this
   * backend has never opened, and the pin is still a valid thing to remember.
   * Unlike an archive there is nothing to write back to the backend, so there is
   * no "it refused" case to report — which is why this returns nothing and the
   * route does not have to invent an error for it.
   */
  async pinSession(threadId: string, pinned: boolean): Promise<void> {
    this.#prefs.set(threadId, { pinned })
  }

  // ----------------------------------------------------------------- turns

  async startTurn(
    threadId: string,
    rawInput: AgentInput[],
    opts?: TurnOptions,
  ): Promise<{ turnId: string; nativeAccepted?: boolean }> {
    // A profile/model switch can leave an old saved thread readable but not
    // loaded after its first resume was rejected. Re-resume only when the
    // caller selected a model (to apply that choice) or when this app-server
    // process has never attached the thread; ordinary turns keep the existing
    // attachment. `#status` is deliberately not used here: a durable
    // `thread/list` result tells us the status, but does not load the thread.
    // A durable summary is enough for viewing history, but sending requires
    // a loaded thread. Preserve a resume failure (e.g. provider mismatch)
    // rather than replacing it with turn/start's misleading not-found error.
    if (opts?.model || !this.#attached.has(threadId)) {
      try {
        const session = await this.resumeSession(threadId, { model: opts?.model, requireLoaded: true })
        if (!session) throw new SessionNotFoundError(threadId)
      } catch (err) {
        if (!opts?.dispatchId) throw err
        throw new ProviderDispatchRejectedError(err instanceof Error ? err.message : String(err), { cause: err })
      }
    }
    // The app-server will accept any number of images; the cap is ours, and it
    // has to be applied here rather than only when the transcript is read back,
    // or the phone shows a picture the agent never got.
    const input = capImages(rawInput)
    const supportsContext = this.supportsLessonContext
    const handoff = opts?.handoffContext
    if (handoff && !supportsContext) input.unshift({ type: 'text', text: codexHandoffText(handoff) })
    // `threadId` is added by `#threadRpc` below, which needs it out of the
    // payload to name the thread in a not-found error.
    const payload: Record<string, any> = {
      input: input.map(toCodexInput),
      // Request a displayable reasoning summary. Without this override Codex
      // may emit an empty reasoning item, leaving the UI with a blank card.
      summary: 'detailed',
    }
    if (supportsContext && (opts?.lessonContext || handoff)) {
      const additionalContext: Record<string, { kind: 'untrusted'; name: string; value: string }> = {}
      if (opts?.lessonContext) {
        additionalContext['aiveos.lessons'] = { kind: 'untrusted', name: 'aiveos_lessons', value: opts.lessonContext }
      }
      if (handoff) additionalContext['aiveos.handoff'] = { kind: 'untrusted', name: 'aiveos_handoff', value: handoff }
      payload.additionalContext = additionalContext
    }
    if (opts?.dispatchId) payload.clientUserMessageId = opts.dispatchId
    if (opts?.model) payload.model = opts.model
    if (opts?.effort) payload.effort = opts.effort
    // Same gate as `createSession`, and for the same reason: an unrecognized
    // value must not reach the app-server, because the pairing side of this turn
    // (below) would refuse to record it and the two would drift apart. `'auto'`
    // is the value that makes this reachable — it is Claude's, and the composer
    // only offers it there — so for Codex it is a silent no-op rather than an
    // undefined behaviour on the thread.
    const isBotSession = Boolean(this.#resolveSessionMcp?.(threadId))
    const effectiveSandbox = isBotSession ? 'read-only' : opts?.sandbox
    if (isApprovalPolicy(opts?.approvalPolicy)) payload.approvalPolicy = opts.approvalPolicy
    if (effectiveSandbox) payload.sandboxPolicy = sandboxPolicyFor(effectiveSandbox)
    // Record what this turn hands the app-server — the MERGED pair, not `opts`.
    // Only the fields actually sent are applied by the server, so a sandbox-only
    // turn leaves the thread's approval policy as it was; storing `opts` would
    // remember a combination the machine never received. Written before the
    // await, which keeps the recorded order equal to the call order — after it,
    // two overlapping turns could both read the old value and the later write
    // would discard the earlier turn's half. A turn that then fails records what
    // we tried to send, which is the card already on screen and what the next
    // message re-asserts anyway.
    const pair = mergePermission(this.#remembered(threadId), {
      sandbox: effectiveSandbox,
      approvalPolicy: opts?.approvalPolicy,
    })
    if (pair) this.#prefs.set(threadId, { sandbox: pair.sandbox, approvalPolicy: pair.approvalPolicy })
    let turnId: string
    try {
      const response = await this.#startNativeTurn(threadId, payload)
      if (typeof response?.turn?.id !== 'string' || !response.turn.id) {
        throw new Error('Codex did not return a native turn ID')
      }
      turnId = response.turn.id
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code
      if (
        opts?.dispatchId &&
        (err instanceof SessionNotFoundError || code === -32600 || code === -32601 || code === -32602)
      ) {
        throw new ProviderDispatchRejectedError(err instanceof Error ? err.message : String(err), { cause: err })
      }
      throw err
    }
    if (!opts?.dispatchId) return { turnId }
    this.#rememberDispatch(threadId, opts.dispatchId, turnId)
    return { turnId, nativeAccepted: true }
  }

  async #startNativeTurn(threadId: string, payload: Record<string, unknown>): Promise<{ turn?: { id?: string } }> {
    try {
      return await this.#threadRpc(threadId, 'turn/start', payload)
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code
      if (
        !payload.clientUserMessageId ||
        (code !== -32600 && code !== -32602) ||
        !(err instanceof Error) ||
        !/(?:unknown|unrecognized|unexpected) (?:field|parameter).*\bclientUserMessageId\b/i.test(err.message)
      )
        throw err
      // This old app-server rejected the parameter before accepting any turn.
      const { clientUserMessageId: _receipt, ...compatiblePayload } = payload
      return this.#threadRpc(threadId, 'turn/start', compatiblePayload)
    }
  }

  async steer(threadId: string, turnId: string, rawInput: AgentInput[]): Promise<void> {
    await this.#threadRpc(threadId, 'turn/steer', {
      expectedTurnId: turnId,
      input: capImages(rawInput).map(toCodexInput),
    })
  }

  async interrupt(threadId: string, turnId: string): Promise<void> {
    await this.#threadRpc(threadId, 'turn/interrupt', { turnId })
  }

  // ------------------------------------------------------------- approvals

  #onServerRequest(ctx: ServerRequestContext) {
    if (ctx.method === 'mcpServer/elicitation/request') {
      const params = ctx.params as { threadId?: string; serverName?: string } | undefined
      const sessionMcp = params?.threadId ? this.#resolveSessionMcp?.(params.threadId) : undefined
      if (sessionMcp && params?.serverName === sessionMcp.name) {
        // Isolated Bot sessions already enforce strict Runner-side Grant Token,
        // scope, and human-activity guards inside the scoped AiveOS Bot MCP server.
        ctx.respond({ action: 'accept' })
        return
      }
    }

    const known = [
      'item/commandExecution/requestApproval',
      'item/fileChange/requestApproval',
      'item/permissions/requestApproval',
      'item/tool/requestUserInput',
    ]

    if (!known.includes(ctx.method)) {
      // Unhandled requests must be refused explicitly — dropping them would
      // hang the turn until the server-side timeout.
      ctx.fail(-32601, `aiveos does not implement ${ctx.method}`)
      return
    }

    const requestId = String(ctx.id)
    const params = ctx.params as any
    const approval = normalizeApproval(ctx.method, params)
    approval.requestId = requestId

    // Only captured when the payload actually produced a form, so the two
    // stay in lockstep: an answer keyed against questions the phone never
    // rendered would be silently mis-filed.
    const questionIds =
      approval.questions && Array.isArray(params?.questions)
        ? params.questions.map((q: any) => String(q?.id ?? ''))
        : undefined

    this.#pendingApprovals.set(requestId, { threadId: String(params?.threadId ?? ''), ctx, questionIds })
    if (params.threadId) this.#status.set(params.threadId, 'waitingApproval')

    this.emit('event', { kind: 'approval.requested', approval } satisfies AgentEvent)
  }

  async answerApproval(requestId: string, decision: ApprovalDecision, answers?: string[][]): Promise<void> {
    const pending = this.#pendingApprovals.get(requestId)
    // Typed, not plain: the hub has to tell "this request is gone" (drop the
    // sheet everywhere) from "the answer failed to land" (keep it — the turn is
    // still blocked on it). See `UnknownApprovalError`.
    if (!pending) throw new UnknownApprovalError(requestId)

    if (pending.questionIds) {
      // A question is not a decision: there is no `decision` field in this
      // response at all, and replying `{decision:'accept'}` to it is what made
      // the agent report that the user had not answered. Same gap Claude's
      // `askUser.ts` closes; this is the Codex half of it.
      //
      // An answer that does not line up is sent as `{answers:{}}` — empty
      // rather than fabricated. The request must still be answered or the turn
      // hangs, and the empty map is the honest encoding of "nothing was
      // chosen"; the model is then free to decide for itself.
      pending.ctx.respond({ answers: answersForQuestions(pending.questionIds, answers) ?? {} })
    } else {
      pending.ctx.respond({ decision })
    }
    this.#pendingApprovals.delete(requestId)
  }

  /**
   * Called when the server tells us an approval became moot.
   *
   * Without this the entry lives until the process exits: `answerApproval`
   * would still find it, answer a request the app-server has already discarded,
   * and report success — while `pendingApprovalCount` (which the tests and the
   * health surface read) kept counting requests that no longer exist.
   */
  clearApproval(requestId: string): void {
    this.#pendingApprovals.delete(requestId)
  }

  get pendingApprovalCount(): number {
    return this.#pendingApprovals.size
  }
}

// ------------------------------------------------------------------ helpers

/** Codex reports timestamps in seconds; the UI works in ms. */
function toMillis(seconds: number | undefined | null): number {
  if (!seconds) return Date.now()
  // Heuristic: anything below this threshold is seconds, not ms.
  return seconds < 1e12 ? Math.round(seconds * 1000) : Math.round(seconds)
}

function toCodexInput(input: AgentInput): unknown {
  if (input.type === 'text') return { type: 'text', text: input.text, text_elements: [] }
  // The server rejects remote image URLs; only data: URLs are accepted.
  return { type: 'image', url: input.url }
}
