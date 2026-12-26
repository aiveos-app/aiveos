import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  KeyRound,
  MessageSquarePlus,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  WifiOff,
} from 'lucide-react'
import type {
  BotAction,
  BotAttentionItem,
  BotPeerSessionItem,
  BotSessionRecord,
  BotSummary,
  ProviderStatus,
  RunnerInfo,
} from '@aiveos/protocol'
import { getRunnerApi } from '../../lib/api'
import { workbenchRuntime } from '../../lib/runtime'
import type { WorkbenchApproval, WorkbenchSession } from '../../lib/workbenchRunners'
import ProviderIcon from '../ProviderIcon'

const ACTION_LABELS: { id: BotAction; label: string; tip: string }[] = [
  { id: 'observe', label: '看状态', tip: '查看授权会话的运行状态、待审批和异常' },
  { id: 'read', label: '读对话', tip: '读取授权会话的对话记录与执行输出，用于总结和排障' },
  { id: 'send', label: '发消息', tip: '向授权会话发送续接指令（遵守人工避让与审批阻塞）' },
  { id: 'create', label: '建会话', tip: '在明确授权的项目目录下新建会话' },
]

const ACTION_LABEL_MAP: Record<BotAction, string> = {
  observe: '看状态',
  read: '读对话',
  send: '发消息',
  create: '建会话',
}

const KIND_STYLE: Record<BotAttentionItem['kind'], { label: string; badge: string }> = {
  approval: { label: '待审批', badge: 'bg-warning/15 text-warning border-warning/35' },
  waiting_input: { label: '待回答', badge: 'bg-warning/15 text-warning border-warning/35' },
  error: { label: '异常', badge: 'bg-destructive/15 text-destructive border-destructive/35' },
  offline: { label: '离线', badge: 'bg-muted text-muted-foreground border-border' },
  completed: { label: '待验收', badge: 'bg-success/15 text-success border-success/35' },
}

const PEER_STATUS_LABEL: Record<string, { label: string; dot: string }> = {
  working: { label: '运行中', dot: 'bg-success' },
  waitingApproval: { label: '待审批', dot: 'bg-warning' },
  waitingInput: { label: '待回答', dot: 'bg-warning' },
  error: { label: '异常', dot: 'bg-destructive' },
  unconfirmed: { label: '未确认', dot: 'bg-muted-foreground' },
  idle: { label: '空闲', dot: 'bg-muted-foreground/50' },
}

export default function DesktopBotsSidebar({
  runners,
  defaultRunnerId,
  sessions,
  approvals,
  runnerName,
  onSelectSessionId,
  onOpenBotChat,
}: {
  runners: RunnerInfo[]
  defaultRunnerId: string
  sessions: WorkbenchSession[]
  approvals: WorkbenchApproval[]
  runnerName: (id?: string) => string | undefined
  onSelectSessionId: (id: string, runnerId?: string) => void
  onOpenBotChat: (chat: { sessionId: string; title: string; provider: string; cwd: string; runnerId?: string }) => void
}) {
  const isHosted = workbenchRuntime().transport?.handlesAllRequests === true
  const hasHubRunners = runners.length > 0 && !isHosted
  const onlineRunners = useMemo(() => runners.filter((r) => r.online), [runners])

  const [section, setSection] = useState<'attention' | 'bots'>('bots')
  const [hostRunnerId, setHostRunnerId] = useState<string>(defaultRunnerId)
  const [bots, setBots] = useState<BotSummary[]>([])
  const [botChats, setBotChats] = useState<Record<string, BotSessionRecord[]>>({})
  const [mirroredSessions, setMirroredSessions] = useState<Record<string, BotPeerSessionItem[]>>({})
  const [expandedBotId, setExpandedBotId] = useState<string | null>(null)
  const [botAttention, setBotAttention] = useState<BotAttentionItem[]>([])
  const [providers, setProviders] = useState<ProviderStatus[]>([])
  const [selectedProvider, setSelectedProvider] = useState<string>('')
  const [startingChatBotId, setStartingChatBotId] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [newDesc, setNewDesc] = useState('')
  const [revealedToken, setRevealedToken] = useState<{
    botId: string
    botName: string
    token: string
    url: string
  } | null>(null)
  const [copied, setCopied] = useState(false)

  const [editingBotId, setEditingBotId] = useState<string | null>(null)
  const [targetRunnerId, setTargetRunnerId] = useState<string>(defaultRunnerId)
  const [selectedSessions, setSelectedSessions] = useState<Set<string>>(new Set())
  const [selectedActions, setSelectedActions] = useState<Set<BotAction>>(new Set(['observe', 'read', 'send']))
  const [sessionFilter, setSessionFilter] = useState('')
  const [savingGrant, setSavingGrant] = useState(false)

  useEffect(() => {
    if (!hostRunnerId && defaultRunnerId) setHostRunnerId(defaultRunnerId)
    if (!targetRunnerId && defaultRunnerId) setTargetRunnerId(defaultRunnerId)
  }, [defaultRunnerId, hostRunnerId, targetRunnerId])

  const botApiScope = isHosted ? hostRunnerId || defaultRunnerId : ''
  const useHub = hasHubRunners
  const chatHostRunnerId = isHosted ? hostRunnerId || defaultRunnerId : defaultRunnerId

  useEffect(() => {
    const scope = chatHostRunnerId || ''
    void getRunnerApi(scope)
      .providers()
      .then((res) => {
        const available = res.data.filter((p) => p.available)
        setProviders(available)
        setSelectedProvider((prev) => prev || res.default || available[0]?.id || '')
      })
      .catch(() => {})
  }, [chatHostRunnerId])

  const refresh = useCallback(async () => {
    if (isHosted && !botApiScope) return
    setLoading(true)
    setError(null)
    try {
      const client = getRunnerApi(botApiScope)
      const [listRes, attentionRes] = await Promise.all([
        client.bots(useHub),
        client.botAttention(useHub).catch(() => ({ data: [] as BotAttentionItem[] })),
      ])
      setBots(listRes.data)
      setBotAttention(attentionRes.data)

      const chatEntries = await Promise.all(
        listRes.data.map(async (bot) => {
          const res = await client.botChats(bot.id, useHub).catch(() => ({ data: [] as BotSessionRecord[] }))
          return [bot.id, res.data] as const
        }),
      )
      setBotChats(Object.fromEntries(chatEntries))
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载 Bots 失败')
    } finally {
      setLoading(false)
    }
  }, [botApiScope, isHosted, useHub])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const loadMirroredSessions = useCallback(
    async (botId: string) => {
      try {
        const res = await getRunnerApi(botApiScope).botSessions(botId, { refresh: true }, useHub)
        setMirroredSessions((prev) => ({ ...prev, [botId]: res.data }))
      } catch {
        /* non-fatal */
      }
    },
    [botApiScope, useHub],
  )

  const mergedAttention = useMemo(() => {
    const map = new Map<string, BotAttentionItem>()
    for (const item of botAttention) map.set(item.id, item)

    for (const { approval, runnerId } of approvals) {
      const key = `approval:${runnerId}:${approval.requestId}`
      if (map.has(key)) continue
      const match = sessions.find((s) => s.id === approval.threadId && (s.runnerId ?? defaultRunnerId) === runnerId)
      map.set(key, {
        id: key,
        runnerId,
        runnerName: runnerName(runnerId) || runnerId,
        sessionId: approval.threadId,
        title: match?.title || approval.title || '待审批会话',
        provider: match?.provider,
        kind: approval.type === 'userInput' ? 'waiting_input' : 'approval',
        reason: approval.reason || approval.detail || '等待确认',
        updatedAt: match?.updatedAt ?? Date.now(),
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
  }, [approvals, botAttention, defaultRunnerId, runnerName, sessions])

  const buildMcpUrl = (pathValue: string) => {
    if (isHosted) return `http://127.0.0.1:5901${pathValue}`
    return `${window.location.origin}${pathValue}`
  }

  const handleCreateBot = async () => {
    if (!newName.trim()) return
    setError(null)
    try {
      const res = await getRunnerApi(botApiScope).createBot(
        { name: newName.trim(), ...(newDesc.trim() ? { description: newDesc.trim() } : {}) },
        useHub,
      )
      setBots((prev) => [res.bot, ...prev])
      setNewName('')
      setNewDesc('')
      setCreating(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建 Bot 失败')
    }
  }

  const handleStartBotChat = async (bot: BotSummary) => {
    if (!bot.enabled) {
      setError('请先启用该 Bot 再发起对话')
      return
    }
    setStartingChatBotId(bot.id)
    setError(null)
    try {
      const res = await getRunnerApi(botApiScope).startBotChat(
        bot.id,
        {
          runnerId: chatHostRunnerId || undefined,
          provider: selectedProvider || undefined,
        },
        useHub,
      )
      setBotChats((prev) => ({
        ...prev,
        [bot.id]: [res.botSession, ...(prev[bot.id] ?? []).filter((c) => c.sessionId !== res.botSession.sessionId)],
      }))
      onOpenBotChat({
        sessionId: res.session.id,
        title: res.session.title,
        provider: res.session.provider,
        cwd: res.session.cwd,
        runnerId: runners.length ? res.runnerId : undefined,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : '发起 Bot 对话失败')
    } finally {
      setStartingChatBotId(null)
    }
  }

  const handleDeleteBotChat = async (botId: string, sessionId: string) => {
    setError(null)
    try {
      await getRunnerApi(botApiScope).deleteBotChat(botId, sessionId, useHub)
      setBotChats((prev) => ({
        ...prev,
        [botId]: (prev[botId] ?? []).filter((c) => c.sessionId !== sessionId),
      }))
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除 Bot 对话失败')
    }
  }

  const handleToggleBot = async (bot: BotSummary) => {
    setError(null)
    try {
      const { bot: updated } = await getRunnerApi(botApiScope).updateBot(bot.id, { enabled: !bot.enabled }, useHub)
      setBots((prev) => prev.map((b) => (b.id === updated.id ? updated : b)))
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新 Bot 状态失败')
    }
  }

  const handleRotateToken = async (bot: BotSummary) => {
    setError(null)
    try {
      const res = await getRunnerApi(botApiScope).rotateBotToken(bot.id, useHub)
      setBots((prev) => prev.map((b) => (b.id === res.bot.id ? res.bot : b)))
      setRevealedToken({
        botId: res.bot.id,
        botName: res.bot.name,
        token: res.mcpToken,
        url: buildMcpUrl(res.mcpPath),
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : '轮换令牌失败')
    }
  }

  const handleDeleteBot = async (bot: BotSummary) => {
    setError(null)
    try {
      if (isHosted) {
        await Promise.allSettled(
          bot.targets.map((target) => getRunnerApi(target.targetRunnerId).revokeBotGrant(target.grantId)),
        )
      }
      await getRunnerApi(botApiScope).deleteBot(bot.id, useHub)
      setBots((prev) => prev.filter((b) => b.id !== bot.id))
      if (editingBotId === bot.id) setEditingBotId(null)
      if (revealedToken?.botId === bot.id) setRevealedToken(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除 Bot 失败')
    }
  }

  const openGrantEditor = (bot: BotSummary, preferredTarget?: string) => {
    const targetId = preferredTarget || bot.targets[0]?.targetRunnerId || defaultRunnerId
    setEditingBotId(bot.id)
    setTargetRunnerId(targetId)
    const existing = bot.targets.find((t) => t.targetRunnerId === targetId)
    setSelectedSessions(new Set(existing?.scope.sessions ?? []))
    setSelectedActions(new Set(existing?.actions ?? ['observe', 'read', 'send']))
    setSessionFilter('')
  }

  const targetSessions = useMemo(() => {
    const q = sessionFilter.trim().toLowerCase()
    return sessions
      .filter((s) => !s.archived && (s.runnerId ?? defaultRunnerId) === targetRunnerId)
      .filter((s) => !q || (s.title || '').toLowerCase().includes(q) || s.cwd.toLowerCase().includes(q))
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }, [defaultRunnerId, sessionFilter, sessions, targetRunnerId])

  const handleSaveGrant = async (bot: BotSummary) => {
    const actions = [...selectedActions]
    const sessionIds = [...selectedSessions]
    if (!targetRunnerId || !actions.length) {
      setError('请至少选择一项权限')
      return
    }
    setSavingGrant(true)
    setError(null)
    try {
      const existing = bot.targets.find((t) => t.targetRunnerId === targetRunnerId)
      if (isHosted && targetRunnerId !== botApiScope) {
        const issued = await getRunnerApi(targetRunnerId).issueBotGrant({
          ...(existing ? { grantId: existing.grantId } : {}),
          botId: bot.id,
          botName: bot.name,
          botRunnerId: botApiScope,
          targetRunnerId,
          scope: { sessions: sessionIds },
          actions,
        })
        const { bot: updated } = await getRunnerApi(botApiScope).bindBotTarget(
          bot.id,
          {
            grantId: issued.grant.grantId,
            targetRunnerId,
            targetRunnerName: runnerName(targetRunnerId),
            grantToken: issued.token,
            scope: issued.grant.scope,
            actions: issued.grant.actions,
          },
          false,
        )
        setBots((prev) => prev.map((b) => (b.id === updated.id ? updated : b)))
      } else {
        const { bot: updated } = await getRunnerApi(botApiScope).bindBotTarget(
          bot.id,
          {
            ...(existing ? { grantId: existing.grantId } : {}),
            targetRunnerId,
            targetRunnerName: runnerName(targetRunnerId),
            scope: { sessions: sessionIds },
            actions,
          },
          useHub,
        )
        setBots((prev) => prev.map((b) => (b.id === updated.id ? updated : b)))
      }
      setEditingBotId(null)
      void refresh()
      if (expandedBotId === bot.id) void loadMirroredSessions(bot.id)
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存授权失败')
    } finally {
      setSavingGrant(false)
    }
  }

  const handleRevokeTarget = async (bot: BotSummary, grantId: string, targetId: string) => {
    setError(null)
    try {
      if (isHosted && targetId !== botApiScope) {
        await getRunnerApi(targetId)
          .revokeBotGrant(grantId)
          .catch(() => {})
      }
      const { bot: updated } = await getRunnerApi(botApiScope).removeBotTarget(bot.id, grantId, useHub)
      setBots((prev) => prev.map((b) => (b.id === updated.id ? updated : b)))
      void refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : '撤销授权失败')
    }
  }

  const copyMcpConfig = async () => {
    if (!revealedToken) return
    const snippet = JSON.stringify(
      {
        mcpServers: {
          [`aiveos-${revealedToken.botName.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'bot'}`]: {
            type: 'http',
            url: revealedToken.url,
            headers: {
              Authorization: `Bearer ${revealedToken.token}`,
            },
          },
        },
      },
      null,
      2,
    )
    await navigator.clipboard?.writeText(snippet).catch(() => {})
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-2.5 py-2">
        <button
          type="button"
          onClick={() => setSection('attention')}
          className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
            section === 'attention' ? 'bg-primary/12 text-primary' : 'text-muted-foreground hover:bg-secondary'
          }`}
        >
          待我处理
          {mergedAttention.length > 0 && (
            <span className="rounded-full bg-warning/20 px-1.5 text-[10px] text-warning">{mergedAttention.length}</span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setSection('bots')}
          className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
            section === 'bots' ? 'bg-primary/12 text-primary' : 'text-muted-foreground hover:bg-secondary'
          }`}
        >
          Bots ({bots.length})
        </button>
        <button
          type="button"
          title="刷新"
          onClick={() => void refresh()}
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
        >
          <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {isHosted && runners.length > 0 && (
        <div className="flex shrink-0 items-center gap-2 border-b border-border/70 px-3 py-1.5 text-[11px]">
          <span className="shrink-0 text-muted-foreground">Bot 宿主</span>
          <select
            aria-label="Bot 宿主执行机"
            value={hostRunnerId}
            onChange={(e) => setHostRunnerId(e.target.value)}
            className="min-w-0 flex-1 rounded border border-border bg-background px-1.5 py-0.5 text-[11px] text-foreground"
          >
            {runners.map((runner) => (
              <option key={runner.id} value={runner.id}>
                {runner.name}
                {runner.online ? '' : ' (离线)'}
              </option>
            ))}
          </select>
        </div>
      )}

      {error && (
        <div className="mx-2.5 mt-2 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive">
          {error}
        </div>
      )}

      <div className="scroll-y min-h-0 flex-1 space-y-2.5 p-2.5">
        {section === 'attention' ? (
          mergedAttention.length === 0 ? (
            <div className="rounded-lg border border-border/60 bg-background/40 px-3 py-4 text-center text-xs text-muted-foreground">
              当前没有待审批、异常或待验收的会话。
            </div>
          ) : (
            <ul className="space-y-2">
              {mergedAttention.map((item) => {
                const style = KIND_STYLE[item.kind]
                const clickable = Boolean(item.sessionId)
                return (
                  <li key={item.id} className="rounded-lg border border-border/70 bg-card/60">
                    <button
                      type="button"
                      disabled={!clickable}
                      onClick={() => item.sessionId && onSelectSessionId(item.sessionId, item.runnerId)}
                      className="block w-full rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-secondary/70 disabled:cursor-default disabled:hover:bg-transparent"
                    >
                      <div className="flex items-center gap-1.5">
                        <span className={`rounded border px-1 py-0.5 text-[10px] font-medium ${style.badge}`}>
                          {style.label}
                        </span>
                        {item.provider ? (
                          <ProviderIcon provider={item.provider} />
                        ) : item.kind === 'offline' ? (
                          <WifiOff className="size-3 text-muted-foreground" />
                        ) : (
                          <AlertTriangle className="size-3 text-warning" />
                        )}
                        <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                          {item.title}
                        </span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-[11px] text-muted-foreground">{item.reason}</p>
                      <div className="mt-1 flex items-center justify-between text-[10px] text-muted-foreground">
                        <span className="truncate">{item.runnerName || item.runnerId}</span>
                        {item.botName && <span className="truncate">via {item.botName}</span>}
                      </div>
                    </button>
                  </li>
                )
              })}
            </ul>
          )
        ) : (
          <>
            <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
              <span className="flex items-center gap-1 truncate">
                <ShieldCheck className="size-3.5 text-primary" />
                会话级隔离 · 普通会话零权限
              </span>
              <button
                type="button"
                onClick={() => setCreating((v) => !v)}
                className="flex shrink-0 items-center gap-1 rounded-md bg-primary/12 px-2 py-1 text-[11px] font-medium text-primary hover:bg-primary/20"
              >
                <Plus className="size-3" />
                新建 Bot
              </button>
            </div>

            {providers.length > 1 && (
              <div className="flex items-center gap-2 text-[11px]">
                <span className="shrink-0 text-muted-foreground">对话引擎</span>
                <select
                  aria-label="Bot 对话引擎"
                  value={selectedProvider}
                  onChange={(e) => setSelectedProvider(e.target.value)}
                  className="min-w-0 flex-1 rounded border border-border bg-background px-1.5 py-0.5 text-[11px] text-foreground"
                >
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.displayName}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {creating && (
              <div className="space-y-2 rounded-lg border border-border bg-card/80 p-2.5">
                <input
                  type="text"
                  placeholder="Bot 名称（如：总助理）"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  className="w-full rounded border border-border bg-background px-2 py-1 text-xs"
                />
                <input
                  type="text"
                  placeholder="用途说明（可选）"
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  className="w-full rounded border border-border bg-background px-2 py-1 text-xs"
                />
                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setCreating(false)}
                    className="rounded px-2 py-1 text-[11px] text-muted-foreground hover:bg-secondary"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCreateBot()}
                    disabled={!newName.trim()}
                    className="rounded bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground disabled:opacity-45"
                  >
                    创建
                  </button>
                </div>
              </div>
            )}

            {revealedToken && (
              <div className="space-y-1.5 rounded-lg border border-primary/40 bg-primary/8 p-2.5 text-[11px]">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-foreground">外部 MCP 令牌（仅展示一次）</span>
                  <button
                    type="button"
                    onClick={() => void copyMcpConfig()}
                    className="flex items-center gap-1 rounded bg-primary/15 px-1.5 py-0.5 text-[10px] text-primary hover:bg-primary/25"
                  >
                    {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
                    {copied ? '已复制' : '复制 JSON'}
                  </button>
                </div>
                <p className="truncate font-mono text-[10px] text-muted-foreground">{revealedToken.url}</p>
                <p className="break-all rounded bg-background/80 px-1.5 py-1 font-mono text-[10px] text-foreground">
                  {revealedToken.token}
                </p>
                <button
                  type="button"
                  onClick={() => setRevealedToken(null)}
                  className="text-[10px] text-muted-foreground underline"
                >
                  收起
                </button>
              </div>
            )}

            {bots.length === 0 ? (
              <div className="rounded-lg border border-border/60 bg-background/40 px-3 py-4 text-center text-xs text-muted-foreground">
                暂无 Bot。创建后勾选授权会话，点击「开始对话」即可在隔离工作区直接指挥它跨机总结与发消息。
              </div>
            ) : (
              <div className="space-y-2.5">
                {bots.map((bot) => {
                  const chats = botChats[bot.id] ?? []
                  const expanded = expandedBotId === bot.id
                  const watched = mirroredSessions[bot.id] ?? []
                  return (
                    <div key={bot.id} className="space-y-2 rounded-lg border border-border/70 bg-card/60 p-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span
                              title={bot.enabled ? '已启用' : '已停用'}
                              className={`size-2 shrink-0 rounded-full ${bot.enabled ? 'bg-success' : 'bg-muted-foreground/50'}`}
                            />
                            <Bot className="size-3.5 shrink-0 text-primary" />
                            <span className="truncate text-xs font-medium text-foreground">{bot.name}</span>
                          </div>
                          {bot.description && (
                            <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{bot.description}</p>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => void handleToggleBot(bot)}
                            title={bot.enabled ? '点击停用' : '点击启用'}
                            className={`rounded px-1.5 py-0.5 text-[10px] ${
                              bot.enabled
                                ? 'bg-secondary text-muted-foreground hover:text-foreground'
                                : 'bg-success/15 text-success hover:bg-success/25'
                            }`}
                          >
                            {bot.enabled ? '停用' : '启用'}
                          </button>
                          <button
                            type="button"
                            title="生成外部 MCP 令牌（高级）"
                            onClick={() => void handleRotateToken(bot)}
                            className="rounded p-1 text-muted-foreground hover:bg-secondary hover:text-foreground"
                          >
                            <KeyRound className="size-3" />
                          </button>
                          <button
                            type="button"
                            title="删除 Bot"
                            onClick={() => void handleDeleteBot(bot)}
                            className="rounded p-1 text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
                          >
                            <Trash2 className="size-3" />
                          </button>
                        </div>
                      </div>

                      {/* Primary Action: Launch isolated Bot Chat */}
                      <button
                        type="button"
                        disabled={!bot.enabled || startingChatBotId === bot.id}
                        onClick={() => void handleStartBotChat(bot)}
                        className="flex w-full items-center justify-center gap-1.5 rounded-md bg-primary px-2.5 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-95 disabled:opacity-45"
                      >
                        <MessageSquarePlus className="size-3.5" />
                        {startingChatBotId === bot.id ? '正在启动隔离会话…' : '新建隔离对话'}
                      </button>

                      {/* Dedicated isolated chats belonging ONLY to this Bot */}
                      {chats.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[10px] font-medium text-muted-foreground">
                            专属对话（与普通会话隔离）
                          </div>
                          {chats.map((chat) => (
                            <div
                              key={chat.sessionId}
                              className="flex items-center gap-1 rounded border border-border/60 bg-background/60 px-2 py-1 text-[11px]"
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  onOpenBotChat({
                                    sessionId: chat.sessionId,
                                    title: chat.title,
                                    provider: chat.provider,
                                    cwd: chat.cwd,
                                    runnerId: runners.length ? chat.runnerId : undefined,
                                  })
                                }
                                className="flex min-w-0 flex-1 items-center gap-1.5 text-left hover:text-primary"
                              >
                                <ProviderIcon provider={chat.provider} />
                                <span className="min-w-0 flex-1 truncate">{chat.title}</span>
                              </button>
                              <button
                                type="button"
                                title="删除该 Bot 对话"
                                onClick={() => void handleDeleteBotChat(bot.id, chat.sessionId)}
                                className="rounded p-0.5 text-muted-foreground hover:text-destructive"
                              >
                                <Trash2 className="size-3" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Authorized target Runners & sessions */}
                      <div className="space-y-1">
                        {bot.targets.map((target) => (
                          <div
                            key={target.grantId}
                            className="flex items-center justify-between gap-1 rounded border border-border/60 bg-background/50 px-2 py-1 text-[10px]"
                          >
                            <div className="min-w-0">
                              <span className="font-medium text-foreground">
                                {target.targetRunnerName || runnerName(target.targetRunnerId) || target.targetRunnerId}
                              </span>
                              <span className="ml-1.5 text-muted-foreground">
                                {target.scope.sessions.length} 会话 ·{' '}
                                {target.actions.map((action) => ACTION_LABEL_MAP[action] ?? action).join('/')}
                              </span>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => openGrantEditor(bot, target.targetRunnerId)}
                                className="text-primary hover:underline"
                              >
                                编辑
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleRevokeTarget(bot, target.grantId, target.targetRunnerId)}
                                className="text-destructive hover:underline"
                              >
                                撤销
                              </button>
                            </div>
                          </div>
                        ))}

                        {bot.targets.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              if (expanded) setExpandedBotId(null)
                              else {
                                setExpandedBotId(bot.id)
                                void loadMirroredSessions(bot.id)
                              }
                            }}
                            className="flex w-full items-center gap-1 px-1 py-0.5 text-[10px] text-muted-foreground hover:text-foreground"
                          >
                            {expanded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
                            查看已授权会话实时状态
                          </button>
                        )}

                        {expanded && (
                          <div className="space-y-1 rounded border border-border/50 bg-background/40 p-1.5">
                            {watched.length === 0 ? (
                              <p className="text-[10px] text-muted-foreground">暂无在线已授权会话。</p>
                            ) : (
                              watched.map((item) => {
                                const st = PEER_STATUS_LABEL[item.status] ?? PEER_STATUS_LABEL.idle
                                return (
                                  <button
                                    type="button"
                                    key={`${item.runnerId}:${item.sessionId}`}
                                    onClick={() => onSelectSessionId(item.sessionId, item.runnerId)}
                                    className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-[10px] hover:bg-secondary/70"
                                  >
                                    <span className={`size-1.5 shrink-0 rounded-full ${st.dot}`} />
                                    <span className="min-w-0 flex-1 truncate text-foreground">{item.title}</span>
                                    <span className="shrink-0 text-muted-foreground">{st.label}</span>
                                  </button>
                                )
                              })
                            )}
                          </div>
                        )}

                        <button
                          type="button"
                          onClick={() => openGrantEditor(bot)}
                          className="w-full rounded border border-dashed border-border py-1 text-[11px] text-muted-foreground hover:border-primary/50 hover:text-foreground"
                        >
                          + 授权执行机与会话
                        </button>
                      </div>

                      {editingBotId === bot.id && (
                        <div className="space-y-2 rounded-md border border-primary/30 bg-background/80 p-2 text-[11px]">
                          <div className="flex items-center gap-1.5">
                            <span className="shrink-0 text-muted-foreground">目标机器</span>
                            <select
                              value={targetRunnerId}
                              onChange={(e) => {
                                const nextRunner = e.target.value
                                setTargetRunnerId(nextRunner)
                                const existing = bot.targets.find((t) => t.targetRunnerId === nextRunner)
                                setSelectedSessions(new Set(existing?.scope.sessions ?? []))
                                setSelectedActions(new Set(existing?.actions ?? ['observe', 'read', 'send']))
                              }}
                              className="min-w-0 flex-1 rounded border border-border bg-background px-1.5 py-0.5 text-[11px]"
                            >
                              {(runners.length ? runners : [{ id: defaultRunnerId, name: '本机', online: true }]).map(
                                (runner) => (
                                  <option key={runner.id} value={runner.id}>
                                    {runner.name}
                                    {runner.online ? '' : ' (离线)'}
                                  </option>
                                ),
                              )}
                            </select>
                          </div>

                          <div className="flex flex-wrap gap-1.5">
                            {ACTION_LABELS.map((item) => {
                              const checked = selectedActions.has(item.id)
                              return (
                                <label
                                  key={item.id}
                                  title={item.tip}
                                  className="flex cursor-pointer items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px]"
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() =>
                                      setSelectedActions((prev) => {
                                        const next = new Set(prev)
                                        if (next.has(item.id)) next.delete(item.id)
                                        else next.add(item.id)
                                        return next
                                      })
                                    }
                                  />
                                  {item.label}
                                </label>
                              )
                            })}
                          </div>

                          <input
                            type="text"
                            placeholder="筛选该机器会话…"
                            value={sessionFilter}
                            onChange={(e) => setSessionFilter(e.target.value)}
                            className="w-full rounded border border-border bg-background px-2 py-1 text-[11px]"
                          />

                          <div className="max-h-36 space-y-1 overflow-y-auto pr-1">
                            {targetSessions.length === 0 ? (
                              <p className="py-1 text-[10px] text-muted-foreground">
                                {onlineRunners.length === 0 && runners.length > 0 ? '目标执行机离线' : '暂无可选会话'}
                              </p>
                            ) : (
                              targetSessions.map((session) => {
                                const checked = selectedSessions.has(session.id)
                                return (
                                  <label
                                    key={session.id}
                                    className="flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 hover:bg-secondary/60"
                                  >
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() =>
                                        setSelectedSessions((prev) => {
                                          const next = new Set(prev)
                                          if (next.has(session.id)) next.delete(session.id)
                                          else next.add(session.id)
                                          return next
                                        })
                                      }
                                    />
                                    <ProviderIcon provider={session.provider} />
                                    <span className="min-w-0 flex-1 truncate text-[11px]">
                                      {session.title || '未命名会话'}
                                    </span>
                                  </label>
                                )
                              })
                            )}
                          </div>

                          <div className="flex items-center justify-between pt-1">
                            <span className="text-[10px] text-muted-foreground">
                              已选 {selectedSessions.size} 个会话
                            </span>
                            <div className="flex gap-1.5">
                              <button
                                type="button"
                                onClick={() => setEditingBotId(null)}
                                className="rounded px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-secondary"
                              >
                                取消
                              </button>
                              <button
                                type="button"
                                disabled={savingGrant}
                                onClick={() => void handleSaveGrant(bot)}
                                className="rounded bg-primary px-2 py-0.5 text-[11px] font-medium text-primary-foreground disabled:opacity-45"
                              >
                                {savingGrant ? '保存中…' : '保存授权'}
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
