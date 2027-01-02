import type { ApprovalPolicy, ModelInfo, Project, ProviderId, ProviderStatus, SandboxMode } from '@aiveos/protocol'
import { ChevronRight, Cpu, FolderGit2, FolderOpen, RefreshCw, ShieldAlert, ShieldCheck } from 'lucide-react'
import { PERMISSIONS, type PermissionCard, usesPermissionCards } from '../../lib/permission'
import ProviderIcon from '../ProviderIcon'
import SelectField from '../SelectField'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { POLICIES, SANDBOXES } from './NewSessionControls'

export interface MobileNewSessionFormProps {
  provider: ProviderId
  providers?: ProviderStatus[]
  selectedProvider?: ProviderStatus
  onProviderChange?: (id: ProviderId) => void
  onRefreshProviders?: () => void
  checkingProvider: boolean
  unavailable: boolean
  showProviderStatus: boolean
  busy: boolean
  projects: Project[]
  cwd: string
  initialCwd: string
  onCwdChange: (next: string) => void
  onOpenDirectoryPicker: () => void
  model: string
  models: ModelInfo[]
  modelsLoading: boolean
  onModelChange: (next: string) => void
  cards: PermissionCard[]
  selectedCard: PermissionCard
  fullAccessUnavailable: boolean
  permissionHint: (card: PermissionCard) => string
  onCardPermissionChange: (next: PermissionCard) => void
  sandbox: SandboxMode
  onSandboxChange: (next: SandboxMode) => void
  approvalPolicy: ApprovalPolicy
  onApprovalPolicyChange: (next: ApprovalPolicy) => void
}

function basenameOf(dirPath: string): string {
  return dirPath.split(/[\\/]/).filter(Boolean).at(-1) ?? dirPath
}

export default function MobileNewSessionForm({
  provider,
  providers,
  selectedProvider,
  onProviderChange,
  onRefreshProviders,
  checkingProvider,
  unavailable,
  showProviderStatus,
  busy,
  projects,
  cwd,
  initialCwd,
  onCwdChange,
  onOpenDirectoryPicker,
  model,
  models,
  modelsLoading,
  onModelChange,
  cards,
  selectedCard,
  fullAccessUnavailable,
  permissionHint,
  onCardPermissionChange,
  sandbox,
  onSandboxChange,
  approvalPolicy,
  onApprovalPolicyChange,
}: MobileNewSessionFormProps) {
  const showProviders = (providers?.length ?? 0) > 1 || (provider === 'antigravity' && showProviderStatus)
  const providerCount = providers?.length ?? 0
  const providerCols = providerCount === 3 ? 'grid-cols-3' : providerCount === 1 ? 'grid-cols-1' : 'grid-cols-2'
  const dirName = cwd ? basenameOf(cwd) : ''
  const selectedSandbox = SANDBOXES.find((o) => o.value === sandbox) ?? SANDBOXES[1]
  const selectedPolicy = POLICIES.find((o) => o.value === approvalPolicy) ?? POLICIES[1]
  const isDangerPermission = usesPermissionCards(provider)
    ? selectedCard === 'unattended'
    : sandbox === 'danger-full-access' || approvalPolicy === 'never'
  const totalCardCount = cards.length + (fullAccessUnavailable ? 1 : 0)
  const cardGridCols = totalCardCount <= 1 ? 'grid-cols-1' : totalCardCount === 3 ? 'grid-cols-3' : 'grid-cols-2'

  return (
    <div className="space-y-2.5 px-4 pt-1 pb-2.5">
      {/* 1. Compact 1-tap Agent Grid */}
      {showProviders && providers && (
        <section aria-label="选择代理" className="space-y-1.5">
          {provider === 'antigravity' && showProviderStatus && onRefreshProviders && (
            <div className="flex items-center justify-between px-0.5">
              <span className="text-[11px] font-medium text-muted-foreground">代理</span>
              <button
                type="button"
                disabled={busy || checkingProvider}
                onClick={onRefreshProviders}
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium text-warning transition-colors active:bg-warning/15 disabled:opacity-50"
              >
                <RefreshCw aria-hidden="true" className={`size-3 ${checkingProvider ? 'animate-spin' : ''}`} />
                {checkingProvider ? '检测中…' : '重新检测'}
              </button>
            </div>
          )}

          <div className={`grid gap-1.5 ${providerCols}`}>
            {providers.map((p) => {
              const active = provider === p.id
              const unhealthy = !p.available || p.authenticated === false
              const statusLabel = !p.available ? '不可用' : p.authenticated === false ? '未登录' : null
              return (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onProviderChange?.(p.id)}
                  className={`relative flex min-h-10 min-w-0 items-center gap-2 rounded-xl border px-2.5 py-2 text-left transition-[background-color,border-color,transform] duration-150 active:scale-[0.97] ${
                    active
                      ? unhealthy
                        ? 'border-warning/50 bg-warning/10 text-foreground ring-1 ring-warning/25'
                        : 'border-white/20 bg-secondary/95 text-foreground shadow-sm ring-1 ring-white/10'
                      : 'border-border/65 bg-secondary/35 text-muted-foreground hover:bg-secondary/55'
                  }`}
                >
                  <span
                    className={`grid size-6 shrink-0 place-items-center rounded-lg border ${
                      active ? 'border-white/10 bg-background/75' : 'border-border/50 bg-background/45 opacity-80'
                    }`}
                  >
                    <ProviderIcon provider={p.id} className="size-3.5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div
                      className={`truncate text-[13px] font-semibold leading-tight ${
                        active ? 'text-foreground' : 'text-foreground/80'
                      }`}
                    >
                      {p.displayName}
                    </div>
                    {statusLabel && (
                      <div className="truncate text-[10px] font-medium leading-tight text-warning">{statusLabel}</div>
                    )}
                  </div>
                  <span
                    aria-hidden="true"
                    className={`size-1.5 shrink-0 rounded-full ${
                      unhealthy
                        ? 'bg-warning'
                        : active
                          ? 'bg-success shadow-[0_0_8px_var(--success)]'
                          : 'bg-muted-foreground/30'
                    }`}
                  />
                </button>
              )
            })}
          </div>

          {selectedProvider?.detail && showProviderStatus && (
            <div className="rounded-xl border border-warning/30 bg-warning/10 px-3 py-2 text-[12px] leading-relaxed text-warning">
              {selectedProvider.detail}
              {provider === 'antigravity' && onRefreshProviders && (
                <div className="mt-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy || checkingProvider}
                    onClick={onRefreshProviders}
                  >
                    {checkingProvider ? '检测中…' : '重新检测代理'}
                  </Button>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* 2. Unified Workspace + Model Grouped Card */}
      <section
        aria-label="工作目录与模型"
        className="overflow-hidden rounded-2xl border border-border/70 bg-secondary/40 divide-y divide-border/55"
      >
        <div>
          <button
            type="button"
            disabled={!initialCwd && !projects.length}
            onClick={onOpenDirectoryPicker}
            className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left transition-colors active:bg-raised disabled:opacity-50"
          >
            <span className="grid size-8 shrink-0 place-items-center rounded-xl border border-border/60 bg-background/70 text-foreground/85">
              <FolderOpen aria-hidden="true" className="size-4" strokeWidth={1.8} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13.5px] font-semibold leading-4.5 text-foreground">
                {dirName || '未选择目录'}
              </span>
              {cwd && (
                <span className="mt-0.5 block truncate font-mono text-[11px] leading-3.5 text-muted-foreground/75">
                  {cwd}
                </span>
              )}
            </span>
            <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-background/60 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
              浏览
              <ChevronRight aria-hidden="true" className="size-3.5" />
            </span>
          </button>

          {projects.length > 1 && (
            <div className="scroll-x flex items-center gap-1.5 px-3 pt-0.5 pb-2 [mask-image:linear-gradient(to_right,black_calc(100%-20px),transparent)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {projects.map((project) => {
                const active = cwd === project.path
                return (
                  <button
                    key={project.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onCwdChange(project.path)}
                    className={`inline-flex h-6.5 shrink-0 items-center gap-1 rounded-full border px-2.5 text-[11.5px] font-medium whitespace-nowrap transition-[background-color,color,border-color,transform] duration-150 active:scale-95 ${
                      active
                        ? 'border-transparent bg-foreground/90 text-background'
                        : 'border-border/70 bg-background/55 text-muted-foreground active:bg-secondary'
                    }`}
                  >
                    <FolderGit2 aria-hidden="true" className="size-3 opacity-75" />
                    <span>{project.name}</span>
                    {project.gitBranch && (
                      <span className="max-w-[64px] truncate text-[10px] font-normal opacity-65">
                        · {project.gitBranch}
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {/* Model Row inside the same grouped card */}
        <div className="flex items-center gap-2.5 px-3 py-1">
          <span className="grid size-8 shrink-0 place-items-center rounded-xl border border-border/60 bg-background/70 text-muted-foreground">
            <Cpu aria-hidden="true" className="size-4" strokeWidth={1.8} />
          </span>
          {models.length > 0 ? (
            <div className="min-w-0 flex-1 [&>button]:h-9 [&>button]:w-full [&>button]:border-0 [&>button]:bg-transparent! [&>button]:px-0 [&>button]:text-[13.5px] [&>button]:font-medium [&>button]:shadow-none">
              <SelectField
                value={model}
                onChange={onModelChange}
                disabled={modelsLoading}
                ariaLabel="选择模型"
                options={[
                  { value: '', label: '默认模型' },
                  ...models.map((item) => ({ value: item.id, label: item.displayName || item.id })),
                ]}
              />
            </div>
          ) : (
            <Input
              value={model}
              onChange={(event) => onModelChange(event.target.value)}
              placeholder={unavailable ? '代理不可用' : modelsLoading ? '正在加载模型…' : '默认模型（可输入模型 ID）'}
              disabled={modelsLoading || unavailable}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              className="h-9 min-w-0 flex-1 border-0 bg-transparent! px-0 font-mono text-[13px] shadow-none focus-visible:ring-0"
            />
          )}
        </div>
      </section>

      {/* 3. Permissions — compact 1-tap segmented controls */}
      <section aria-label="权限设置" className="space-y-2 rounded-2xl border border-border/70 bg-secondary/40 p-2.5">
        {usesPermissionCards(provider) ? (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 px-0.5">
              <span
                className={`inline-flex items-center gap-1.5 text-[12px] font-medium ${
                  isDangerPermission ? 'text-warning' : 'text-foreground/85'
                }`}
              >
                {isDangerPermission ? (
                  <ShieldAlert aria-hidden="true" className="size-3.5 text-warning" />
                ) : (
                  <ShieldCheck aria-hidden="true" className="size-3.5 text-muted-foreground" />
                )}
                权限模式
              </span>
            </div>
            <div className={`grid gap-1 rounded-xl bg-background/65 p-1 ${cardGridCols}`}>
              {cards.map((card) => {
                const active = selectedCard === card
                const danger = card === 'unattended'
                return (
                  <SegmentButton
                    key={card}
                    selected={active}
                    danger={danger}
                    onClick={() => onCardPermissionChange(card)}
                  >
                    {PERMISSIONS[card].label}
                  </SegmentButton>
                )
              })}
              {fullAccessUnavailable && (
                <SegmentButton selected={false} disabled onClick={() => undefined}>
                  {PERMISSIONS.unattended.label}
                </SegmentButton>
              )}
            </div>
            <p
              className={`px-0.5 text-[11px] leading-snug ${
                selectedCard === 'unattended' ? 'text-warning' : 'text-muted-foreground'
              }`}
            >
              {permissionHint(selectedCard)}
            </p>
          </div>
        ) : (
          <>
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2 px-0.5">
                <span
                  className={`inline-flex shrink-0 items-center gap-1.5 text-[12px] font-medium ${
                    sandbox === 'danger-full-access' ? 'text-warning' : 'text-foreground/85'
                  }`}
                >
                  {isDangerPermission ? (
                    <ShieldAlert aria-hidden="true" className="size-3.5 text-warning" />
                  ) : (
                    <ShieldCheck aria-hidden="true" className="size-3.5 text-muted-foreground" />
                  )}
                  权限范围
                </span>
                <span
                  className={`truncate text-[11px] ${
                    sandbox === 'danger-full-access' ? 'text-warning' : 'text-muted-foreground/80'
                  }`}
                >
                  {selectedSandbox.hint}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1 rounded-xl bg-background/65 p-1">
                {SANDBOXES.map((option) => (
                  <SegmentButton
                    key={option.value}
                    selected={sandbox === option.value}
                    danger={option.value === 'danger-full-access'}
                    onClick={() => onSandboxChange(option.value)}
                  >
                    {option.label}
                  </SegmentButton>
                ))}
              </div>
            </div>

            <div className="space-y-1 border-t border-border/50 pt-2">
              <div className="flex items-center justify-between gap-2 px-0.5">
                <span
                  className={`shrink-0 text-[12px] font-medium ${
                    approvalPolicy === 'never' ? 'text-warning' : 'text-foreground/85'
                  }`}
                >
                  授权策略
                </span>
                <span
                  className={`truncate text-[11px] ${
                    approvalPolicy === 'never' ? 'text-warning' : 'text-muted-foreground/80'
                  }`}
                >
                  {selectedPolicy.hint}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1 rounded-xl bg-background/65 p-1">
                {POLICIES.map((option) => (
                  <SegmentButton
                    key={option.value}
                    selected={approvalPolicy === option.value}
                    danger={option.value === 'never'}
                    onClick={() => onApprovalPolicyChange(option.value)}
                  >
                    {option.label}
                  </SegmentButton>
                ))}
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  )
}

function SegmentButton({
  selected,
  danger = false,
  disabled = false,
  onClick,
  children,
}: {
  selected: boolean
  danger?: boolean
  disabled?: boolean
  onClick: () => void
  children: string
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onClick}
      className={`min-h-8 truncate rounded-lg px-2 py-1 text-[12px] font-medium transition-[background-color,color,box-shadow,transform] duration-150 active:scale-[0.97] disabled:opacity-45 ${
        selected
          ? danger
            ? 'bg-warning/18 text-warning shadow-sm ring-1 ring-warning/35'
            : 'bg-secondary text-foreground shadow-sm ring-1 ring-white/12'
          : 'text-muted-foreground hover:text-foreground/90'
      }`}
    >
      {children}
      {selected && <span className="sr-only"> ✓</span>}
    </button>
  )
}
