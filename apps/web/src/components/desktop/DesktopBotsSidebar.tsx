import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ContextMenu, Dialog as DialogPrimitive, DropdownMenu } from 'radix-ui'
import {
  AlertTriangle,
  BrainCircuit,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  Copy,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings2,
  Trash2,
  X,
} from 'lucide-react'
import type {
  BotAction,
  BotAttentionItem,
  BotSessionRecord,
  BotSummary,
  ProviderStatus,
  RunnerInfo,
  SessionStatus,
} from '@aiveos/protocol'
import { getRunnerApi } from '../../lib/api'
import { readProviderSnapshot } from '../../lib/providerSnapshot'
import { workbenchRuntime } from '../../lib/runtime'
import {
  currentSessionStatusSeq,
  hydrateSessionStatuses,
  sessionStatusKey,
  setLiveSessionStatus,
  useLiveSessionStatuses,
} from '../../lib/sessionStatus'
import { useAllUnreadMap } from '../../lib/sessionUnread'
import { getRunnerSocket } from '../../lib/ws'
import {
  useWorkbenchRunnerConnections,
  type WorkbenchApproval,
  type WorkbenchSession,
} from '../../lib/workbenchRunners'
import { BotIcon, BotIconPicker, botBadgeClass, DEFAULT_BOT_ICON, randomBotIcon } from '../BotIcon'
import { SessionListSkeleton } from '../LoadingStates'
import ProviderIcon from '../ProviderIcon'

type PermissionTier = 'observe' | 'read' | 'send'

const PERMISSION_TIERS: { id: PermissionTier; label: string; desc: string; actions: BotAction[] }[] = [
  {
    id: 'observe',
    label: '仅看状态',
    desc: '只盯运行中、待审批和异常，不读聊天内容',
    actions: ['observe'],
  },
  {
    id: 'read',
    label: '只读总结',
    desc: '读状态和对话记录用于总结排障，绝不改会话',
    actions: ['observe', 'read'],
  },
  {
    id: 'send',
    label: '可代发消息',
    desc: '在只读基础上，可向授权会话发送续接指令',
    actions: ['observe', 'read', 'send'],
  },
]

const KIND_BADGE: Record<BotAttentionItem['kind'], { label: string; cls: string }> = {
  approval: { label: '待审批', cls: 'bg-warning/15 text-warning border-warning/35' },
  waiting_input: { label: '待回答', cls: 'bg-warning/15 text-warning border-warning/35' },
  error: { label: '异常', cls: 'bg-destructive/15 text-destructive border-destructive/35' },
  offline: { label: '离线', cls: 'bg-muted text-muted-foreground border-border' },
  completed: { label: '待验收', cls: 'bg-success/15 text-success border-success/35' },
}

const SESSION_DOT: Record<string, string> = {
  working: 'bg-success',
  waitingApproval: 'bg-warning',
  waitingInput: 'bg-warning',
  error: 'bg-destructive',
  idle: 'bg-muted-foreground/45',
}

type BotRowStatus = SessionStatus | 'disabled' | 'offline'

const BOT_STATUS_META: Record<
  BotRowStatus,
  { label: string; dotClass?: string; badgeClass?: string; pulse?: boolean }
> = {
  working: {
    label: '运行中',
    dotClass: 'bg-success motion-safe:animate-pulse',
    badgeClass: 'text-success',
    pulse: true,
  },
  waitingApproval: {
    label: '待审批',
    dotClass: 'bg-warning',
    badgeClass: 'text-warning',
  },
  waitingInput: {
    label: '待输入',
    dotClass: 'bg-warning',
    badgeClass: 'text-warning',
  },
  error: {
    label: '出错',
    dotClass: 'bg-destructive',
    badgeClass: 'text-destructive',
  },
  offline: {
    label: '离线',
    dotClass: 'bg-muted-foreground/50',
    badgeClass: 'text-muted-foreground',
  },
  disabled: {
    label: '已停用',
    dotClass: 'bg-muted-foreground/45',
  },
  idle: {
    label: '空闲',
  },
}

const QUICK_RECENT_DAYS = [1, 3, 7] as const
const EXTRA_RECENT_DAYS = [15, 30] as const
const DAY_MS = 86_400_000
const ALL_RUNNERS_FILTER = '__all__'
const CONTEXT_MENU_ITEM_CLASS =
  'flex min-h-7 cursor-default items-center gap-2 rounded-md px-2.5 py-1 text-xs outline-none data-[highlighted]:bg-secondary data-[disabled]:pointer-events-none data-[disabled]:opacity-40'

function tierFromActions(actions: BotAction[] | undefined): PermissionTier {
  if (!actions?.length) return 'read'
  if (actions.includes('send')) return 'send'
  if (actions.includes('read')) return 'read'
  return 'observe'
}

function tierLabel(actions: BotAction[]): string {
  if (actions.includes('send')) return '可代发'
  if (actions.includes('read')) return '只读总结'
  return '仅看状态'
}

function folderTail(cwd: string): string {
  return cwd.split(/[\\/]/).filter(Boolean).at(-1) || cwd
}

function summarizeBot(bot: BotSummary, runnerName: (id?: string) => string | undefined): string {
  if (!bot.enabled) return '已停用'
  if (!bot.targets.length) return '未授权会话 · 点右侧配置'
  const totalSessions = bot.targets.reduce((sum, t) => sum + t.scope.sessions.length, 0)
  const runnerPart =
    bot.targets.length === 1
      ? bot.targets[0].targetRunnerName || runnerName(bot.targets[0].targetRunnerId) || bot.targets[0].targetRunnerId
      : `${bot.targets.length} 台机器`
  const mergedActions = [...new Set(bot.targets.flatMap((t) => t.actions))]
  return `${runnerPart} · ${totalSessions} 会话 · ${tierLabel(mergedActions)}`
}

export default function DesktopBotsSidebar({
  mobile = false,
  visible = true,
  runners,
  defaultRunnerId,
  activeThreadId,
  revealTarget,
  sessions,
  approvals,
  runnerName,
  onSelectSessionId,
  onOpenBotChat,
  onSyncBotTab,
  onCloseBotTab,
}: {
  mobile?: boolean
  visible?: boolean
  runners: RunnerInfo[]
  defaultRunnerId: string
  activeThreadId?: string | null
  revealTarget?: { threadId: string; seq: number }
  sessions: WorkbenchSession[]
  approvals: WorkbenchApproval[]
  runnerName: (id?: string) => string | undefined
  onSelectSessionId: (id: string, runnerId?: string) => void
  onOpenBotChat: (chat: {
    sessionId: string
    title: string
    provider: string
    cwd: string
    status?: SessionStatus
    icon?: string
    runnerId?: string
  }) => void
  onSyncBotTab?: (chat: { sessionId: string; title: string; icon?: string; runnerId?: string }) => void
  onCloseBotTab?: (chat: { sessionId: string; runnerId?: string }) => void
}) {
  const isHosted = workbenchRuntime().transport?.handlesAllRequests === true
  const hasHubRunners = runners.length > 0 && !isHosted
  const onlineRunners = useMemo(() => runners.filter((r) => r.online), [runners])

  const [hostRunnerId, setHostRunnerId] = useState<string>(defaultRunnerId)
  const [bots, setBots] = useState<BotSummary[]>([])
  const [botChats, setBotChats] = useState<Record<string, BotSessionRecord[]>>({})
  const [botAttention, setBotAttention] = useState<BotAttentionItem[]>([])
  const [providers, setProviders] = useState<ProviderStatus[]>([])
  const [attentionOpen, setAttentionOpen] = useState(false)
  const [openingBotId, setOpeningBotId] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const listRef = useRef<HTMLDivElement>(null)
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map())
  const revealAnimation = useRef<Animation | null>(null)
  const lastRevealedSeq = useRef<number>(0)
  const onSyncBotTabRef = useRef(onSyncBotTab)
  onSyncBotTabRef.current = onSyncBotTab

  // Unified Create / Edit dialog state
  const [dialogMode, setDialogMode] = useState<'closed' | 'create' | 'edit'>('closed')
  const [editingBotId, setEditingBotId] = useState<string | null>(null)
  const [formName, setFormName] = useState('')
  const [formDesc, setFormDesc] = useState('')
  const [formIcon, setFormIcon] = useState(DEFAULT_BOT_ICON)
  const [formProvider, setFormProvider] = useState('')
  const [formRunnerFilter, setFormRunnerFilter] = useState<string>(defaultRunnerId)
  const [formTier, setFormTier] = useState<PermissionTier>('read')
  const [formAllowCreate, setFormAllowCreate] = useState(false)
  const [formSessionsByRunner, setFormSessionsByRunner] = useState<Record<string, Set<string>>>({})
  const [activeRecentDays, setActiveRecentDays] = useState<number | null>(null)
  const [sessionFilter, setSessionFilter] = useState('')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [revealedToken, setRevealedToken] = useState<{ token: string; url: string } | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  const useHub = hasHubRunners
  const botApiScope = isHosted ? hostRunnerId || defaultRunnerId : defaultRunnerId
  const chatHostRunnerId = useHub
    ? onlineRunners.find((r) => r.id === defaultRunnerId)?.id || onlineRunners[0]?.id || defaultRunnerId
    : botApiScope

  useEffect(() => {
    if (!hostRunnerId && defaultRunnerId) setHostRunnerId(defaultRunnerId)
  }, [defaultRunnerId, hostRunnerId])

  const hasRunners = runners.length > 0
  const liveStatuses = useLiveSessionStatuses()
  const unreadMap = useAllUnreadMap()
  const chatScope = useCallback(
    (chat: Pick<BotSessionRecord, 'runnerId'>) => (hasRunners ? chat.runnerId || defaultRunnerId : defaultRunnerId),
    [defaultRunnerId, hasRunners],
  )

  const unreadBotChatIdsByScope = useMemo(() => {
    const grouped = new Map<string, string[]>()
    for (const bot of bots) {
      for (const chat of botChats[bot.id] ?? []) {
        const scope = chatScope(chat)
        if (!unreadMap.get(scope)?.has(chat.sessionId)) continue
        const list = grouped.get(scope)
        if (list) list.push(chat.sessionId)
        else grouped.set(scope, [chat.sessionId])
      }
    }
    return grouped
  }, [botChats, bots, chatScope, unreadMap])
  const hasUnreadBotChats = unreadBotChatIdsByScope.size > 0
  const markAllBotsRead = () => {
    for (const [scope, sessionIds] of unreadBotChatIdsByScope) {
      void getRunnerSocket(scope).clearAllSessionUnread(sessionIds)
    }
  }

  const liveChatRunnerScopes = useMemo(() => {
    if (!visible) return []
    const scopes = new Set<string>()
    for (const list of Object.values(botChats)) {
      for (const chat of list) {
        const scope = chatScope(chat)
        if (!hasRunners || runners.some((r) => r.id === scope && r.online)) {
          scopes.add(scope)
        }
      }
    }
    return [...scopes].sort()
  }, [botChats, chatScope, hasRunners, runners, visible])
  useWorkbenchRunnerConnections(liveChatRunnerScopes)

  const loadBotChats = useCallback(
    async (list: BotSummary[]) => {
      if (!list.length) {
        setBotChats({})
        return
      }
      const statusSeqAtStart = currentSessionStatusSeq()
      const entries = await Promise.all(
        list.map(async (bot) => {
          try {
            const res = await getRunnerApi(botApiScope).botChats(bot.id, useHub)
            return [bot.id, res.data] as const
          } catch {
            return [bot.id, [] as BotSessionRecord[]] as const
          }
        }),
      )
      const map = Object.fromEntries(entries)
      setBotChats(map)
      const hydrated: { scope: string; sessionId: string; status: SessionStatus }[] = []
      for (const chats of Object.values(map)) {
        for (const chat of chats) {
          if (chat.status) {
            hydrated.push({ scope: chatScope(chat), sessionId: chat.sessionId, status: chat.status })
          }
        }
      }
      hydrateSessionStatuses(hydrated, statusSeqAtStart)
      const syncTab = onSyncBotTabRef.current
      if (syncTab) {
        for (const bot of list) {
          for (const chat of map[bot.id] ?? []) {
            syncTab({
              sessionId: chat.sessionId,
              title: bot.name,
              icon: bot.icon,
              runnerId: hasRunners ? chat.runnerId : undefined,
            })
          }
        }
      }
    },
    [botApiScope, chatScope, hasRunners, useHub],
  )

  const refresh = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const api = getRunnerApi(botApiScope)
      const [botsRes, attentionRes, providersRes] = await Promise.all([
        api.bots(useHub),
        api.botAttention(useHub).catch(() => ({ data: [] as BotAttentionItem[], updatedAt: Date.now() })),
        readProviderSnapshot(false, chatHostRunnerId).catch(() => ({ data: [] as ProviderStatus[], default: null })),
      ])
      setBots(botsRes.data)
      setBotAttention(attentionRes.data)
      const available = providersRes.data.filter((p) => p.available)
      setProviders(available)
      await loadBotChats(botsRes.data)
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载 Bots 失败')
    } finally {
      setLoading(false)
    }
  }, [botApiScope, chatHostRunnerId, loadBotChats, useHub])

  useEffect(() => {
    if (visible) void refresh()
  }, [refresh, visible])

  // Reveal & flash a Bot row when triggered from a Bot tab's "在左侧定位 Bot"
  useEffect(() => {
    if (!revealTarget || revealTarget.seq === lastRevealedSeq.current) return
    const targetBot = bots.find((bot) => (botChats[bot.id] ?? []).some((c) => c.sessionId === revealTarget.threadId))
    if (!targetBot) return
    const row = rowRefs.current.get(targetBot.id)
    const list = listRef.current
    if (!row || !list) return
    lastRevealedSeq.current = revealTarget.seq
    const bounds = row.getBoundingClientRect()
    const top = bounds.top - list.getBoundingClientRect().top - list.clientTop
    list.scrollTop += top - (list.clientHeight - bounds.height) / 2
    revealAnimation.current?.cancel()
    const highlight = {
      backgroundColor: 'color-mix(in srgb, var(--workbench-focus) 24%, transparent)',
      boxShadow: 'inset 0 0 0 2px var(--workbench-focus)',
    }
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    revealAnimation.current = row.animate(
      reducedMotion
        ? [highlight, highlight]
        : [highlight, { ...highlight, offset: 0.35 }, { backgroundColor: 'transparent', boxShadow: 'none' }],
      { id: 'workbench-bot-reveal', duration: 1800, easing: 'ease-out' },
    )
  }, [botChats, bots, revealTarget])

  useEffect(() => () => revealAnimation.current?.cancel(), [])

  const editingBot = useMemo(
    () => (editingBotId ? (bots.find((b) => b.id === editingBotId) ?? null) : null),
    [bots, editingBotId],
  )

  const resolveBotStatus = useCallback(
    (bot: BotSummary, primaryChat?: BotSessionRecord): BotRowStatus => {
      if (!bot.enabled) return 'disabled'
      if (primaryChat) {
        const scope = chatScope(primaryChat)
        if (hasRunners) {
          const hostRunner = runners.find((r) => r.id === scope)
          if (hostRunner && !hostRunner.online) return 'offline'
        }
        const pendingForChat = approvals.filter(
          (item) => item.runnerId === scope && item.approval.threadId === primaryChat.sessionId,
        )
        if (pendingForChat.length > 0) {
          return pendingForChat.some((item) => item.approval.type === 'userInput') ? 'waitingInput' : 'waitingApproval'
        }
        const live = liveStatuses[sessionStatusKey(scope, primaryChat.sessionId)]?.status
        if (live) return live
        return primaryChat.status ?? 'idle'
      }
      if (hasRunners && onlineRunners.length === 0) return 'offline'
      return 'idle'
    },
    [approvals, chatScope, hasRunners, liveStatuses, onlineRunners.length, runners],
  )

  const botChatLookup = useMemo(() => {
    const map = new Map<string, { bot: BotSummary; chat: BotSessionRecord }>()
    for (const bot of bots) {
      for (const chat of botChats[bot.id] ?? []) {
        map.set(sessionStatusKey(chatScope(chat), chat.sessionId), { bot, chat })
      }
    }
    return map
  }, [botChats, bots, chatScope])

  // Merge live workbench approvals/errors with Bot 0-token mirror attention items
  const attentionItems = useMemo(() => {
    const map = new Map<string, BotAttentionItem>()
    for (const item of botAttention) map.set(item.id, item)

    for (const { approval, runnerId } of approvals) {
      const key = `approval:${runnerId}:${approval.requestId}`
      if (map.has(key)) continue
      const match = sessions.find((s) => s.id === approval.threadId && (s.runnerId ?? defaultRunnerId) === runnerId)
      const matchedBotChat = match ? undefined : botChatLookup.get(sessionStatusKey(runnerId, approval.threadId))
      map.set(key, {
        id: key,
        ...(matchedBotChat ? { botId: matchedBotChat.bot.id, botName: matchedBotChat.bot.name } : {}),
        runnerId,
        runnerName: runnerName(runnerId) || runnerId,
        sessionId: approval.threadId,
        title: match?.title || matchedBotChat?.bot.name || approval.title || '待审批会话',
        provider: match?.provider ?? matchedBotChat?.chat.provider,
        kind: approval.type === 'userInput' ? 'waiting_input' : 'approval',
        reason: approval.reason || approval.detail || '等待确认',
        updatedAt: match?.updatedAt ?? matchedBotChat?.chat.updatedAt ?? Date.now(),
        approvalRequestId: approval.requestId,
      })
    }

    for (const session of sessions) {
      if (session.archived || session.status !== 'error') continue
      const rId = session.runnerId ?? defaultRunnerId
      const key = `error:${rId}:${session.id}`
      if (map.has(key)) continue
      map.set(key, {
        id: key,
        runnerId: rId,
        runnerName: runnerName(rId) || rId,
        sessionId: session.id,
        title: session.title || '异常会话',
        provider: session.provider,
        kind: 'error',
        reason: '最近一轮执行异常',
        updatedAt: session.updatedAt,
      })
    }

    const priority: Record<BotAttentionItem['kind'], number> = {
      approval: 0,
      waiting_input: 1,
      error: 2,
      offline: 3,
      completed: 4,
    }
    return [...map.values()].sort((a, b) => priority[a.kind] - priority[b.kind] || b.updatedAt - a.updatedAt)
  }, [approvals, botAttention, botChatLookup, defaultRunnerId, runnerName, sessions])

  const buildMcpUrl = (pathValue: string) => {
    if (isHosted) return `http://127.0.0.1:5901${pathValue}`
    return `${window.location.origin}${pathValue}`
  }

  /**
   * 1 Bot = 1 Session: clicking a Bot opens its existing session directly,
   * or lazily creates its dedicated session once and opens it.
   */
  const openOrCreateBotSession = async (bot: BotSummary, preferredProvider?: string) => {
    const existing = botChats[bot.id]?.[0]
    if (existing) {
      const resolved = resolveBotStatus(bot, existing)
      const sessionStatus = resolved === 'disabled' || resolved === 'offline' ? undefined : resolved
      onOpenBotChat({
        sessionId: existing.sessionId,
        title: bot.name,
        provider: existing.provider,
        cwd: existing.cwd,
        status: sessionStatus,
        icon: bot.icon,
        runnerId: runners.length ? existing.runnerId : undefined,
      })
      return
    }
    if (!bot.enabled) {
      openEditDialog(bot)
      return
    }
    setOpeningBotId(bot.id)
    setError(null)
    try {
      const res = await getRunnerApi(botApiScope).startBotChat(
        bot.id,
        {
          runnerId: chatHostRunnerId || undefined,
          provider: preferredProvider || providers[0]?.id || undefined,
        },
        useHub,
      )
      const createdRecord: BotSessionRecord = { ...res.botSession, status: res.session.status }
      setBotChats((prev) => ({ ...prev, [bot.id]: [createdRecord] }))
      setLiveSessionStatus(chatScope(createdRecord), res.session.id, res.session.status)
      onOpenBotChat({
        sessionId: res.session.id,
        title: bot.name,
        provider: res.session.provider,
        cwd: res.session.cwd,
        status: res.session.status,
        icon: bot.icon,
        runnerId: runners.length ? res.runnerId : undefined,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : '打开 Bot 对话失败')
    } finally {
      setOpeningBotId(null)
    }
  }

  const runnerOptions = useMemo(
    () =>
      runners.length ? runners : [{ id: defaultRunnerId, name: runnerName(defaultRunnerId) || '本机', online: true }],
    [defaultRunnerId, runnerName, runners],
  )

  const sessionRunnerId = useCallback((s: WorkbenchSession) => s.runnerId ?? defaultRunnerId, [defaultRunnerId])

  const openCreateDialog = () => {
    setDialogMode('create')
    setEditingBotId(null)
    setFormName('')
    setFormDesc('')
    setFormIcon(randomBotIcon())
    setFormProvider(providers[0]?.id ?? '')
    setFormRunnerFilter(runnerOptions.length > 1 ? ALL_RUNNERS_FILTER : defaultRunnerId)
    setFormSessionsByRunner({})
    setFormTier('read')
    setFormAllowCreate(false)
    setActiveRecentDays(null)
    setSessionFilter('')
    setAdvancedOpen(false)
    setConfirmDelete(false)
    setRevealedToken(null)
    setError(null)
  }

  const openEditDialog = (bot: BotSummary, opts?: { openDelete?: boolean }) => {
    setDialogMode('edit')
    setEditingBotId(bot.id)
    setFormName(bot.name)
    setFormDesc(bot.description ?? '')
    setFormIcon(bot.icon || DEFAULT_BOT_ICON)
    setFormProvider(botChats[bot.id]?.[0]?.provider ?? providers[0]?.id ?? '')
    const initialMap: Record<string, Set<string>> = {}
    for (const target of bot.targets) {
      initialMap[target.targetRunnerId] = new Set(target.scope.sessions)
    }
    setFormSessionsByRunner(initialMap)
    setFormRunnerFilter(
      runnerOptions.length > 1 ? ALL_RUNNERS_FILTER : bot.targets[0]?.targetRunnerId || defaultRunnerId,
    )
    setFormTier(tierFromActions(bot.targets.flatMap((t) => t.actions)))
    setFormAllowCreate(bot.targets.some((t) => t.actions.includes('create')))
    setActiveRecentDays(null)
    setSessionFilter('')
    setAdvancedOpen(Boolean(opts?.openDelete))
    setConfirmDelete(Boolean(opts?.openDelete))
    setRevealedToken(null)
    setError(null)
  }

  const closeDialog = () => {
    setDialogMode('closed')
    setEditingBotId(null)
    setConfirmDelete(false)
    setRevealedToken(null)
  }

  const runnerTargetSessions = useMemo(
    () =>
      sessions
        .filter(
          (s) => !s.archived && (formRunnerFilter === ALL_RUNNERS_FILTER || sessionRunnerId(s) === formRunnerFilter),
        )
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [formRunnerFilter, sessionRunnerId, sessions],
  )

  const targetSessions = useMemo(() => {
    const q = sessionFilter.trim().toLowerCase()
    if (!q) return runnerTargetSessions
    return runnerTargetSessions.filter((s) => {
      const rName = (runnerName(sessionRunnerId(s)) || sessionRunnerId(s)).toLowerCase()
      return (s.title || '').toLowerCase().includes(q) || s.cwd.toLowerCase().includes(q) || rName.includes(q)
    })
  }, [runnerName, runnerTargetSessions, sessionFilter, sessionRunnerId])

  const totalSelectedSessions = useMemo(
    () => Object.values(formSessionsByRunner).reduce((sum, set) => sum + set.size, 0),
    [formSessionsByRunner],
  )
  const selectedRunnerCount = useMemo(
    () => Object.values(formSessionsByRunner).filter((set) => set.size > 0).length,
    [formSessionsByRunner],
  )

  const applySessionsToCurrentScope = (matchedSessions: WorkbenchSession[]) => {
    setFormSessionsByRunner((prev) => {
      if (formRunnerFilter === ALL_RUNNERS_FILTER) {
        const next: Record<string, Set<string>> = {}
        for (const s of matchedSessions) {
          const rId = sessionRunnerId(s)
          if (!next[rId]) next[rId] = new Set()
          next[rId].add(s.id)
        }
        return next
      }
      return {
        ...prev,
        [formRunnerFilter]: new Set(matchedSessions.map((s) => s.id)),
      }
    })
  }

  const selectRecentSessions = (days: number) => {
    const cutoff = Date.now() - days * DAY_MS
    const matched = runnerTargetSessions.filter((s) => s.updatedAt >= cutoff)
    applySessionsToCurrentScope(matched)
    setActiveRecentDays(days)
  }

  const buildSelectedActions = (): BotAction[] => {
    const base = PERMISSION_TIERS.find((t) => t.id === formTier)?.actions ?? ['observe', 'read']
    return formAllowCreate ? [...base, 'create'] : [...base]
  }

  const bindOrRevokeGrant = async (bot: BotSummary): Promise<BotSummary> => {
    const actions = buildSelectedActions()
    const targetRunnerIds = new Set<string>([
      ...Object.keys(formSessionsByRunner),
      ...bot.targets.map((t) => t.targetRunnerId),
    ])
    if (formAllowCreate && targetRunnerIds.size === 0) {
      targetRunnerIds.add(formRunnerFilter === ALL_RUNNERS_FILTER ? defaultRunnerId : formRunnerFilter)
    }

    let latestBot = bot
    for (const rId of targetRunnerIds) {
      if (!rId) continue
      const existing = latestBot.targets.find((t) => t.targetRunnerId === rId)
      const sessionIds = [...(formSessionsByRunner[rId] ?? [])]
      const keepForCreate = formAllowCreate && (Boolean(existing) || rId === defaultRunnerId)

      if (!sessionIds.length && !keepForCreate) {
        if (!existing) continue
        if (isHosted && rId !== botApiScope) {
          await getRunnerApi(rId)
            .revokeBotGrant(existing.grantId)
            .catch(() => {})
        }
        const res = await getRunnerApi(botApiScope).removeBotTarget(latestBot.id, existing.grantId, useHub)
        latestBot = res.bot
        continue
      }

      if (isHosted && rId !== botApiScope) {
        const issued = await getRunnerApi(rId).issueBotGrant({
          ...(existing ? { grantId: existing.grantId } : {}),
          botId: latestBot.id,
          botName: formName.trim() || latestBot.name,
          botRunnerId: botApiScope,
          targetRunnerId: rId,
          scope: { sessions: sessionIds },
          actions,
        })
        const res = await getRunnerApi(botApiScope).bindBotTarget(
          latestBot.id,
          {
            grantId: issued.grant.grantId,
            targetRunnerId: rId,
            targetRunnerName: runnerName(rId),
            grantToken: issued.token,
            scope: issued.grant.scope,
            actions: issued.grant.actions,
          },
          false,
        )
        latestBot = res.bot
        continue
      }

      const res = await getRunnerApi(botApiScope).bindBotTarget(
        latestBot.id,
        {
          ...(existing ? { grantId: existing.grantId } : {}),
          targetRunnerId: rId,
          targetRunnerName: runnerName(rId),
          scope: { sessions: sessionIds },
          actions,
        },
        useHub,
      )
      latestBot = res.bot
    }

    return latestBot
  }

  const handleSaveDialog = async () => {
    const trimmedName = formName.trim()
    if (!trimmedName) {
      setError('请填写 Bot 名称')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const normalizedIcon = formIcon.trim() || DEFAULT_BOT_ICON
      if (dialogMode === 'create') {
        const created = await getRunnerApi(botApiScope).createBot(
          {
            name: trimmedName,
            icon: normalizedIcon,
            ...(formDesc.trim() ? { description: formDesc.trim() } : {}),
          },
          useHub,
        )
        const updatedBot = await bindOrRevokeGrant(created.bot)
        setBots((prev) => [updatedBot, ...prev])
        closeDialog()
        await openOrCreateBotSession(updatedBot, formProvider || undefined)
        return
      }

      if (editingBot) {
        let updatedBot = editingBot
        if (
          trimmedName !== editingBot.name ||
          formDesc.trim() !== (editingBot.description ?? '') ||
          normalizedIcon !== (editingBot.icon || DEFAULT_BOT_ICON)
        ) {
          const res = await getRunnerApi(botApiScope).updateBot(
            editingBot.id,
            { name: trimmedName, description: formDesc.trim(), icon: normalizedIcon },
            useHub,
          )
          updatedBot = res.bot
        }
        updatedBot = await bindOrRevokeGrant(updatedBot)
        setBots((prev) => prev.map((b) => (b.id === updatedBot.id ? updatedBot : b)))
        if (trimmedName !== editingBot.name) {
          await Promise.allSettled(
            (botChats[updatedBot.id] ?? []).map((chat) =>
              getRunnerApi(chat.runnerId || botApiScope).renameSession(chat.sessionId, updatedBot.name),
            ),
          )
        }
        if (onSyncBotTab) {
          for (const chat of botChats[updatedBot.id] ?? []) {
            onSyncBotTab({
              sessionId: chat.sessionId,
              title: updatedBot.name,
              icon: updatedBot.icon,
              runnerId: runners.length ? chat.runnerId : undefined,
            })
          }
        }
        closeDialog()
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  const handleResetBotConversation = async (targetBot = editingBot) => {
    if (!targetBot) return
    setResetting(true)
    setError(null)
    try {
      const existingChats = botChats[targetBot.id] ?? []
      await Promise.allSettled(
        existingChats.map((chat) => getRunnerApi(botApiScope).deleteBotChat(targetBot.id, chat.sessionId, useHub)),
      )
      setBotChats((prev) => ({ ...prev, [targetBot.id]: [] }))
      for (const chat of existingChats) {
        onCloseBotTab?.({ sessionId: chat.sessionId, runnerId: runners.length ? chat.runnerId : undefined })
      }
      const res = await getRunnerApi(botApiScope).startBotChat(
        targetBot.id,
        {
          runnerId: chatHostRunnerId || undefined,
          provider:
            (editingBot?.id === targetBot.id ? formProvider : existingChats[0]?.provider) ||
            providers[0]?.id ||
            undefined,
        },
        useHub,
      )
      const createdRecord: BotSessionRecord = { ...res.botSession, status: res.session.status }
      setBotChats((prev) => ({ ...prev, [targetBot.id]: [createdRecord] }))
      setLiveSessionStatus(chatScope(createdRecord), res.session.id, res.session.status)
      if (editingBot?.id === targetBot.id) closeDialog()
      onOpenBotChat({
        sessionId: res.session.id,
        title: targetBot.name,
        provider: res.session.provider,
        cwd: res.session.cwd,
        status: res.session.status,
        icon: targetBot.icon,
        runnerId: runners.length ? res.runnerId : undefined,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : '重置对话失败')
    } finally {
      setResetting(false)
    }
  }

  const handleToggleEnabled = async (targetBot = editingBot) => {
    if (!targetBot) return
    setError(null)
    try {
      const { bot: updated } = await getRunnerApi(botApiScope).updateBot(
        targetBot.id,
        { enabled: !targetBot.enabled },
        useHub,
      )
      setBots((prev) => prev.map((b) => (b.id === updated.id ? updated : b)))
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新状态失败')
    }
  }

  const handleRotateToken = async () => {
    if (!editingBot) return
    setError(null)
    try {
      const res = await getRunnerApi(botApiScope).rotateBotToken(editingBot.id, useHub)
      setBots((prev) => prev.map((b) => (b.id === res.bot.id ? res.bot : b)))
      setRevealedToken({ token: res.mcpToken, url: buildMcpUrl(res.mcpPath) })
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成密钥失败')
    }
  }

  const handleDeleteBot = async () => {
    if (!editingBot) return
    setError(null)
    try {
      const existingChats = botChats[editingBot.id] ?? []
      if (isHosted) {
        await Promise.allSettled(
          editingBot.targets.map((target) => getRunnerApi(target.targetRunnerId).revokeBotGrant(target.grantId)),
        )
      }
      await getRunnerApi(botApiScope).deleteBot(editingBot.id, useHub)
      setBots((prev) => prev.filter((b) => b.id !== editingBot.id))
      setBotChats((prev) => {
        const next = { ...prev }
        delete next[editingBot.id]
        return next
      })
      for (const chat of existingChats) {
        onCloseBotTab?.({ sessionId: chat.sessionId, runnerId: runners.length ? chat.runnerId : undefined })
      }
      closeDialog()
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除失败')
    }
  }

  const copyText = async (key: string, value: string) => {
    await navigator.clipboard.writeText(value).catch(() => {})
    setCopiedKey(key)
    setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1500)
  }

  return (
    <div className="flex h-full flex-col overflow-hidden bg-background text-foreground">
      {/* Compact top toolbar */}
      <div
        className={`flex items-center justify-between gap-2 border-b border-border/70 ${mobile ? 'px-4 py-2.5' : 'px-3 py-2'}`}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          {isHosted && runners.length > 1 ? (
            <select
              aria-label="Bot 宿主机"
              value={hostRunnerId}
              onChange={(e) => setHostRunnerId(e.target.value)}
              className="max-w-[130px] truncate rounded border border-border bg-secondary/40 px-1.5 py-0.5 text-[11px] text-foreground"
            >
              {runners.map((runner) => (
                <option key={runner.id} value={runner.id}>
                  {runner.name}
                  {runner.online ? '' : ' (离线)'}
                </option>
              ))}
            </select>
          ) : (
            <span className="text-[11px] text-muted-foreground">
              {bots.length ? `${bots.length} 个助理` : '跨会话助理'}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {hasUnreadBotChats && (
            <button
              type="button"
              title="全部标为已读"
              aria-label="全部标为已读"
              onClick={markAllBotsRead}
              className="rounded-md p-1 text-primary transition-colors hover:bg-secondary"
            >
              <CheckCheck className="size-3.5" />
            </button>
          )}
          <button
            type="button"
            title="刷新"
            onClick={() => void refresh()}
            className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={openCreateDialog}
            className="flex items-center gap-1 rounded-md bg-secondary/70 px-2 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-secondary"
          >
            <Plus className="size-3.5" />
            新建
          </button>
        </div>
      </div>

      {error && dialogMode === 'closed' && (
        <div className="mx-2.5 mt-2 flex items-start justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive">
          <span className="min-w-0 break-words">{error}</span>
          <button type="button" onClick={() => setError(null)} className="shrink-0 opacity-70 hover:opacity-100">
            <X className="size-3" />
          </button>
        </div>
      )}

      {/* Pending attention banner: only rendered when something actually needs the user */}
      {attentionItems.length > 0 && (
        <div className="border-b border-border/70 px-2.5 py-2">
          <button
            type="button"
            onClick={() => setAttentionOpen((v) => !v)}
            className="flex w-full items-center justify-between gap-2 rounded-md border border-warning/35 bg-warning/10 px-2.5 py-1.5 text-left text-[11px] font-medium text-warning transition-colors hover:bg-warning/15"
          >
            <span className="flex items-center gap-1.5">
              <AlertTriangle className="size-3.5 shrink-0" />
              {attentionItems.length} 项待处理
            </span>
            {attentionOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          </button>
          {attentionOpen && (
            <div className="mt-1.5 max-h-48 space-y-1 overflow-y-auto">
              {attentionItems.map((item) => {
                const badge = KIND_BADGE[item.kind]
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      if (!item.sessionId) return
                      const matchedBotChat = botChatLookup.get(sessionStatusKey(item.runnerId, item.sessionId))
                      if (matchedBotChat) {
                        void openOrCreateBotSession(matchedBotChat.bot)
                        return
                      }
                      onSelectSessionId(item.sessionId, item.runnerId)
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-secondary/60"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[11px] font-medium text-foreground">{item.title}</div>
                      <div className="truncate text-[10px] text-muted-foreground">
                        {item.runnerName || item.runnerId} · {item.reason}
                      </div>
                    </div>
                    <span className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] ${badge.cls}`}>
                      {badge.label}
                    </span>
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* Ultra-clean Bot contact list (1 Bot = 1 Session) */}
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {bots.length === 0 && loading ? (
          <SessionListSkeleton compact={!mobile} rows={4} />
        ) : bots.length === 0 ? (
          <div className="flex flex-col items-center gap-2.5 px-3 py-10 text-center">
            <div className="flex size-9 items-center justify-center rounded-full bg-primary/15 text-primary">
              <BrainCircuit className="size-4" strokeWidth={1.75} />
            </div>
            <div className="space-y-1">
              <div className="text-xs font-medium text-foreground">还没有 Bot</div>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                建一个跨会话助理，点击即可直接对话、汇总进度或代发续接指令。
              </p>
            </div>
            <button
              type="button"
              onClick={openCreateDialog}
              className="mt-1 flex items-center gap-1 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
            >
              <Plus className="size-3.5" />
              创建 Bot
            </button>
          </div>
        ) : (
          <div className="space-y-0.5">
            {bots.map((bot) => {
              const primaryChat = botChats[bot.id]?.[0]
              const primaryScope = primaryChat ? chatScope(primaryChat) : undefined
              const isActive = Boolean(primaryChat && activeThreadId && primaryChat.sessionId === activeThreadId)
              const isOpening = openingBotId === bot.id
              const botStatus = resolveBotStatus(bot, primaryChat)
              const isUnread = Boolean(
                primaryChat && primaryScope !== undefined && unreadMap.get(primaryScope)?.has(primaryChat.sessionId),
              )
              const showUnread = isUnread && botStatus === 'idle'
              const statusMeta = BOT_STATUS_META[botStatus]
              const effectiveDotClass = statusMeta.dotClass ?? (showUnread ? 'bg-primary' : undefined)
              const effectiveBadgeClass = statusMeta.badgeClass ?? (showUnread ? 'text-primary' : undefined)
              const effectiveLabel = showUnread ? '未读' : statusMeta.label
              return (
                <ContextMenu.Root key={bot.id}>
                  <ContextMenu.Trigger asChild>
                    <div
                      ref={(el) => {
                        if (el) rowRefs.current.set(bot.id, el)
                        else rowRefs.current.delete(bot.id)
                      }}
                      className={`group flex items-center gap-1 rounded-lg transition-colors ${
                        isActive ? 'bg-secondary text-foreground' : 'hover:bg-secondary/50'
                      }`}
                    >
                      <button
                        type="button"
                        disabled={isOpening}
                        title={`${bot.name} · ${effectiveLabel}`}
                        onClick={() => void openOrCreateBotSession(bot)}
                        className={`flex min-w-0 flex-1 items-center gap-2.5 text-left disabled:opacity-60 ${
                          mobile ? 'px-3 py-3' : 'px-2.5 py-2'
                        }`}
                      >
                        <div
                          className={`relative flex shrink-0 items-center justify-center rounded-md ring-1 ${
                            mobile ? 'size-9' : 'size-7'
                          } ${botBadgeClass(bot.icon)} ${bot.enabled ? '' : 'opacity-55'}`}
                        >
                          {isOpening ? (
                            <Loader2 className={`${mobile ? 'size-4' : 'size-3.5'} animate-spin text-primary`} />
                          ) : (
                            <BotIcon icon={bot.icon} className={mobile ? 'size-5' : 'size-4'} />
                          )}
                          {effectiveDotClass && (
                            <span
                              aria-hidden="true"
                              className={`absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-background ${effectiveDotClass}`}
                            />
                          )}
                          <span className="sr-only">{effectiveLabel}</span>
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span
                              className={`min-w-0 truncate text-foreground ${showUnread ? 'font-semibold' : 'font-medium'} ${mobile ? 'text-sm' : 'text-xs'}`}
                            >
                              {bot.name}
                            </span>
                            {effectiveBadgeClass && (
                              <span
                                className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-medium ${
                                  mobile ? 'text-[11px]' : 'text-[10px]'
                                } ${effectiveBadgeClass}`}
                              >
                                <span
                                  aria-hidden="true"
                                  className={`size-1.5 shrink-0 rounded-full bg-current ${
                                    statusMeta.pulse ? 'motion-safe:animate-pulse' : ''
                                  }`}
                                />
                                {effectiveLabel}
                              </span>
                            )}
                          </div>
                          <div className={`truncate text-muted-foreground ${mobile ? 'text-xs' : 'text-[10px]'}`}>
                            {summarizeBot(bot, runnerName)}
                          </div>
                        </div>
                      </button>
                      <button
                        type="button"
                        title="配置 Bot 与权限"
                        onClick={(e) => {
                          e.stopPropagation()
                          openEditDialog(bot)
                        }}
                        className={`mr-1.5 shrink-0 rounded-md text-muted-foreground transition-opacity hover:bg-secondary hover:text-foreground ${
                          mobile
                            ? 'p-2.5 opacity-90'
                            : `p-1.5 ${isActive ? 'opacity-100' : 'opacity-60 group-hover:opacity-100'}`
                        }`}
                      >
                        <Settings2 className={mobile ? 'size-4' : 'size-3.5'} />
                      </button>
                    </div>
                  </ContextMenu.Trigger>
                  <ContextMenu.Portal>
                    <ContextMenu.Content
                      aria-label={`${bot.name} 操作`}
                      collisionPadding={8}
                      className="z-50 min-w-40 rounded-lg border border-border bg-popover p-1 text-foreground shadow-xl"
                    >
                      <ContextMenu.Item
                        className={CONTEXT_MENU_ITEM_CLASS}
                        onSelect={() => void openOrCreateBotSession(bot)}
                      >
                        打开对话
                      </ContextMenu.Item>
                      {primaryChat && primaryScope !== undefined && (
                        <ContextMenu.Item
                          className={CONTEXT_MENU_ITEM_CLASS}
                          onSelect={() =>
                            void getRunnerSocket(primaryScope).setSessionUnread(primaryChat.sessionId, !isUnread, {
                              manual: !isUnread,
                            })
                          }
                        >
                          {isUnread ? '标为已读' : '标为未读'}
                        </ContextMenu.Item>
                      )}
                      <ContextMenu.Item className={CONTEXT_MENU_ITEM_CLASS} onSelect={() => openEditDialog(bot)}>
                        <Settings2 className="size-3.5 text-muted-foreground" />
                        设置与权限
                      </ContextMenu.Item>
                      <ContextMenu.Separator className="my-1 h-px bg-border" />
                      <ContextMenu.Item
                        className={CONTEXT_MENU_ITEM_CLASS}
                        disabled={resetting || !bot.enabled}
                        onSelect={() => void handleResetBotConversation(bot)}
                      >
                        <RotateCcw className="size-3.5 text-muted-foreground" />
                        重置对话
                      </ContextMenu.Item>
                      <ContextMenu.Item
                        className={CONTEXT_MENU_ITEM_CLASS}
                        onSelect={() => void handleToggleEnabled(bot)}
                      >
                        {bot.enabled ? '停用此 Bot' : '启用此 Bot'}
                      </ContextMenu.Item>
                      <ContextMenu.Separator className="my-1 h-px bg-border" />
                      <ContextMenu.Item
                        className={`${CONTEXT_MENU_ITEM_CLASS} text-destructive`}
                        onSelect={() => openEditDialog(bot, { openDelete: true })}
                      >
                        <Trash2 className="size-3.5" />
                        删除 Bot
                      </ContextMenu.Item>
                    </ContextMenu.Content>
                  </ContextMenu.Portal>
                </ContextMenu.Root>
              )
            })}
          </div>
        )}
      </div>

      {/* Centered Create / Edit Modal */}
      <DialogPrimitive.Root open={dialogMode !== 'closed'} onOpenChange={(open) => !open && closeDialog()}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-[1px]" />
          <DialogPrimitive.Content className="fixed top-1/2 left-1/2 z-50 flex max-h-[min(88dvh,52rem)] w-[min(94vw,680px)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-input bg-popover text-popover-foreground shadow-2xl">
            <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4 sm:px-6">
              <div className="min-w-0">
                <DialogPrimitive.Title className="truncate text-base font-semibold text-foreground">
                  {dialogMode === 'create' ? '新建 Bot' : `配置 · ${editingBot?.name ?? ''}`}
                </DialogPrimitive.Title>
                <DialogPrimitive.Description className="mt-0.5 text-xs text-muted-foreground">
                  每个 Bot 拥有独立对话与独立工作目录，仅可访问下方授权的会话。
                </DialogPrimitive.Description>
              </div>
              <DialogPrimitive.Close className="shrink-0 rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground">
                <X className="size-4" />
              </DialogPrimitive.Close>
            </div>

            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5 sm:px-6">
              {error && (
                <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive">
                  {error}
                </div>
              )}

              {/* Name & optional description */}
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <label className="space-y-1.5">
                  <span className="block text-sm text-muted-foreground">名称</span>
                  <input
                    type="text"
                    placeholder="例如：总助理"
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    className="h-9 w-full rounded-lg border border-input bg-secondary px-3 text-sm text-foreground placeholder:text-muted-foreground/70 outline-none focus:border-primary"
                  />
                </label>
                <label className="space-y-1.5">
                  <span className="block text-sm text-muted-foreground">角色说明（可选）</span>
                  <input
                    type="text"
                    placeholder="例如：盯构建进度与异常"
                    value={formDesc}
                    onChange={(e) => setFormDesc(e.target.value)}
                    className="h-9 w-full rounded-lg border border-input bg-secondary px-3 text-sm text-foreground placeholder:text-muted-foreground/70 outline-none focus:border-primary"
                  />
                </label>
              </div>

              {dialogMode === 'create' && providers.length > 1 && (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="text-sm text-muted-foreground">默认对话引擎</span>
                  <div className="flex flex-wrap gap-2">
                    {providers.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setFormProvider(p.id)}
                        className={`flex h-9 items-center gap-2 rounded-lg border px-3 text-sm transition-colors ${
                          formProvider === p.id
                            ? 'border-primary bg-primary/12 font-medium text-foreground'
                            : 'border-input bg-secondary/60 text-muted-foreground hover:bg-secondary hover:text-foreground'
                        }`}
                      >
                        <ProviderIcon provider={p.id} className="size-4" />
                        {p.displayName}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Custom Bot Icon Picker (quick bar + expandable creature/plant/robot library) */}
              <BotIconPicker value={formIcon} onChange={setFormIcon} />

              {/* 3-tier Permission Selector */}
              <div className="space-y-2">
                <div className="text-sm text-muted-foreground">权限档位</div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  {PERMISSION_TIERS.map((tier) => {
                    const active = formTier === tier.id
                    return (
                      <button
                        key={tier.id}
                        type="button"
                        onClick={() => setFormTier(tier.id)}
                        className={`rounded-xl border p-3.5 text-left transition-colors ${
                          active ? 'border-primary bg-primary/12' : 'border-input bg-secondary/40 hover:bg-secondary/75'
                        }`}
                      >
                        <div className="flex items-center justify-between text-sm font-medium text-foreground">
                          {tier.label}
                          {active && <Check className="size-4 text-primary" />}
                        </div>
                        <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{tier.desc}</p>
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* Session Scope Picker */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm text-muted-foreground">
                    授权会话（已选 {totalSelectedSessions}
                    {selectedRunnerCount > 1 ? ` · 跨 ${selectedRunnerCount} 台机器` : ''}）
                  </span>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        applySessionsToCurrentScope(targetSessions)
                        setActiveRecentDays(null)
                      }}
                      className="text-xs font-medium text-primary hover:underline"
                    >
                      全选
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        applySessionsToCurrentScope([])
                        setActiveRecentDays(null)
                      }}
                      className="text-xs text-muted-foreground hover:text-foreground hover:underline"
                    >
                      清空
                    </button>
                  </div>
                </div>

                {/* Quick recent-active session presets */}
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-muted-foreground">最近活跃</span>
                  {QUICK_RECENT_DAYS.map((days) => (
                    <button
                      key={days}
                      type="button"
                      onClick={() => selectRecentSessions(days)}
                      className={`inline-flex h-7 items-center rounded-lg border px-2.5 text-xs leading-none transition-colors ${
                        activeRecentDays === days
                          ? 'border-primary bg-primary/15 font-medium text-foreground'
                          : 'border-input bg-secondary/50 text-muted-foreground hover:bg-secondary hover:text-foreground'
                      }`}
                    >
                      {days}天
                    </button>
                  ))}
                  <DropdownMenu.Root>
                    <DropdownMenu.Trigger asChild>
                      <button
                        type="button"
                        className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-xs leading-none transition-colors ${
                          activeRecentDays && EXTRA_RECENT_DAYS.includes(activeRecentDays as 15 | 30)
                            ? 'border-primary bg-primary/15 font-medium text-foreground'
                            : 'border-input bg-secondary/50 text-muted-foreground hover:bg-secondary hover:text-foreground'
                        }`}
                      >
                        {activeRecentDays && EXTRA_RECENT_DAYS.includes(activeRecentDays as 15 | 30)
                          ? `${activeRecentDays}天`
                          : '更多'}
                        <ChevronDown className="size-3.5 opacity-70" />
                      </button>
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Portal>
                      <DropdownMenu.Content
                        align="start"
                        sideOffset={4}
                        className="z-[60] min-w-28 rounded-lg border border-border bg-popover p-1 text-foreground shadow-xl"
                      >
                        {EXTRA_RECENT_DAYS.map((days) => (
                          <DropdownMenu.Item
                            key={days}
                            onSelect={() => selectRecentSessions(days)}
                            className="flex h-8 cursor-default items-center justify-between gap-2 rounded-md px-2.5 text-xs outline-none data-[highlighted]:bg-secondary"
                          >
                            <span>近 {days} 天</span>
                            {activeRecentDays === days && <Check className="size-3.5 text-primary" />}
                          </DropdownMenu.Item>
                        ))}
                      </DropdownMenu.Content>
                    </DropdownMenu.Portal>
                  </DropdownMenu.Root>
                </div>

                {runnerOptions.length > 1 && (
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setFormRunnerFilter(ALL_RUNNERS_FILTER)
                        setActiveRecentDays(null)
                      }}
                      className={`inline-flex h-7 items-center rounded-lg border px-2.5 text-xs transition-colors ${
                        formRunnerFilter === ALL_RUNNERS_FILTER
                          ? 'border-primary bg-primary/12 font-medium text-foreground'
                          : 'border-input bg-secondary/40 text-muted-foreground hover:bg-secondary hover:text-foreground'
                      }`}
                    >
                      全部机器{totalSelectedSessions ? ` (${totalSelectedSessions})` : ''}
                    </button>
                    {runnerOptions.map((runner) => {
                      const active = formRunnerFilter === runner.id
                      const count = formSessionsByRunner[runner.id]?.size ?? 0
                      return (
                        <button
                          key={runner.id}
                          type="button"
                          onClick={() => {
                            setFormRunnerFilter(runner.id)
                            setActiveRecentDays(null)
                          }}
                          className={`inline-flex h-7 items-center rounded-lg border px-2.5 text-xs transition-colors ${
                            active
                              ? 'border-primary bg-primary/12 font-medium text-foreground'
                              : 'border-input bg-secondary/40 text-muted-foreground hover:bg-secondary hover:text-foreground'
                          }`}
                        >
                          {runner.name}
                          {count ? ` (${count})` : ''}
                          {runner.online ? '' : ' · 离线'}
                        </button>
                      )
                    })}
                  </div>
                )}

                <input
                  type="text"
                  placeholder={runnerOptions.length > 1 ? '搜索会话标题、项目目录或执行机…' : '搜索会话标题或项目目录…'}
                  value={sessionFilter}
                  onChange={(e) => setSessionFilter(e.target.value)}
                  className="h-9 w-full rounded-lg border border-input bg-secondary px-3 text-sm text-foreground placeholder:text-muted-foreground/70 outline-none focus:border-primary"
                />

                <div className="max-h-64 space-y-0.5 overflow-y-auto rounded-xl border border-input bg-background/50 p-1.5">
                  {targetSessions.length === 0 ? (
                    <div className="py-6 text-center text-xs text-muted-foreground">
                      {formRunnerFilter === ALL_RUNNERS_FILTER ? '暂无可选会话' : '该执行机暂无可选会话'}
                    </div>
                  ) : (
                    targetSessions.map((session) => {
                      const rId = sessionRunnerId(session)
                      const checked = Boolean(formSessionsByRunner[rId]?.has(session.id))
                      return (
                        <label
                          key={`${rId}:${session.id}`}
                          className={`flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 transition-colors ${
                            checked ? 'bg-primary/12' : 'hover:bg-secondary/60'
                          }`}
                        >
                          <input
                            type="checkbox"
                            className="size-4 accent-primary"
                            checked={checked}
                            onChange={() => {
                              setActiveRecentDays(null)
                              setFormSessionsByRunner((prev) => {
                                const nextSet = new Set(prev[rId] ?? [])
                                if (nextSet.has(session.id)) nextSet.delete(session.id)
                                else nextSet.add(session.id)
                                return { ...prev, [rId]: nextSet }
                              })
                            }}
                          />
                          <span
                            className={`size-2 shrink-0 rounded-full ${SESSION_DOT[session.status] ?? SESSION_DOT.idle}`}
                          />
                          <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                            {session.title || '未命名会话'}
                          </span>
                          {runnerOptions.length > 1 && formRunnerFilter === ALL_RUNNERS_FILTER && (
                            <span className="max-w-[96px] shrink-0 truncate rounded-md bg-secondary px-2 py-0.5 text-xs text-muted-foreground">
                              {runnerName(rId) || rId}
                            </span>
                          )}
                          <span className="max-w-[140px] shrink-0 truncate font-mono text-xs text-muted-foreground">
                            {folderTail(session.cwd)}
                          </span>
                        </label>
                      )
                    })
                  )}
                </div>
              </div>

              {/* Collapsed Advanced Section (Edit mode only) */}
              {dialogMode === 'edit' && editingBot && (
                <div className="border-t border-border pt-3.5">
                  <button
                    type="button"
                    onClick={() => setAdvancedOpen((v) => !v)}
                    className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
                  >
                    {advancedOpen ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                    高级设置
                  </button>

                  {advancedOpen && (
                    <div className="mt-3 space-y-3.5 rounded-xl border border-input bg-secondary/35 p-3.5">
                      <label className="flex cursor-pointer items-center gap-2.5 text-sm text-foreground">
                        <input
                          type="checkbox"
                          className="size-4 accent-primary"
                          checked={formAllowCreate}
                          onChange={(e) => setFormAllowCreate(e.target.checked)}
                        />
                        允许在授权项目目录新建会话
                      </label>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={resetting}
                          onClick={() => void handleResetBotConversation()}
                          className="flex h-8 items-center gap-1.5 rounded-lg border border-input bg-background px-3 text-xs text-foreground hover:bg-secondary disabled:opacity-50"
                        >
                          <RotateCcw className={`size-3.5 ${resetting ? 'animate-spin' : ''}`} />
                          {resetting ? '重置中…' : '重置对话'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleToggleEnabled()}
                          className="h-8 rounded-lg border border-input bg-background px-3 text-xs text-foreground hover:bg-secondary"
                        >
                          {editingBot.enabled ? '停用此 Bot' : '重新启用'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRotateToken()}
                          className="flex h-8 items-center gap-1.5 rounded-lg border border-input bg-background px-3 text-xs text-muted-foreground hover:bg-secondary hover:text-foreground"
                        >
                          <KeyRound className="size-3.5" />
                          生成外部 MCP 密钥
                        </button>
                      </div>

                      {revealedToken && (
                        <div className="space-y-2 rounded-lg border border-primary/35 bg-primary/5 p-3 text-xs">
                          <div className="text-muted-foreground">仅供外部 MCP 客户端接入，关闭后不再显示明文：</div>
                          <div className="flex items-center justify-between gap-2 font-mono text-xs">
                            <span className="truncate">{revealedToken.url}</span>
                            <button
                              type="button"
                              onClick={() => void copyText('url', revealedToken.url)}
                              className="shrink-0 text-primary hover:underline"
                            >
                              {copiedKey === 'url' ? '已复制' : '复制地址'}
                            </button>
                          </div>
                          <div className="flex items-center justify-between gap-2 font-mono text-xs">
                            <span className="truncate">{revealedToken.token}</span>
                            <button
                              type="button"
                              onClick={() => void copyText('tok', revealedToken.token)}
                              className="flex shrink-0 items-center gap-1 text-primary hover:underline"
                            >
                              {copiedKey === 'tok' ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                              {copiedKey === 'tok' ? '已复制' : '复制密钥'}
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="border-t border-border/60 pt-3">
                        {!confirmDelete ? (
                          <button
                            type="button"
                            onClick={() => setConfirmDelete(true)}
                            className="flex items-center gap-1.5 text-xs text-destructive hover:underline"
                          >
                            <Trash2 className="size-3.5" />
                            删除此 Bot
                          </button>
                        ) : (
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs text-destructive">删除后将吊销所有授权并移除对话</span>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => setConfirmDelete(false)}
                                className="h-7 rounded-md px-2.5 text-xs text-muted-foreground hover:bg-secondary"
                              >
                                取消
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteBot()}
                                className="h-7 rounded-md bg-destructive px-2.5 text-xs font-medium text-destructive-foreground"
                              >
                                确认删除
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2.5 border-t border-border px-5 py-3.5 sm:px-6">
              <button
                type="button"
                onClick={closeDialog}
                className="h-9 rounded-lg px-4 text-sm text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
              >
                取消
              </button>
              <button
                type="button"
                disabled={saving || !formName.trim()}
                onClick={() => void handleSaveDialog()}
                className="h-9 rounded-lg bg-primary px-5 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {saving ? '保存中…' : dialogMode === 'create' ? '创建并对话' : '保存'}
              </button>
            </div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </div>
  )
}
