import type {
  AgentEvent,
  BotAttentionItem,
  BotPeerApprovalItem,
  BotPeerSessionItem,
  BotSummary,
} from '@aiveos/protocol'
import type { BotStore, StoredBotTarget } from './botStore.js'
import type { BotPeerTransport } from './transport.js'

interface TargetMirrorState {
  target: StoredBotTarget
  online: boolean
  lastSyncedAt?: number
  sessions: Map<string, BotPeerSessionItem>
  approvals: Map<string, BotPeerApprovalItem>
  recentCompleted: Map<string, { at: number; error?: string }>
  unsubscribe: () => void
}

const COMPLETED_ATTENTION_TTL_MS = 15 * 60_000
const MAX_RECENT_COMPLETED = 200
export const DEFAULT_BOT_SESSIONS_LIMIT = 50
export const MAX_BOT_SESSIONS_LIMIT = 200

export interface BotSessionPageResult<T extends BotPeerSessionItem> {
  items: T[]
  total: number
  hasMore: boolean
  nextCursor?: string
}

interface SessionCursorAnchor {
  u: number
  r: string
  s: string
}

function encodeSessionCursor(item: BotPeerSessionItem): string {
  const payload: SessionCursorAnchor = { u: item.updatedAt, r: item.runnerId, s: item.sessionId }
  return `s:${Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')}`
}

function decodeSessionCursor(cursor: string): SessionCursorAnchor | null {
  if (!cursor.startsWith('s:') || cursor.length > 512) return null
  try {
    const parsed = JSON.parse(
      Buffer.from(cursor.slice(2), 'base64url').toString('utf8'),
    ) as Partial<SessionCursorAnchor>
    if (typeof parsed.u !== 'number' || !Number.isFinite(parsed.u)) return null
    if (typeof parsed.r !== 'string' || typeof parsed.s !== 'string' || !parsed.r || !parsed.s) return null
    return { u: parsed.u, r: parsed.r, s: parsed.s }
  } catch {
    return null
  }
}

function compareBotSessions(
  a: Pick<BotPeerSessionItem, 'updatedAt' | 'runnerId' | 'sessionId'>,
  b: Pick<BotPeerSessionItem, 'updatedAt' | 'runnerId' | 'sessionId'>,
): number {
  if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
  const byRunner = a.runnerId.localeCompare(b.runnerId)
  if (byRunner !== 0) return byRunner
  return a.sessionId.localeCompare(b.sessionId)
}

/**
 * Deterministic keyset pagination over sorted Bot sessions (`updatedAt DESC, runnerId ASC, sessionId ASC`).
 * Returns `null` when `cursor` is malformed so callers can reject invalid cursors explicitly.
 */
export function paginateBotSessions<T extends BotPeerSessionItem>(
  sessions: readonly T[],
  options?: { limit?: number; cursor?: string },
): BotSessionPageResult<T> | null {
  const rawLimit = options?.limit
  const limit =
    typeof rawLimit === 'number' && Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(Math.floor(rawLimit), MAX_BOT_SESSIONS_LIMIT))
      : DEFAULT_BOT_SESSIONS_LIMIT
  const total = sessions.length
  let filtered: readonly T[] = sessions
  if (options?.cursor) {
    const anchor = decodeSessionCursor(options.cursor)
    if (!anchor) return null
    const anchorRef = { updatedAt: anchor.u, runnerId: anchor.r, sessionId: anchor.s }
    filtered = sessions.filter((item) => compareBotSessions(item, anchorRef) > 0)
  }
  const hasMore = filtered.length > limit
  const items = filtered.slice(0, limit)
  const last = items.at(-1)
  return {
    items,
    total,
    hasMore,
    ...(hasMore && last ? { nextCursor: encodeSessionCursor(last) } : {}),
  }
}

/**
 * Maintains a 0-Token in-memory mirror of authorized sessions & approvals across
 * target Runners using lightweight `/ws/bot-peer` event streams.
 */
export class BotLiveMirror {
  #targets = new Map<string, TargetMirrorState>()
  #refreshInFlight = new Map<string, Promise<void>>()
  #closed = false

  constructor(
    private readonly botStore: BotStore,
    private readonly transport: BotPeerTransport,
  ) {}

  start(): void {
    this.syncSubscriptions()
  }

  close(): void {
    this.#closed = true
    for (const entry of this.#targets.values()) entry.unsubscribe()
    this.#targets.clear()
    this.#refreshInFlight.clear()
  }

  syncSubscriptions(): void {
    if (this.#closed) return
    this.#syncWithBots(this.botStore.listBots())
  }

  #syncWithBots(bots: BotSummary[]): void {
    if (this.#closed) return
    const enabledBotIds = new Set(bots.filter((bot) => bot.enabled).map((bot) => bot.id))
    const desired = new Map<string, StoredBotTarget>()
    for (const target of this.botStore.listStoredTargets()) {
      if (!enabledBotIds.has(target.botId)) continue
      if (!target.actions.includes('observe')) continue
      if (target.expiresAt && target.expiresAt <= Date.now()) continue
      desired.set(target.grantId, target)
    }

    for (const [grantId, entry] of this.#targets) {
      const next = desired.get(grantId)
      if (!next || next.grantToken !== entry.target.grantToken || next.targetRunnerId !== entry.target.targetRunnerId) {
        entry.unsubscribe()
        this.#targets.delete(grantId)
      } else {
        entry.target = next
      }
    }

    for (const [grantId, target] of desired) {
      if (this.#targets.has(grantId)) continue
      this.#attachTarget(target)
    }
  }

  #attachTarget(target: StoredBotTarget): void {
    const entry: TargetMirrorState = {
      target,
      online: this.transport.isOnline?.(target.targetRunnerId) ?? false,
      sessions: new Map(),
      approvals: new Map(),
      recentCompleted: new Map(),
      unsubscribe: () => {},
    }
    this.#targets.set(target.grantId, entry)

    entry.unsubscribe = this.transport.subscribe(target.targetRunnerId, target.grantToken, {
      onReady: () => {
        entry.online = true
        void this.refreshTarget(target.grantId)
      },
      onState: (online) => {
        entry.online = online
        if (!online) {
          for (const [id, session] of entry.sessions) {
            entry.sessions.set(id, { ...session, status: 'unconfirmed' })
          }
        }
      },
      onEvent: (event) => {
        this.#applyEvent(entry, event)
      },
    })
  }

  #applyEvent(entry: TargetMirrorState, event: AgentEvent): void {
    const runnerName = this.transport.runnerName?.(entry.target.targetRunnerId) ?? entry.target.targetRunnerName
    if (event.kind === 'session.status') {
      const existing = entry.sessions.get(event.threadId)
      if (existing) {
        entry.sessions.set(event.threadId, {
          ...existing,
          status: event.status,
          updatedAt: Date.now(),
        })
      } else {
        void this.refreshTarget(entry.target.grantId)
      }
    } else if (event.kind === 'thread.title' && event.title) {
      const existing = entry.sessions.get(event.threadId)
      if (existing) {
        entry.sessions.set(event.threadId, { ...existing, title: event.title, updatedAt: Date.now() })
      }
    } else if (event.kind === 'approval.requested') {
      const a = event.approval
      entry.approvals.set(a.requestId, {
        runnerId: entry.target.targetRunnerId,
        ...(runnerName ? { runnerName } : {}),
        requestId: a.requestId,
        threadId: a.threadId,
        title: a.title,
        type: a.type,
        ...(a.detail ? { detail: a.detail } : {}),
        ...(a.reason !== undefined ? { reason: a.reason } : {}),
        ...(a.questions ? { questions: a.questions } : {}),
      })
      const existing = entry.sessions.get(a.threadId)
      if (existing) {
        const count = [...entry.approvals.values()].filter((item) => item.threadId === a.threadId).length
        entry.sessions.set(a.threadId, {
          ...existing,
          status: a.type === 'userInput' ? 'waitingInput' : 'waitingApproval',
          pendingApprovals: count,
          updatedAt: Date.now(),
        })
      }
    } else if (event.kind === 'approval.resolved') {
      const removed = entry.approvals.get(event.requestId)
      entry.approvals.delete(event.requestId)
      const threadId = removed?.threadId ?? event.threadId
      const existing = entry.sessions.get(threadId)
      if (existing) {
        const count = [...entry.approvals.values()].filter((item) => item.threadId === threadId).length
        entry.sessions.set(threadId, {
          ...existing,
          pendingApprovals: count,
          updatedAt: Date.now(),
        })
      }
    } else if (event.kind === 'turn.completed' && event.status !== 'inProgress') {
      entry.recentCompleted.delete(event.threadId)
      if (entry.recentCompleted.size >= MAX_RECENT_COMPLETED) {
        const oldest = entry.recentCompleted.keys().next().value
        if (oldest !== undefined) entry.recentCompleted.delete(oldest)
      }
      entry.recentCompleted.set(event.threadId, {
        at: event.at ?? Date.now(),
        ...(event.status === 'failed' ? { error: event.error?.message || '回合执行失败' } : {}),
      })
      const existing = entry.sessions.get(event.threadId)
      if (existing) {
        entry.sessions.set(event.threadId, {
          ...existing,
          status: event.status === 'failed' ? 'error' : 'idle',
          updatedAt: event.at ?? Date.now(),
        })
      }
    }
  }

  refreshTarget(grantId: string): Promise<void> {
    const existing = this.#refreshInFlight.get(grantId)
    if (existing) return existing
    const task = this.#doRefreshTarget(grantId).finally(() => {
      if (this.#refreshInFlight.get(grantId) === task) {
        this.#refreshInFlight.delete(grantId)
      }
    })
    this.#refreshInFlight.set(grantId, task)
    return task
  }

  async #doRefreshTarget(grantId: string): Promise<void> {
    const entry = this.#targets.get(grantId)
    if (!entry || this.#closed) return
    const { target } = entry
    const runnerName = this.transport.runnerName?.(target.targetRunnerId) ?? target.targetRunnerName
    try {
      const [sessionsRes, approvalsRes] = await Promise.all([
        this.transport.request<{ data?: BotPeerSessionItem[] }>(target.targetRunnerId, '/api/bot-peer/sessions', {
          grantToken: target.grantToken,
        }),
        this.transport.request<{ data?: BotPeerApprovalItem[] }>(target.targetRunnerId, '/api/bot-peer/approvals', {
          grantToken: target.grantToken,
        }),
      ])
      if (sessionsRes.status === 200 && Array.isArray(sessionsRes.body?.data)) {
        entry.online = true
        entry.lastSyncedAt = Date.now()
        entry.sessions.clear()
        for (const item of sessionsRes.body.data) {
          entry.sessions.set(item.sessionId, {
            ...item,
            ...(runnerName ? { runnerName } : {}),
          })
        }
      } else if (sessionsRes.status === 503) {
        entry.online = false
      }
      if (approvalsRes.status === 200 && Array.isArray(approvalsRes.body?.data)) {
        entry.approvals.clear()
        for (const item of approvalsRes.body.data) {
          entry.approvals.set(item.requestId, {
            ...item,
            ...(runnerName ? { runnerName } : {}),
          })
        }
      }
    } catch {
      entry.online = false
      for (const [id, session] of entry.sessions) {
        entry.sessions.set(id, { ...session, status: 'unconfirmed' })
      }
    }
  }

  async listSessionsForBot(
    botId: string,
    options?: { runnerId?: string; status?: string; search?: string; refresh?: boolean },
  ): Promise<BotPeerSessionItem[]> {
    this.syncSubscriptions()
    const entries = [...this.#targets.values()].filter(
      (entry) =>
        entry.target.botId === botId && (!options?.runnerId || entry.target.targetRunnerId === options.runnerId),
    )
    if (options?.refresh || entries.some((entry) => !entry.lastSyncedAt)) {
      await Promise.allSettled(entries.map((entry) => this.refreshTarget(entry.target.grantId)))
    }
    const q = options?.search?.trim().toLowerCase()
    const deduped = new Map<string, BotPeerSessionItem>()
    for (const entry of entries) {
      for (const session of entry.sessions.values()) {
        if (options?.status && session.status !== options.status) continue
        if (q) {
          const hay =
            `${session.title} ${session.cwd} ${session.runnerName ?? ''} ${session.runnerId} ${session.sessionId}`.toLowerCase()
          if (!hay.includes(q)) continue
        }
        deduped.set(`${session.runnerId}:${session.sessionId}`, session)
      }
    }
    return [...deduped.values()].sort(compareBotSessions)
  }

  async listApprovalsForBot(
    botId: string,
    options?: { runnerId?: string; sessionId?: string; refresh?: boolean },
  ): Promise<BotPeerApprovalItem[]> {
    this.syncSubscriptions()
    const entries = [...this.#targets.values()].filter(
      (entry) =>
        entry.target.botId === botId && (!options?.runnerId || entry.target.targetRunnerId === options.runnerId),
    )
    if (options?.refresh || entries.some((entry) => !entry.lastSyncedAt)) {
      await Promise.allSettled(entries.map((entry) => this.refreshTarget(entry.target.grantId)))
    }
    const deduped = new Map<string, BotPeerApprovalItem>()
    for (const entry of entries) {
      for (const approval of entry.approvals.values()) {
        if (options?.sessionId && approval.threadId !== options.sessionId) continue
        deduped.set(`${approval.runnerId}:${approval.requestId}`, approval)
      }
    }
    return [...deduped.values()]
  }

  getAttentionItems(botId?: string): BotAttentionItem[] {
    const bots = this.botStore.listBots()
    this.#syncWithBots(bots)
    const now = Date.now()
    const botsById = new Map(bots.map((b) => [b.id, b]))
    const out = new Map<string, BotAttentionItem>()

    for (const entry of this.#targets.values()) {
      if (botId && entry.target.botId !== botId) continue
      const bot = botsById.get(entry.target.botId)
      const runnerId = entry.target.targetRunnerId
      const runnerName = this.transport.runnerName?.(runnerId) ?? entry.target.targetRunnerName ?? runnerId

      if (!entry.online && entry.target.scope.sessions.length > 0) {
        const key = `offline:${entry.target.botId}:${runnerId}`
        out.set(key, {
          id: key,
          botId: entry.target.botId,
          botName: bot?.name,
          runnerId,
          runnerName,
          title: `${runnerName} 当前离线`,
          kind: 'offline',
          reason: `${entry.target.scope.sessions.length} 个已授权会话状态未确认`,
          updatedAt: entry.lastSyncedAt ?? entry.target.updatedAt,
        })
      }

      for (const approval of entry.approvals.values()) {
        const session = entry.sessions.get(approval.threadId)
        const key = `approval:${runnerId}:${approval.requestId}`
        out.set(key, {
          id: key,
          botId: entry.target.botId,
          botName: bot?.name,
          runnerId,
          runnerName,
          sessionId: approval.threadId,
          title: session?.title || approval.title || '待审批会话',
          provider: session?.provider,
          kind: approval.type === 'userInput' ? 'waiting_input' : 'approval',
          reason:
            approval.reason || approval.detail || (approval.type === 'userInput' ? '等待回答问题' : '等待操作审批'),
          updatedAt: session?.updatedAt ?? now,
          approvalRequestId: approval.requestId,
        })
      }

      for (const session of entry.sessions.values()) {
        if (session.status === 'error') {
          const key = `error:${runnerId}:${session.sessionId}`
          const errDetail = entry.recentCompleted.get(session.sessionId)?.error
          out.set(key, {
            id: key,
            botId: entry.target.botId,
            botName: bot?.name,
            runnerId,
            runnerName,
            sessionId: session.sessionId,
            title: session.title || '异常会话',
            provider: session.provider,
            kind: 'error',
            reason: errDetail || '最近回合执行异常',
            updatedAt: session.updatedAt,
          })
        } else if (session.status === 'idle') {
          const completed = entry.recentCompleted.get(session.sessionId)
          if (completed && now - completed.at <= COMPLETED_ATTENTION_TTL_MS) {
            const key = `completed:${runnerId}:${session.sessionId}`
            out.set(key, {
              id: key,
              botId: entry.target.botId,
              botName: bot?.name,
              runnerId,
              runnerName,
              sessionId: session.sessionId,
              title: session.title || '已完成会话',
              provider: session.provider,
              kind: 'completed',
              reason: '最近一轮已完成，待验收',
              updatedAt: completed.at,
            })
          }
        }
      }
    }

    const priority: Record<BotAttentionItem['kind'], number> = {
      approval: 0,
      waiting_input: 1,
      error: 2,
      offline: 3,
      completed: 4,
    }
    return [...out.values()].sort((a, b) => priority[a.kind] - priority[b.kind] || b.updatedAt - a.updatedAt)
  }
}
