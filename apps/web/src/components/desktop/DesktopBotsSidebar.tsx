import { useCallback, useEffect, useRef, useState } from 'react'
import { Bot, BrainCircuit, CheckCheck, Plus, RefreshCw, X } from 'lucide-react'
import { sessionStatusKey } from '../../lib/sessionStatus'
import { SessionListSkeleton } from '../LoadingStates'
import { BotAttentionBanner } from './bots/BotAttentionBanner'
import { BotConfigDialog } from './bots/BotConfigDialog'
import { BotListRow } from './bots/BotListRow'
import type { DesktopBotsSidebarProps } from './bots/botSidebarUtils'
import { useBotConfigForm } from './bots/useBotConfigForm'
import { useBotsSidebarData } from './bots/useBotsSidebarData'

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
}: DesktopBotsSidebarProps) {
  const data = useBotsSidebarData({
    visible,
    runners,
    defaultRunnerId,
    sessions,
    approvals,
    runnerName,
    onOpenBotChat,
    onSyncBotTab,
    onCloseBotTab,
  })
  const form = useBotConfigForm({ data, runners, defaultRunnerId, sessions, runnerName, onSyncBotTab })

  const [attentionOpen, setAttentionOpen] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map())
  const revealAnimation = useRef<Animation | null>(null)
  const lastRevealedSeq = useRef<number>(0)

  const registerRowRef = useCallback((botId: string, element: HTMLDivElement | null) => {
    if (element) rowRefs.current.set(botId, element)
    else rowRefs.current.delete(botId)
  }, [])

  // Reveal & flash a Bot row when triggered from a Bot tab's "在左侧定位 Bot"
  useEffect(() => {
    if (!revealTarget || revealTarget.seq === lastRevealedSeq.current) return
    const targetBot = data.bots.find((bot) =>
      (data.botChats[bot.id] ?? []).some((c) => c.sessionId === revealTarget.threadId),
    )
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
  }, [data.botChats, data.bots, revealTarget])

  useEffect(() => () => revealAnimation.current?.cancel(), [])

  return (
    <div className="flex h-full flex-col overflow-hidden bg-background text-foreground">
      {/* Compact top toolbar */}
      <div
        className={`flex items-center justify-between gap-2 border-b border-border/70 ${mobile ? 'px-4 py-2' : 'px-3 py-2'}`}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          {data.isHosted && runners.length > 1 ? (
            <select
              aria-label="Bot 宿主机"
              value={data.hostRunnerId}
              onChange={(e) => data.setHostRunnerId(e.target.value)}
              className={
                mobile
                  ? 'h-8 max-w-[160px] truncate rounded-full border border-border/80 bg-secondary/55 px-3 text-[12.5px] font-medium text-foreground'
                  : 'max-w-[130px] truncate rounded border border-border bg-secondary/40 px-1.5 py-0.5 text-[11px] text-foreground'
              }
            >
              {runners.map((runner) => (
                <option key={runner.id} value={runner.id}>
                  {runner.name}
                  {runner.online ? '' : ' (离线)'}
                </option>
              ))}
            </select>
          ) : (
            <span
              className={mobile ? 'text-[13px] font-medium text-muted-foreground' : 'text-[11px] text-muted-foreground'}
            >
              {data.bots.length ? `${data.bots.length} 个助理` : '跨会话助理'}
            </span>
          )}
        </div>
        <div className={`flex shrink-0 items-center ${mobile ? 'gap-1.5' : 'gap-1'}`}>
          {data.hasUnreadBotChats && (
            <button
              type="button"
              title="全部标为已读"
              aria-label="全部标为已读"
              onClick={data.markAllBotsRead}
              className={
                mobile
                  ? 'grid size-9 place-items-center rounded-xl text-primary transition-colors active:bg-secondary'
                  : 'rounded-md p-1 text-primary transition-colors hover:bg-secondary'
              }
            >
              <CheckCheck className={mobile ? 'size-[17px]' : 'size-3.5'} />
            </button>
          )}
          <button
            type="button"
            title="刷新"
            aria-label="刷新"
            onClick={() => void data.refresh()}
            className={
              mobile
                ? 'grid size-9 place-items-center rounded-xl text-muted-foreground transition-colors hover:text-foreground active:bg-secondary'
                : 'rounded-md p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground'
            }
          >
            <RefreshCw className={`${mobile ? 'size-[17px]' : 'size-3.5'} ${data.loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={form.openCreateDialog}
            className={
              mobile
                ? 'inline-flex h-8.5 shrink-0 items-center gap-1.5 rounded-full border border-white/12 bg-secondary/85 px-3 text-[13px] font-medium whitespace-nowrap text-foreground transition-[background-color,transform] active:scale-95 active:bg-raised'
                : 'flex shrink-0 items-center gap-1 rounded-md bg-secondary/70 px-2 py-1 text-[11px] font-medium whitespace-nowrap text-foreground transition-colors hover:bg-secondary'
            }
          >
            <Plus className={mobile ? 'size-4' : 'size-3.5'} strokeWidth={mobile ? 2.2 : 2} />
            <span>新建</span>
          </button>
        </div>
      </div>

      {data.error && form.dialogMode === 'closed' && (
        <div className="mx-2.5 mt-2 flex items-start justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive">
          <span className="min-w-0 break-words">{data.error}</span>
          <button type="button" onClick={() => data.setError(null)} className="shrink-0 opacity-70 hover:opacity-100">
            <X className="size-3" />
          </button>
        </div>
      )}

      <BotAttentionBanner
        items={data.attentionItems}
        open={attentionOpen}
        onToggle={() => setAttentionOpen((v) => !v)}
        onSelectItem={(item) => {
          if (!item.sessionId) return
          const matchedBotChat = data.botChatLookup.get(sessionStatusKey(item.runnerId, item.sessionId))
          if (matchedBotChat) {
            void data.openOrCreateBotSession(matchedBotChat.bot, undefined, form.openEditDialog)
            return
          }
          onSelectSessionId(item.sessionId, item.runnerId)
        }}
      />

      {/* Ultra-clean Bot contact list (1 Bot = 1 Session) */}
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {data.bots.length === 0 && data.loading ? (
          <SessionListSkeleton compact={!mobile} rows={4} />
        ) : data.bots.length === 0 ? (
          <div
            className={`flex flex-col items-center text-center ${mobile ? 'gap-3 px-6 py-20' : 'gap-2.5 px-3 py-10'}`}
          >
            <div
              className={
                mobile
                  ? 'flex size-13 items-center justify-center rounded-2xl border border-border/70 bg-secondary/60 text-foreground/85'
                  : 'flex size-9 items-center justify-center rounded-full bg-primary/15 text-primary'
              }
            >
              {mobile ? (
                <Bot className="size-6" strokeWidth={1.75} />
              ) : (
                <BrainCircuit className="size-4" strokeWidth={1.75} />
              )}
            </div>
            <div className="space-y-1">
              <div
                className={mobile ? 'text-[15px] font-semibold text-foreground' : 'text-xs font-medium text-foreground'}
              >
                还没有 Bot
              </div>
              <p
                className={
                  mobile
                    ? 'max-w-[260px] text-[13px] leading-relaxed text-muted-foreground'
                    : 'text-[11px] leading-relaxed text-muted-foreground'
                }
              >
                建一个跨会话助理，点击即可直接对话、汇总进度或代发续接指令。
              </p>
            </div>
            <button
              type="button"
              onClick={form.openCreateDialog}
              className={
                mobile
                  ? 'mt-1 inline-flex h-10 items-center gap-1.5 rounded-full bg-foreground/92 px-5 text-[13.5px] font-semibold text-background shadow-sm transition-[transform,opacity] active:scale-95 hover:opacity-95'
                  : 'mt-1 flex items-center gap-1 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90'
              }
            >
              <Plus className={mobile ? 'size-4' : 'size-3.5'} strokeWidth={mobile ? 2.3 : 2} />
              <span>创建 Bot</span>
            </button>
          </div>
        ) : (
          <div className="space-y-0.5">
            {data.bots.map((bot) => {
              const primaryChat = data.botChats[bot.id]?.[0]
              const primaryScope = primaryChat ? data.chatScope(primaryChat) : undefined
              const isActive = Boolean(primaryChat && activeThreadId && primaryChat.sessionId === activeThreadId)
              const isUnread = Boolean(
                primaryChat &&
                  primaryScope !== undefined &&
                  data.unreadMap.get(primaryScope)?.has(primaryChat.sessionId),
              )
              return (
                <BotListRow
                  key={bot.id}
                  bot={bot}
                  primaryChat={primaryChat}
                  primaryScope={primaryScope}
                  mobile={mobile}
                  isActive={isActive}
                  isOpening={data.openingBotId === bot.id}
                  botStatus={data.resolveBotStatus(bot, primaryChat)}
                  isUnread={isUnread}
                  resetting={form.resetting}
                  runnerName={runnerName}
                  registerRowRef={registerRowRef}
                  onOpenChat={() => void data.openOrCreateBotSession(bot, undefined, form.openEditDialog)}
                  onEdit={() => form.openEditDialog(bot)}
                  onReset={() => void form.handleResetBotConversation(bot)}
                  onToggleEnabled={() => void data.toggleBotEnabled(bot)}
                  onDelete={() => form.openEditDialog(bot, { openDelete: true })}
                />
              )
            })}
          </div>
        )}
      </div>

      <BotConfigDialog
        dialogMode={form.dialogMode}
        editingBot={form.editingBot}
        error={data.error}
        providers={data.providers}
        formName={form.formName}
        formDesc={form.formDesc}
        formIcon={form.formIcon}
        formProvider={form.formProvider}
        formTier={form.formTier}
        formAllowCreate={form.formAllowCreate}
        formGrantTtlDays={form.formGrantTtlDays}
        externalTokenTtlDays={form.externalTokenTtlDays}
        runnerOptions={form.runnerOptions}
        formRunnerFilter={form.formRunnerFilter}
        defaultRunnerId={defaultRunnerId}
        formSessionsByRunner={form.formSessionsByRunner}
        formProjectsByRunner={form.formProjectsByRunner}
        availableProjects={form.availableProjects}
        targetSessions={form.targetSessions}
        totalSelectedSessions={form.totalSelectedSessions}
        selectedRunnerCount={form.selectedRunnerCount}
        activeRecentDays={form.activeRecentDays}
        sessionFilter={form.sessionFilter}
        advancedOpen={form.advancedOpen}
        saving={form.saving}
        resetting={form.resetting}
        revoking={form.revoking}
        confirmDelete={form.confirmDelete}
        revealedToken={form.revealedToken}
        copiedKey={form.copiedKey}
        runnerName={runnerName}
        sessionRunnerId={form.sessionRunnerId}
        onClose={form.closeDialog}
        onNameChange={form.setFormName}
        onDescChange={form.setFormDesc}
        onIconChange={form.setFormIcon}
        onProviderChange={form.setFormProvider}
        onTierChange={form.setFormTier}
        onAllowCreateChange={form.handleAllowCreateChange}
        onGrantTtlDaysChange={form.setFormGrantTtlDays}
        onExternalTokenTtlDaysChange={form.setExternalTokenTtlDays}
        onToggleProject={form.toggleProject}
        onAddCustomProject={form.addCustomProject}
        onSelectAllSessions={() => {
          form.applySessionsToCurrentScope(form.targetSessions)
          form.setActiveRecentDays(null)
        }}
        onClearSessions={() => {
          form.applySessionsToCurrentScope([])
          form.setActiveRecentDays(null)
        }}
        onSelectRecentDays={form.selectRecentSessions}
        onRunnerFilterChange={(runnerId) => {
          form.setFormRunnerFilter(runnerId)
          form.setActiveRecentDays(null)
        }}
        onSessionFilterChange={form.setSessionFilter}
        onToggleSession={form.toggleSession}
        onToggleAdvanced={() => form.setAdvancedOpen((v) => !v)}
        onResetConversation={() => void form.handleResetBotConversation()}
        onToggleEnabled={() => {
          if (form.editingBot) void data.toggleBotEnabled(form.editingBot)
        }}
        onRotateToken={(opts) => void form.handleRotateToken(opts)}
        onRevokeToken={(revokeSessions) => void form.handleRevokeToken(revokeSessions)}
        onCopyText={(key, value) => void form.copyText(key, value)}
        onSetConfirmDelete={form.setConfirmDelete}
        onDeleteBot={() => void form.handleDeleteBot()}
        onSave={() => void form.handleSaveDialog()}
      />
    </div>
  )
}
