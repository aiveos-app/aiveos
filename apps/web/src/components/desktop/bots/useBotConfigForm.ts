import { useCallback, useMemo, useState } from 'react'
import type { BotSummary, RunnerInfo } from '@aiveos/protocol'
import { getRunnerApi } from '../../../lib/api'
import type { WorkbenchSession } from '../../../lib/workbenchRunners'
import { DEFAULT_BOT_ICON, randomBotIcon } from '../../BotIcon'
import { ALL_RUNNERS_FILTER, DAY_MS, type PermissionTier, tierFromActions } from './botSidebarUtils'
import type { useBotsSidebarData } from './useBotsSidebarData'

export function useBotConfigForm({
  data,
  runners,
  defaultRunnerId,
  sessions,
  runnerName,
  onSyncBotTab,
}: {
  data: ReturnType<typeof useBotsSidebarData>
  runners: RunnerInfo[]
  defaultRunnerId: string
  sessions: WorkbenchSession[]
  runnerName: (id?: string) => string | undefined
  onSyncBotTab?: (chat: { sessionId: string; title: string; icon?: string; runnerId?: string }) => void
}) {
  const [dialogMode, setDialogMode] = useState<'closed' | 'create' | 'edit'>('closed')
  const [editingBotId, setEditingBotId] = useState<string | null>(null)
  const [formName, setFormName] = useState('')
  const [formDesc, setFormDesc] = useState('')
  const [formIcon, setFormIcon] = useState(DEFAULT_BOT_ICON)
  const [formProvider, setFormProvider] = useState('')
  const [formRunnerFilter, setFormRunnerFilter] = useState<string>(defaultRunnerId)
  const [formTier, setFormTier] = useState<PermissionTier>('read')
  const [formAllowCreate, setFormAllowCreate] = useState(false)
  const [formGrantTtlDays, setFormGrantTtlDays] = useState<number | null>(30)
  const [formGrantTtlDirty, setFormGrantTtlDirty] = useState(false)
  const [externalTokenTtlDays, setExternalTokenTtlDays] = useState<number>(7)
  const [formSessionsByRunner, setFormSessionsByRunner] = useState<Record<string, Set<string>>>({})
  const [formProjectsByRunner, setFormProjectsByRunner] = useState<Record<string, Set<string>>>({})
  const [activeRecentDays, setActiveRecentDays] = useState<number | null>(null)
  const [sessionFilter, setSessionFilter] = useState('')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [revoking, setRevoking] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [revealedToken, setRevealedToken] = useState<{
    token: string
    url: string
    expiresAt?: number
    graceUntil?: number
  } | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  const editingBot = useMemo(
    () => (editingBotId ? (data.bots.find((b) => b.id === editingBotId) ?? null) : null),
    [data.bots, editingBotId],
  )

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
    setFormProvider(data.providers[0]?.id ?? '')
    setFormRunnerFilter(runnerOptions.length > 1 ? ALL_RUNNERS_FILTER : defaultRunnerId)
    setFormSessionsByRunner({})
    setFormProjectsByRunner({})
    setFormTier('read')
    setFormAllowCreate(false)
    setFormGrantTtlDays(30)
    setFormGrantTtlDirty(true)
    setExternalTokenTtlDays(7)
    setActiveRecentDays(null)
    setSessionFilter('')
    setAdvancedOpen(false)
    setConfirmDelete(false)
    setRevealedToken(null)
    data.setError(null)
  }

  const openEditDialog = (bot: BotSummary, opts?: { openDelete?: boolean }) => {
    setDialogMode('edit')
    setEditingBotId(bot.id)
    setFormName(bot.name)
    setFormDesc(bot.description ?? '')
    setFormIcon(bot.icon || DEFAULT_BOT_ICON)
    setFormProvider(data.botChats[bot.id]?.[0]?.provider ?? data.providers[0]?.id ?? '')
    const initialMap: Record<string, Set<string>> = {}
    const initialProjects: Record<string, Set<string>> = {}
    for (const target of bot.targets) {
      initialMap[target.targetRunnerId] = new Set(target.scope.sessions)
      if (target.scope.projects?.length) {
        initialProjects[target.targetRunnerId] = new Set(target.scope.projects)
      }
    }
    setFormSessionsByRunner(initialMap)
    setFormProjectsByRunner(initialProjects)
    setFormRunnerFilter(
      runnerOptions.length > 1 ? ALL_RUNNERS_FILTER : bot.targets[0]?.targetRunnerId || defaultRunnerId,
    )
    setFormTier(tierFromActions(bot.targets.flatMap((t) => t.actions)))
    setFormAllowCreate(bot.targets.some((t) => t.actions.includes('create') || Boolean(t.scope.projects?.length)))
    const existingExpiry = bot.targets.find((t) => t.expiresAt)?.expiresAt
    if (existingExpiry) {
      const remainingDays = Math.max(1, Math.round((existingExpiry - Date.now()) / DAY_MS))
      setFormGrantTtlDays(remainingDays <= 2 ? 1 : remainingDays <= 10 ? 7 : remainingDays <= 45 ? 30 : 90)
    } else {
      setFormGrantTtlDays(null)
    }
    setFormGrantTtlDirty(false)
    setExternalTokenTtlDays(7)
    setActiveRecentDays(null)
    setSessionFilter('')
    setAdvancedOpen(Boolean(opts?.openDelete))
    setConfirmDelete(Boolean(opts?.openDelete))
    setRevealedToken(null)
    data.setError(null)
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
    applySessionsToCurrentScope(runnerTargetSessions.filter((s) => s.updatedAt >= cutoff))
    setActiveRecentDays(days)
  }

  const toggleSession = (rId: string, sessionId: string) => {
    setActiveRecentDays(null)
    setFormSessionsByRunner((prev) => {
      const nextSet = new Set(prev[rId] ?? [])
      if (nextSet.has(sessionId)) nextSet.delete(sessionId)
      else nextSet.add(sessionId)
      return { ...prev, [rId]: nextSet }
    })
  }

  const availableProjects = useMemo(() => {
    const seen = new Map<string, { runnerId: string; cwd: string }>()
    for (const s of sessions) {
      if (s.archived || !s.cwd) continue
      const rId = sessionRunnerId(s)
      const key = `${rId}\0${s.cwd}`
      if (!seen.has(key)) seen.set(key, { runnerId: rId, cwd: s.cwd })
    }
    for (const [rId, set] of Object.entries(formProjectsByRunner)) {
      for (const cwd of set) {
        const key = `${rId}\0${cwd}`
        if (!seen.has(key)) seen.set(key, { runnerId: rId, cwd })
      }
    }
    return [...seen.values()].sort((a, b) => a.cwd.localeCompare(b.cwd))
  }, [formProjectsByRunner, sessionRunnerId, sessions])

  const handleAllowCreateChange = (enabled: boolean) => {
    setFormAllowCreate(enabled)
    if (!enabled) return
    const alreadyHas = Object.values(formProjectsByRunner).some((set) => set.size > 0)
    if (alreadyHas) return
    // Seed with the unique project directories of currently checked sessions for 1-click ergonomics.
    const seeded: Record<string, Set<string>> = {}
    for (const s of sessions) {
      if (!s.cwd) continue
      const rId = sessionRunnerId(s)
      if (!formSessionsByRunner[rId]?.has(s.id)) continue
      if (!seeded[rId]) seeded[rId] = new Set()
      seeded[rId].add(s.cwd)
    }
    if (Object.keys(seeded).length > 0) setFormProjectsByRunner(seeded)
  }

  const toggleProject = (rId: string, cwd: string) => {
    setFormProjectsByRunner((prev) => {
      const nextSet = new Set(prev[rId] ?? [])
      if (nextSet.has(cwd)) nextSet.delete(cwd)
      else nextSet.add(cwd)
      return { ...prev, [rId]: nextSet }
    })
  }

  const addCustomProject = (rId: string, cwd: string) => {
    const trimmed = cwd.trim()
    if (!trimmed) return
    setFormProjectsByRunner((prev) => {
      const nextSet = new Set(prev[rId] ?? [])
      nextSet.add(trimmed)
      return { ...prev, [rId]: nextSet }
    })
  }

  const handleSaveDialog = async () => {
    const trimmedName = formName.trim()
    if (!trimmedName) {
      data.setError('请填写 Bot 名称')
      return
    }
    setSaving(true)
    data.setError(null)
    try {
      const normalizedIcon = formIcon.trim() || DEFAULT_BOT_ICON
      const existingTargetExpiry = editingBot?.targets.find((t) => t.expiresAt)?.expiresAt
      const formGrantExpiresAt =
        formGrantTtlDays === null
          ? undefined
          : formGrantTtlDirty || !existingTargetExpiry
            ? Date.now() + formGrantTtlDays * DAY_MS
            : existingTargetExpiry
      const grantOptions = {
        formName: trimmedName,
        formTier,
        formAllowCreate,
        formRunnerFilter,
        formSessionsByRunner,
        formProjectsByRunner,
        formGrantExpiresAt,
      }
      if (dialogMode === 'create') {
        const created = await getRunnerApi(data.botApiScope).createBot(
          {
            name: trimmedName,
            icon: normalizedIcon,
            ...(formDesc.trim() ? { description: formDesc.trim() } : {}),
          },
          data.useHub,
        )
        const updatedBot = await data.bindOrRevokeGrant(created.bot, grantOptions)
        data.setBots((prev) => [updatedBot, ...prev])
        closeDialog()
        await data.openOrCreateBotSession(updatedBot, formProvider || undefined, openEditDialog)
        return
      }

      if (editingBot) {
        let updatedBot = editingBot
        if (
          trimmedName !== editingBot.name ||
          formDesc.trim() !== (editingBot.description ?? '') ||
          normalizedIcon !== (editingBot.icon || DEFAULT_BOT_ICON)
        ) {
          const res = await getRunnerApi(data.botApiScope).updateBot(
            editingBot.id,
            { name: trimmedName, description: formDesc.trim(), icon: normalizedIcon },
            data.useHub,
          )
          updatedBot = res.bot
        }
        updatedBot = await data.bindOrRevokeGrant(updatedBot, grantOptions)
        data.setBots((prev) => prev.map((b) => (b.id === updatedBot.id ? updatedBot : b)))
        if (trimmedName !== editingBot.name) {
          await Promise.allSettled(
            (data.botChats[updatedBot.id] ?? []).map((chat) =>
              getRunnerApi(chat.runnerId || data.botApiScope).renameSession(chat.sessionId, updatedBot.name),
            ),
          )
        }
        if (onSyncBotTab) {
          for (const chat of data.botChats[updatedBot.id] ?? []) {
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
      data.setError(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  const handleResetBotConversation = async (targetBot = editingBot) => {
    if (!targetBot) return
    setResetting(true)
    data.setError(null)
    try {
      await data.resetBotConversation(
        targetBot,
        editingBot?.id === targetBot.id ? formProvider || undefined : undefined,
      )
      if (editingBot?.id === targetBot.id) closeDialog()
    } catch (err) {
      data.setError(err instanceof Error ? err.message : '重置对话失败')
    } finally {
      setResetting(false)
    }
  }

  const handleRotateToken = async (opts?: { immediate?: boolean }) => {
    if (!editingBot) return
    const next = await data.rotateBotToken(editingBot, {
      ttlMs: externalTokenTtlDays * DAY_MS,
      graceMs: opts?.immediate ? 0 : 10 * 60_000,
    })
    if (next) setRevealedToken(next)
  }

  const handleRevokeToken = async (revokeSessionTokens = false) => {
    if (!editingBot) return
    setRevoking(true)
    try {
      const res = await data.revokeBotToken(editingBot, { revokeSessionTokens })
      if (res) setRevealedToken(null)
    } finally {
      setRevoking(false)
    }
  }

  const handleDeleteBot = async () => {
    if (!editingBot) return
    if (await data.deleteBot(editingBot)) closeDialog()
  }

  const copyText = async (key: string, value: string) => {
    await navigator.clipboard.writeText(value).catch(() => {})
    setCopiedKey(key)
    setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1500)
  }

  return {
    dialogMode,
    editingBot,
    formName,
    setFormName,
    formDesc,
    setFormDesc,
    formIcon,
    setFormIcon,
    formProvider,
    setFormProvider,
    formRunnerFilter,
    setFormRunnerFilter,
    formTier,
    setFormTier,
    formAllowCreate,
    handleAllowCreateChange,
    formGrantTtlDays,
    setFormGrantTtlDays: (days: number | null) => {
      setFormGrantTtlDays(days)
      setFormGrantTtlDirty(true)
    },
    externalTokenTtlDays,
    setExternalTokenTtlDays,
    formSessionsByRunner,
    formProjectsByRunner,
    availableProjects,
    toggleProject,
    addCustomProject,
    activeRecentDays,
    setActiveRecentDays,
    sessionFilter,
    setSessionFilter,
    advancedOpen,
    setAdvancedOpen,
    saving,
    resetting,
    revoking,
    confirmDelete,
    setConfirmDelete,
    revealedToken,
    copiedKey,
    runnerOptions,
    sessionRunnerId,
    targetSessions,
    totalSelectedSessions,
    selectedRunnerCount,
    openCreateDialog,
    openEditDialog,
    closeDialog,
    applySessionsToCurrentScope,
    selectRecentSessions,
    toggleSession,
    handleSaveDialog,
    handleResetBotConversation,
    handleRotateToken,
    handleRevokeToken,
    handleDeleteBot,
    copyText,
  }
}
