import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import type { ApprovalPolicy, ProviderId, SandboxMode } from '@aiveos/protocol'
import { permissionCardsFor, type PermissionCard } from '../../lib/permission'
import ProviderIcon from '../ProviderIcon'

/**
 * Sandbox and approval policy are the two settings that actually change what
 * the agent can do to the machine, so the labels spell out the consequence
 * rather than the protocol enum.
 */
export const SANDBOXES: { value: SandboxMode; label: string; hint: string }[] = [
  { value: 'read-only', label: '只读', hint: '只能看，不能改任何文件' },
  { value: 'workspace-write', label: '可写工作区', hint: '能改目录内文件，联网需授权' },
  { value: 'danger-full-access', label: '完全访问', hint: '不限目录、不限联网，谨慎使用' },
]

export const POLICIES: { value: ApprovalPolicy; label: string; hint: string }[] = [
  { value: 'untrusted', label: '严格', hint: '任何写入或联网都要先问你' },
  { value: 'on-request', label: '按需', hint: '代理自己判断，必要时才问' },
  { value: 'never', label: '从不询问', hint: '全部自动放行，不再弹窗' },
]

export const PERMISSION_HINTS: Record<PermissionCard, string> = {
  ask: '需要授权时先向你确认',
  readonly: '仅查看，不修改文件',
  auto: '由 Claude 自动判断工具权限',
  'accept-edits': '工作区文件编辑自动通过，命令按规则审批',
  plan: '先分析任务并制定执行计划',
  unattended: '不限目录、不限联网，谨慎使用',
}

/**
 * The card a new session starts on for each provider. Claude keeps its
 * 自动判断 default; every other provider starts on the safe rung. opencode has
 * no `auto` card, so it must not inherit Claude's.
 */
export function defaultCard(provider: ProviderId): PermissionCard {
  return provider === 'claude' ? 'auto' : (permissionCardsFor(provider)[0] ?? 'ask')
}

export function DesktopRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[4rem_minmax(0,1fr)] items-start gap-3">
      <span className="pt-2 text-sm text-muted-foreground">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  )
}

export function Option({
  selected,
  onClick,
  label,
  hint,
  mobile,
  danger,
  providerIcon,
  disabled,
}: {
  selected: boolean
  onClick?: () => void
  label: string
  hint?: string
  mobile: boolean
  danger?: boolean
  providerIcon?: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      title={mobile ? undefined : [label, hint].filter(Boolean).join(' · ')}
      aria-pressed={selected}
      disabled={disabled}
      onClick={(event) => {
        onClick?.()
        const group = event.currentTarget.closest('details')
        if (group && !danger) {
          group.open = false
          group.querySelector('summary')?.focus({ preventScroll: true })
        }
      }}
      className={`flex w-full min-w-0 gap-2 rounded-lg border text-left disabled:opacity-60 ${mobile ? 'items-start px-3 py-2.5' : 'h-9 items-center px-2.5 hover:border-primary/60'} ${
        selected ? 'border-primary bg-primary/10' : 'border-border bg-secondary active:bg-raised'
      }`}
    >
      {providerIcon && <ProviderIcon provider={providerIcon} className={mobile ? 'mt-0.5 size-5' : 'size-4'} />}
      <span className="min-w-0 flex-1">
        <span className={`block truncate text-[14px] ${danger && selected ? 'text-destructive' : 'text-foreground'}`}>
          {label}
        </span>
        {mobile && hint && <span className="mt-0.5 block text-[11px] text-muted-foreground">{hint}</span>}
      </span>
      {!mobile && hint && (providerIcon || disabled) && (
        <span className="text-xs text-warning">{disabled ? '不可用' : hint}</span>
      )}
      {selected && <span className="mt-0.5 shrink-0 text-primary">✓</span>}
    </button>
  )
}

export function Choice({
  mobile,
  label,
  value,
  hint,
  warning,
  children,
}: {
  mobile: boolean
  label: string
  value?: string
  hint?: string
  warning?: boolean
  children: ReactNode
}) {
  if (!mobile)
    return (
      <DesktopRow label={label}>
        {children}
        {warning && hint && label !== '代理' && <p className="mt-1 text-xs text-warning">{hint}</p>}
      </DesktopRow>
    )
  return (
    <details className="group" name="new-session-choice">
      <summary className="flex min-h-14 cursor-pointer list-none items-center gap-2 py-3 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1">
          <span className="flex items-center justify-between gap-3 text-[15px]">
            <span className="shrink-0">{label}</span>
            <span className={warning ? 'text-warning' : 'truncate text-foreground/85'}>{value}</span>
          </span>
          {hint && <span className="mt-1 block text-[13px] text-muted-foreground">{hint}</span>}
        </span>
        <ChevronRight
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground motion-safe:transition-transform group-open:rotate-90"
        />
      </summary>
      <div className="pb-3">{children}</div>
    </details>
  )
}
