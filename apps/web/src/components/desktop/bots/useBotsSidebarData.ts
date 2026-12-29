import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BotAttentionItem, BotSessionRecord, BotSummary, ProviderStatus, SessionStatus } from '@aiveos/protocol'
import { getRunnerApi } from '../../../lib/api'
import { readProviderSnapshot } from '../../../lib/providerSnapshot'
import { workbenchRuntime } from '../../../lib/runtime'
import {
  currentSessionStatusSeq,
  hydrateSessionStatuses,
  sessionStatusKey,
  setLiveSessionStatus,
  useLiveSessionStatuses,
} from '../../../lib/sessionStatus'
import { useAllUnreadMap } from '../../../lib/sessionUnread'
import { useWorkbenchRunnerConnections } from '../../../lib/workbenchRunners'
import { getRunnerSocket } from '../../../lib/ws'
import { bindOrRevokeBotGrants, type BotGrantOptions } from './botMutations'
import type { BotRowStatus, DesktopBotsSidebarProps } from './botSidebarUtils'

export function useBotsSidebarData({
  visible = true,
  runners,
  defaultRunnerId,
  sessions,
  approvals,
  runnerName,
  onOpenBotChat,
  onSyncBotTab,
  onCloseBotTab,
}: Pick<
  DesktopBotsSidebarProps,
  | 'visible'
  | 'runners'
  | 'defaultRunnerId'
  | 'sessions'
  | 'approvals'
  | 'runnerName'
  | 'onOpenBotChat'
  | 'onSyncBotTab'
  | 'onCloseBotTab'
>) {
  const isHosted = workbenchRuntime().transport?.handlesAllRequests === true
  const hasHubRunners = runners.length > 0 && !isHosted
  const onlineRunners = useMemo(() => runners.filter((r) => r.online), [runners])

  const [hostRunnerId, setHostRunnerId] = useState<string>(defaultRunnerId)
  const [bots, setBots] = useState<BotSummary[]>([])
  const [botChats, setBotChats] = useState<Record<string, BotSessionRecord[]>>({})
  const [botAttention, setBotAttention] = useState<BotAttentionItem[]>([])
  const [providers, setProviders] = useState<ProviderStatus[]>([])
  const [openingBotId, setOpeningBotId] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const onSyncBotTabRef = useRef(onSyncBotTab)
  onSyncBotTabRef.current = onSyncBotTab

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
      setProviders(providersRes.data.filter((p) => p.available))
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

  const openOrCreateBotSession = async (
    bot: BotSummary,
    preferredProvider?: string,
    onDisabled?: (target: BotSummary) => void,
  ) => {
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
      onDisabled?.(bot)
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

  const bindOrRevokeGrant = (bot: BotSummary, options: BotGrantOptions) =>
    bindOrRevokeBotGrants({ bot, options, defaultRunnerId, botApiScope, isHosted, useHub, runnerName })

  const resetBotConversation = async (targetBot: BotSummary, preferredProvider?: string) => {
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
        provider: preferredProvider || existingChats[0]?.provider || providers[0]?.id || undefined,
      },
      useHub,
    )
    const createdRecord: BotSessionRecord = { ...res.botSession, status: res.session.status }
    setBotChats((prev) => ({ ...prev, [targetBot.id]: [createdRecord] }))
    setLiveSessionStatus(chatScope(createdRecord), res.session.id, res.session.status)
    onOpenBotChat({
      sessionId: res.session.id,
      title: targetBot.name,
      provider: res.session.provider,
      cwd: res.session.cwd,
      status: res.session.status,
      icon: targetBot.icon,
      runnerId: runners.length ? res.runnerId : undefined,
    })
  }

  const toggleBotEnabled = async (targetBot: BotSummary) => {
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

  const rotateBotToken = async (
    targetBot: BotSummary,
    opts?: { ttlMs?: number; graceMs?: number; revokeSessionTokens?: boolean },
  ) => {
    setError(null)
    try {
      const res = await getRunnerApi(botApiScope).rotateBotToken(targetBot.id, opts, useHub)
      setBots((prev) => prev.map((b) => (b.id === res.bot.id ? res.bot : b)))
      const url = isHosted ? `http://127.0.0.1:5901${res.mcpPath}` : `${window.location.origin}${res.mcpPath}`
      return { token: res.mcpToken, url, expiresAt: res.expiresAt, graceUntil: res.graceUntil }
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成密钥失败')
      return null
    }
  }

  const revokeBotToken = async (targetBot: BotSummary, opts?: { revokeSessionTokens?: boolean }) => {
    setError(null)
    try {
      const res = await getRunnerApi(botApiScope).revokeBotToken(targetBot.id, opts, useHub)
      setBots((prev) => prev.map((b) => (b.id === res.bot.id ? res.bot : b)))
      return res
    } catch (err) {
      setError(err instanceof Error ? err.message : '吊销密钥失败')
      return null
    }
  }

  const deleteBot = async (targetBot: BotSummary) => {
    setError(null)
    try {
      const existingChats = botChats[targetBot.id] ?? []
      if (isHosted) {
        await Promise.allSettled(
          targetBot.targets.map((target) => getRunnerApi(target.targetRunnerId).revokeBotGrant(target.grantId)),
        )
      }
      await getRunnerApi(botApiScope).deleteBot(targetBot.id, useHub)
      setBots((prev) => prev.filter((b) => b.id !== targetBot.id))
      setBotChats((prev) => {
        const next = { ...prev }
        delete next[targetBot.id]
        return next
      })
      for (const chat of existingChats) {
        onCloseBotTab?.({ sessionId: chat.sessionId, runnerId: runners.length ? chat.runnerId : undefined })
      }
      return true
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除失败')
      return false
    }
  }

  return {
    isHosted,
    useHub,
    botApiScope,
    hostRunnerId,
    setHostRunnerId,
    bots,
    setBots,
    botChats,
    providers,
    openingBotId,
    loading,
    error,
    setError,
    unreadMap,
    chatScope,
    hasUnreadBotChats,
    markAllBotsRead,
    refresh,
    resolveBotStatus,
    botChatLookup,
    attentionItems,
    openOrCreateBotSession,
    bindOrRevokeGrant,
    resetBotConversation,
    toggleBotEnabled,
    rotateBotToken,
    revokeBotToken,
    deleteBot,
  }
}
