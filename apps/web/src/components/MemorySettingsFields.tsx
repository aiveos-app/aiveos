import { useId } from 'react'
import type { MemoryDirectory } from '@aiveos/protocol'
import { Brain, FolderOpen } from 'lucide-react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'

const providerNames: Record<string, string> = {
  codex: 'Codex',
  claude: 'Claude Code',
  opencode: 'OpenCode',
  antigravity: 'Antigravity',
}

export function formatProviderName(provider: string) {
  return providerNames[provider] ?? provider
}

export function MemoryProviderField({ disabled, label = 'Agent' }: { disabled?: boolean; label?: string }) {
  const id = useId()
  return (
    <div className="grid min-w-0 gap-1.5">
      <label htmlFor={id} className="text-xs font-medium">
        {label}
      </label>
      <Select name="provider" defaultValue="codex" required disabled={disabled}>
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" align="start" className="w-(--radix-select-trigger-width)">
          {Object.entries(providerNames).map(([value, name]) => (
            <SelectItem key={value} value={value}>
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

function MemoryToggle({
  label,
  describedBy,
  enabled,
  saving,
  disabled,
  status,
  onToggle,
}: {
  label: string
  describedBy?: string
  enabled: boolean
  saving?: boolean
  disabled?: boolean
  status?: string
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-describedby={describedBy}
      aria-checked={enabled}
      aria-disabled={disabled || saving || undefined}
      aria-busy={saving || undefined}
      className="flex min-h-11 items-center gap-2 rounded-md px-1.5 text-xs whitespace-nowrap text-muted-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring aria-disabled:opacity-60"
      onClick={() => {
        if (!disabled && !saving) onToggle()
      }}
    >
      <span aria-hidden="true">{saving ? '保存中…' : (status ?? (enabled ? '已开启' : '已关闭'))}</span>
      <span
        aria-hidden="true"
        className={`relative h-4 w-7 rounded-full ${enabled ? 'bg-primary' : 'bg-muted-foreground/55'}`}
      >
        <span
          className={`absolute top-0.5 left-0.5 size-3 rounded-full bg-background shadow-sm transition-transform ${enabled ? 'translate-x-3' : ''}`}
        />
      </span>
    </button>
  )
}

export function MemoryMasterSwitch({
  enabled,
  saving,
  error,
  onToggle,
}: {
  enabled?: boolean
  saving: boolean
  error?: string
  onToggle: () => void
}) {
  const descriptionId = useId()
  return (
    <section aria-label="记忆总开关" className="grid min-w-0 gap-2 rounded-xl border border-border bg-card p-4">
      <div className="flex min-w-0 items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-foreground">
            <Brain aria-hidden="true" className="size-4" strokeWidth={1.75} />
          </span>
          <div className="grid min-w-0 gap-1.5">
            <h3 className="font-semibold">记忆总开关</h3>
            <p id={descriptionId} className="text-xs leading-relaxed text-muted-foreground">
              {enabled === false
                ? '所有执行机的自动登记、经验采集和新会话召回已暂停。开启后按各目录设置运行。'
                : '控制所有执行机的目录登记、经验采集和新会话召回。'}
            </p>
          </div>
        </div>
        <MemoryToggle
          label="记忆总开关"
          describedBy={descriptionId}
          enabled={enabled === true}
          saving={saving}
          disabled={enabled === undefined}
          status={enabled === undefined ? (error ? '暂不可用' : '读取中…') : undefined}
          onToggle={onToggle}
        />
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  )
}

export function MemoryDirectoryList({
  runnerName,
  directories,
  masterEnabled,
  loadError,
  saveError,
  savingId,
  onToggle,
}: {
  runnerName: string
  directories?: MemoryDirectory[]
  masterEnabled?: boolean
  loadError?: string
  saveError?: string
  savingId?: string
  onToggle: (directory: MemoryDirectory) => void
}) {
  return (
    <section aria-label="工作目录" className="grid min-w-0 gap-3 rounded-xl border border-border bg-card p-4">
      <div className="grid gap-1.5">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <h3 className="font-semibold">工作目录</h3>
          <span className="wrap-anywhere text-xs text-muted-foreground">{runnerName}</span>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {masterEnabled === false
            ? '总开关已关闭。可继续调整各目录的设置。'
            : '新目录默认开启。关闭某个目录后，该目录暂停采集和召回。'}
        </p>
      </div>
      {loadError ? (
        <p role="alert" className="text-sm text-destructive">
          {loadError}
        </p>
      ) : !directories ? (
        <p role="status" className="text-sm text-muted-foreground">
          正在读取工作目录…
        </p>
      ) : directories.length === 0 ? (
        <p className="rounded-lg bg-muted/45 px-3 py-2.5 text-sm text-muted-foreground">
          {masterEnabled === false
            ? '开启总开关后，Agent 开始任务时会自动登记工作目录。'
            : 'Agent 开始在工作目录中工作后，目录会自动出现在这里。'}
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border bg-background/45">
          {directories.map((directory) => {
            const name = directory.cwd.split(/[\\/]/).filter(Boolean).at(-1) || directory.cwd
            const saving = savingId === directory.id
            return (
              <li key={directory.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-3 py-2">
                <div className="flex min-w-0 items-start gap-2.5">
                  <FolderOpen aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  <div className="grid min-w-0 gap-1">
                    <span className="wrap-anywhere font-medium">{name}</span>
                    {name !== directory.cwd && (
                      <code className="wrap-anywhere text-xs leading-relaxed text-muted-foreground">
                        {directory.cwd}
                      </code>
                    )}
                  </div>
                </div>
                <MemoryToggle
                  label={`目录记忆 ${directory.cwd}`}
                  enabled={directory.enabled}
                  saving={saving}
                  disabled={Boolean(savingId)}
                  status={masterEnabled === false && directory.enabled ? '恢复后开启' : undefined}
                  onToggle={() => onToggle(directory)}
                />
              </li>
            )
          })}
        </ul>
      )}
      {saveError && (
        <p role="alert" className="text-sm text-destructive">
          {saveError}
        </p>
      )}
    </section>
  )
}
