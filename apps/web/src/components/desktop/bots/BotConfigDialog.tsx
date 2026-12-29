import { Dialog as DialogPrimitive } from 'radix-ui'
import { Check, X } from 'lucide-react'
import type { BotSummary, ProviderStatus } from '@aiveos/protocol'
import type { WorkbenchSession } from '../../../lib/workbenchRunners'
import { BotIconPicker } from '../../BotIcon'
import ProviderIcon from '../../ProviderIcon'
import { BotAdvancedSection } from './BotAdvancedSection'
import { type BotProjectOption, BotProjectScopePicker } from './BotProjectScopePicker'
import { GRANT_TTL_OPTIONS, PERMISSION_TIERS, type PermissionTier } from './botSidebarUtils'
import { BotSessionScopePicker } from './BotSessionScopePicker'

export function BotConfigDialog({
  dialogMode,
  editingBot,
  error,
  providers,
  formName,
  formDesc,
  formIcon,
  formProvider,
  formTier,
  formAllowCreate,
  formGrantTtlDays,
  externalTokenTtlDays,
  runnerOptions,
  formRunnerFilter,
  defaultRunnerId,
  formSessionsByRunner,
  formProjectsByRunner,
  availableProjects,
  targetSessions,
  totalSelectedSessions,
  selectedRunnerCount,
  activeRecentDays,
  sessionFilter,
  advancedOpen,
  saving,
  resetting,
  revoking,
  confirmDelete,
  revealedToken,
  copiedKey,
  runnerName,
  sessionRunnerId,
  onClose,
  onNameChange,
  onDescChange,
  onIconChange,
  onProviderChange,
  onTierChange,
  onAllowCreateChange,
  onGrantTtlDaysChange,
  onExternalTokenTtlDaysChange,
  onToggleProject,
  onAddCustomProject,
  onSelectAllSessions,
  onClearSessions,
  onSelectRecentDays,
  onRunnerFilterChange,
  onSessionFilterChange,
  onToggleSession,
  onToggleAdvanced,
  onResetConversation,
  onToggleEnabled,
  onRotateToken,
  onRevokeToken,
  onCopyText,
  onSetConfirmDelete,
  onDeleteBot,
  onSave,
}: {
  dialogMode: 'closed' | 'create' | 'edit'
  editingBot: BotSummary | null
  error: string | null
  providers: ProviderStatus[]
  formName: string
  formDesc: string
  formIcon: string
  formProvider: string
  formTier: PermissionTier
  formAllowCreate: boolean
  formGrantTtlDays: number | null
  externalTokenTtlDays: number
  runnerOptions: { id: string; name: string; online: boolean }[]
  formRunnerFilter: string
  defaultRunnerId: string
  formSessionsByRunner: Record<string, Set<string>>
  formProjectsByRunner: Record<string, Set<string>>
  availableProjects: BotProjectOption[]
  targetSessions: WorkbenchSession[]
  totalSelectedSessions: number
  selectedRunnerCount: number
  activeRecentDays: number | null
  sessionFilter: string
  advancedOpen: boolean
  saving: boolean
  resetting: boolean
  revoking: boolean
  confirmDelete: boolean
  revealedToken: { token: string; url: string; expiresAt?: number; graceUntil?: number } | null
  copiedKey: string | null
  runnerName: (id?: string) => string | undefined
  sessionRunnerId: (s: WorkbenchSession) => string
  onClose: () => void
  onNameChange: (value: string) => void
  onDescChange: (value: string) => void
  onIconChange: (value: string) => void
  onProviderChange: (value: string) => void
  onTierChange: (value: PermissionTier) => void
  onAllowCreateChange: (value: boolean) => void
  onGrantTtlDaysChange: (days: number | null) => void
  onExternalTokenTtlDaysChange: (days: number) => void
  onToggleProject: (runnerId: string, cwd: string) => void
  onAddCustomProject: (runnerId: string, cwd: string) => void
  onSelectAllSessions: () => void
  onClearSessions: () => void
  onSelectRecentDays: (days: number) => void
  onRunnerFilterChange: (runnerId: string) => void
  onSessionFilterChange: (value: string) => void
  onToggleSession: (runnerId: string, sessionId: string) => void
  onToggleAdvanced: () => void
  onResetConversation: () => void
  onToggleEnabled: () => void
  onRotateToken: (opts?: { immediate?: boolean }) => void
  onRevokeToken: (revokeSessionTokens?: boolean) => void
  onCopyText: (key: string, value: string) => void
  onSetConfirmDelete: (value: boolean) => void
  onDeleteBot: () => void
  onSave: () => void
}) {
  return (
    <DialogPrimitive.Root open={dialogMode !== 'closed'} onOpenChange={(open) => !open && onClose()}>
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
                  onChange={(e) => onNameChange(e.target.value)}
                  className="h-9 w-full rounded-lg border border-input bg-secondary px-3 text-sm text-foreground placeholder:text-muted-foreground/70 outline-none focus:border-primary"
                />
              </label>
              <label className="space-y-1.5">
                <span className="block text-sm text-muted-foreground">角色说明（可选）</span>
                <input
                  type="text"
                  placeholder="例如：盯构建进度与异常"
                  value={formDesc}
                  onChange={(e) => onDescChange(e.target.value)}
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
                      onClick={() => onProviderChange(p.id)}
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
            <BotIconPicker value={formIcon} onChange={onIconChange} />

            {/* 3-tier Permission Selector */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm text-muted-foreground">权限档位</span>
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-[11px] text-muted-foreground">授权有效期：</span>
                  {GRANT_TTL_OPTIONS.map((opt) => (
                    <button
                      key={String(opt.days)}
                      type="button"
                      onClick={() => onGrantTtlDaysChange(opt.days)}
                      className={`h-6 rounded-md border px-2 text-[11px] transition-colors ${
                        formGrantTtlDays === opt.days
                          ? 'border-primary bg-primary/12 font-medium text-foreground'
                          : 'border-input bg-secondary/40 text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                {PERMISSION_TIERS.map((tier) => {
                  const active = formTier === tier.id
                  return (
                    <button
                      key={tier.id}
                      type="button"
                      onClick={() => onTierChange(tier.id)}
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

            <BotSessionScopePicker
              runnerOptions={runnerOptions}
              formRunnerFilter={formRunnerFilter}
              formSessionsByRunner={formSessionsByRunner}
              targetSessions={targetSessions}
              totalSelectedSessions={totalSelectedSessions}
              selectedRunnerCount={selectedRunnerCount}
              activeRecentDays={activeRecentDays}
              sessionFilter={sessionFilter}
              runnerName={runnerName}
              sessionRunnerId={sessionRunnerId}
              onSelectAll={onSelectAllSessions}
              onClearAll={onClearSessions}
              onSelectRecentDays={onSelectRecentDays}
              onRunnerFilterChange={onRunnerFilterChange}
              onSessionFilterChange={onSessionFilterChange}
              onToggleSession={onToggleSession}
            />

            <BotProjectScopePicker
              allowCreate={formAllowCreate}
              runnerOptions={runnerOptions}
              formRunnerFilter={formRunnerFilter}
              defaultRunnerId={defaultRunnerId}
              availableProjects={availableProjects}
              formProjectsByRunner={formProjectsByRunner}
              runnerName={runnerName}
              onAllowCreateChange={onAllowCreateChange}
              onToggleProject={onToggleProject}
              onAddCustomProject={onAddCustomProject}
            />

            {dialogMode === 'edit' && editingBot && (
              <BotAdvancedSection
                editingBot={editingBot}
                advancedOpen={advancedOpen}
                resetting={resetting}
                revoking={revoking}
                externalTokenTtlDays={externalTokenTtlDays}
                revealedToken={revealedToken}
                copiedKey={copiedKey}
                confirmDelete={confirmDelete}
                onToggleAdvanced={onToggleAdvanced}
                onResetConversation={onResetConversation}
                onToggleEnabled={onToggleEnabled}
                onExternalTokenTtlDaysChange={onExternalTokenTtlDaysChange}
                onRotateToken={onRotateToken}
                onRevokeToken={onRevokeToken}
                onCopyText={onCopyText}
                onSetConfirmDelete={onSetConfirmDelete}
                onDeleteBot={onDeleteBot}
              />
            )}
          </div>

          <div className="flex items-center justify-end gap-2.5 border-t border-border px-5 py-3.5 sm:px-6">
            <button
              type="button"
              onClick={onClose}
              className="h-9 rounded-lg px-4 text-sm text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            >
              取消
            </button>
            <button
              type="button"
              disabled={saving || !formName.trim()}
              onClick={onSave}
              className="h-9 rounded-lg bg-primary px-5 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {saving ? '保存中…' : dialogMode === 'create' ? '创建并对话' : '保存'}
            </button>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
