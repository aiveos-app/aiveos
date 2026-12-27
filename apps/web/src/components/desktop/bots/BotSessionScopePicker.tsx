import { DropdownMenu } from 'radix-ui'
import { Check, ChevronDown } from 'lucide-react'
import type { WorkbenchSession } from '../../../lib/workbenchRunners'
import { ALL_RUNNERS_FILTER, EXTRA_RECENT_DAYS, folderTail, QUICK_RECENT_DAYS, SESSION_DOT } from './botSidebarUtils'

export function BotSessionScopePicker({
  runnerOptions,
  formRunnerFilter,
  formSessionsByRunner,
  targetSessions,
  totalSelectedSessions,
  selectedRunnerCount,
  activeRecentDays,
  sessionFilter,
  runnerName,
  sessionRunnerId,
  onSelectAll,
  onClearAll,
  onSelectRecentDays,
  onRunnerFilterChange,
  onSessionFilterChange,
  onToggleSession,
}: {
  runnerOptions: { id: string; name: string; online: boolean }[]
  formRunnerFilter: string
  formSessionsByRunner: Record<string, Set<string>>
  targetSessions: WorkbenchSession[]
  totalSelectedSessions: number
  selectedRunnerCount: number
  activeRecentDays: number | null
  sessionFilter: string
  runnerName: (id?: string) => string | undefined
  sessionRunnerId: (s: WorkbenchSession) => string
  onSelectAll: () => void
  onClearAll: () => void
  onSelectRecentDays: (days: number) => void
  onRunnerFilterChange: (runnerId: string) => void
  onSessionFilterChange: (value: string) => void
  onToggleSession: (runnerId: string, sessionId: string) => void
}) {
  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm text-muted-foreground">
          授权会话（已选 {totalSelectedSessions}
          {selectedRunnerCount > 1 ? ` · 跨 ${selectedRunnerCount} 台机器` : ''}）
        </span>
        <div className="flex items-center gap-3">
          <button type="button" onClick={onSelectAll} className="text-xs font-medium text-primary hover:underline">
            全选
          </button>
          <button
            type="button"
            onClick={onClearAll}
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
            onClick={() => onSelectRecentDays(days)}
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
                  onSelect={() => onSelectRecentDays(days)}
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
            onClick={() => onRunnerFilterChange(ALL_RUNNERS_FILTER)}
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
                onClick={() => onRunnerFilterChange(runner.id)}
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
        onChange={(e) => onSessionFilterChange(e.target.value)}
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
                  onChange={() => onToggleSession(rId, session.id)}
                />
                <span className={`size-2 shrink-0 rounded-full ${SESSION_DOT[session.status] ?? SESSION_DOT.idle}`} />
                <span className="min-w-0 flex-1 truncate text-sm text-foreground">{session.title || '未命名会话'}</span>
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
  )
}
