import { useEffect, useState } from 'react'
import { ChevronRight, FolderOpen } from 'lucide-react'
import type {
  ApprovalPolicy,
  ModelInfo,
  Project,
  ProviderId,
  ProviderStatus,
  SandboxMode,
  SessionSummary,
} from '@aiveos/protocol'
import { Button } from './ui/button'
import { Input } from './ui/input'
import SelectField from './SelectField'
import { useRunnerApi } from '../lib/api'
import { useRunnerId } from '../lib/runnerScope'
import { newSessionDefaults, saveSessionDefaults } from '../lib/newSessionDefaults'
import { PERMISSIONS, permissionCardsFor, usesPermissionCards, type PermissionCard } from '../lib/permission'
import Sheet from './Sheet'
import DirectoryPickerSheet from './DirectoryPickerSheet'
import ProviderIcon from './ProviderIcon'

/**
 * Sandbox and approval policy are the two settings that actually change what
 * the agent can do to the machine, so the labels spell out the consequence
 * rather than the protocol enum.
 */
const SANDBOXES: { value: SandboxMode; label: string; hint: string }[] = [
  { value: 'read-only', label: '只读', hint: '只能看，不能改任何文件' },
  { value: 'workspace-write', label: '可写工作区', hint: '能改目录内文件，联网需授权' },
  { value: 'danger-full-access', label: '完全访问', hint: '不限目录、不限联网，谨慎使用' },
]

const POLICIES: { value: ApprovalPolicy; label: string; hint: string }[] = [
  { value: 'untrusted', label: '严格', hint: '任何写入或联网都要先问你' },
  { value: 'on-request', label: '按需', hint: '代理自己判断，必要时才问' },
  { value: 'never', label: '从不询问', hint: '全部自动放行，不再弹窗' },
]

const PERMISSION_HINTS: Record<PermissionCard, string> = {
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
function defaultCard(provider: ProviderId): PermissionCard {
  return provider === 'claude' ? 'auto' : (permissionCardsFor(provider)[0] ?? 'ask')
}

export default function NewSessionSheet({
  provider,
  providers,
  onProviderChange,
  onProvidersRefresh,
  projects,
  initialCwd,
  cwdHint = '默认填入上次选择的目录，可浏览执行机上的文件夹',
  onClose,
  onCreated,
  mobile = false,
  runnerName,
}: {
  provider: ProviderId
  /** Every known provider, so the sheet can offer a choice. */
  providers?: ProviderStatus[]
  onProviderChange?: (id: ProviderId) => void
  onProvidersRefresh?: (providers: ProviderStatus[]) => void
  projects: Project[]
  initialCwd: string
  cwdHint?: string
  onClose: () => void
  onCreated: (session: SessionSummary) => void
  mobile?: boolean
  runnerName?: string
}) {
  const api = useRunnerApi()
  const scope = useRunnerId()
  const [cwd, setCwd] = useState(initialCwd)
  const [model, setModel] = useState<string>('')
  const [sandbox, setSandbox] = useState<SandboxMode>('workspace-write')
  const [approvalPolicy, setApprovalPolicy] = useState<ApprovalPolicy>('on-request')
  const [cardPermission, setCardPermission] = useState<PermissionCard>(() => defaultCard(provider))
  const [models, setModels] = useState<ModelInfo[]>([])
  const [modelsLoading, setModelsLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [checkingProvider, setCheckingProvider] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pickingDirectory, setPickingDirectory] = useState(false)
  const selectedProvider = providers?.find((item) => item.id === provider)
  const unavailable = selectedProvider?.available === false
  const showProviderStatus = unavailable || selectedProvider?.authenticated === false
  const cards = permissionCardsFor(provider, selectedProvider?.permissionModes)
  const fullAccessUnavailable = selectedProvider?.permissionModes !== undefined && !cards.includes('unattended')
  function permissionHint(card: PermissionCard) {
    if (provider === 'antigravity' && card === 'auto') return '自动接受编辑，安全命令由 CLI 判断，风险操作仍可要求确认'
    if (provider === 'antigravity' && card === 'unattended') return '使用 CLI 的免审批模式，仍遵循执行机的权限规则'
    return PERMISSION_HINTS[card]
  }
  const selectedCard = cards.includes(cardPermission) ? cardPermission : 'ask'

  useEffect(() => {
    let cancelled = false
    setModelsLoading(!unavailable)
    setModels([])
    const saved = newSessionDefaults(scope, provider)
    setModel(saved.model ?? '')
    setSandbox(SANDBOXES.find((option) => option.value === saved.sandbox)?.value ?? 'workspace-write')
    setApprovalPolicy(POLICIES.find((option) => option.value === saved.approvalPolicy)?.value ?? 'on-request')
    setCardPermission(saved.card ?? defaultCard(provider))
    if (unavailable) return
    api
      .models(provider)
      .then(({ data }) => {
        if (cancelled) return
        setModels(data)
        if (data.length && !data.some((item) => item.id === saved.model)) setModel('')
      })
      // A provider that cannot enumerate models is not a reason to block
      // session creation — the server picks its own default.
      .catch(() => undefined)
      .finally(() => !cancelled && setModelsLoading(false))
    return () => {
      cancelled = true
    }
  }, [api, provider, unavailable, scope])

  async function create() {
    if (!cwd || busy || checkingProvider || unavailable) return
    setBusy(true)
    setError(null)
    try {
      const session = await api.createSession({
        provider,
        cwd,
        model: model || undefined,
        ...(usesPermissionCards(provider)
          ? {
              sandbox: PERMISSIONS[selectedCard].sandbox,
              approvalPolicy: PERMISSIONS[selectedCard].approvalPolicy,
            }
          : { sandbox, approvalPolicy }),
      })
      saveSessionDefaults(scope, provider, { model, card: selectedCard, sandbox, approvalPolicy })
      onCreated(session)
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  async function refreshProviders() {
    if (!onProvidersRefresh || checkingProvider) return
    setCheckingProvider(true)
    setError(null)
    try {
      const { data } = await api.providers('antigravity')
      onProvidersRefresh(data)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setCheckingProvider(false)
    }
  }

  if (pickingDirectory) {
    return (
      <DirectoryPickerSheet
        projects={projects}
        title={runnerName ? `选择工作目录 · ${runnerName}` : undefined}
        initialPath={cwd || initialCwd}
        onClose={() => setPickingDirectory(false)}
        onSelect={(path) => {
          setCwd(path)
          setPickingDirectory(false)
        }}
      />
    )
  }

  return (
    <Sheet
      wrapTitle={mobile}
      title={runnerName ? `新建会话 · ${runnerName}` : '新建会话'}
      onClose={onClose}
      dismissable={!busy}
      footer={
        <>
          {error && (
            <p role="alert" className="mb-2 text-xs text-destructive">
              {error}
            </p>
          )}
          <Button
            type="button"
            onClick={create}
            disabled={!cwd || busy || checkingProvider || unavailable}
            className={mobile ? 'tap min-h-12 w-full rounded-xl text-[15px]' : 'h-9 w-full text-sm'}
          >
            {busy ? '创建中…' : '开始'}
          </Button>
        </>
      }
    >
      <div className={mobile ? 'divide-y divide-border/70 px-4 pb-2' : 'space-y-3 px-5 pt-2 pb-4'}>
        {((providers?.length ?? 0) > 1 || (provider === 'antigravity' && showProviderStatus)) && (
          <Choice
            mobile={mobile}
            label="代理"
            value={selectedProvider?.displayName ?? provider}
            warning={showProviderStatus}
            hint={showProviderStatus ? (unavailable ? '不可用' : '未登录') : undefined}
          >
            <div className="grid grid-cols-2 gap-1.5">
              {providers?.map((p) => (
                <Option
                  mobile={mobile}
                  key={p.id}
                  selected={provider === p.id}
                  onClick={() => onProviderChange?.(p.id)}
                  label={p.displayName}
                  providerIcon={p.id}
                  hint={p.available ? (p.authenticated === false ? '未登录' : undefined) : '不可用'}
                  danger={!p.available || p.authenticated === false}
                />
              ))}
            </div>
            {selectedProvider?.detail && showProviderStatus && (
              <p className="mt-1.5 text-xs leading-relaxed text-warning">{selectedProvider.detail}</p>
            )}
            {provider === 'antigravity' && showProviderStatus && onProvidersRefresh && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-2"
                disabled={busy || checkingProvider}
                onClick={() => void refreshProviders()}
              >
                {checkingProvider ? '检测中…' : '重新检测代理'}
              </Button>
            )}
          </Choice>
        )}

        {mobile ? (
          <button
            type="button"
            className="flex w-full items-center gap-2 py-3 text-left"
            disabled={!initialCwd && !projects.length}
            onClick={() => setPickingDirectory(true)}
          >
            <span className="min-w-0 flex-1">
              <span className="block text-[15px]">工作目录</span>
              <span className="mt-1 block text-[13px] break-all text-muted-foreground">{cwd || '未选择目录'}</span>
            </span>
            <ChevronRight className="size-4 text-muted-foreground" />
          </button>
        ) : (
          <DesktopRow label="工作目录">
            <button
              type="button"
              title={[cwd, cwdHint].filter(Boolean).join('\n')}
              onClick={() => setPickingDirectory(true)}
              disabled={!initialCwd && !projects.length}
              className="flex h-9 w-full items-center gap-2 rounded-lg border border-input bg-secondary px-3 text-left hover:bg-accent disabled:opacity-50"
            >
              <FolderOpen className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate text-sm" dir="rtl">
                <bdi dir="ltr">{cwd || '未配置工作区'}</bdi>
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            </button>
          </DesktopRow>
        )}

        <div
          className={
            mobile
              ? 'grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 py-1 [&>div]:col-span-2 [&>button]:justify-end [&>button]:border-0 [&>button]:bg-transparent! [&>button>svg]:-rotate-90 [&>button>svg]:opacity-100 [&>button]:px-0 [&>button]:shadow-none'
              : 'grid grid-cols-[4rem_minmax(0,1fr)] items-center gap-3 [&>button]:h-9! [&>button]:rounded-lg [&>button]:text-sm [&>input]:h-9'
          }
          title={mobile ? undefined : model || '未指定时使用服务端默认模型'}
        >
          {mobile ? (
            <span className="text-[15px]">模型</span>
          ) : (
            <div className="text-sm text-muted-foreground">模型</div>
          )}
          {models.length > 0 ? (
            <SelectField
              value={model}
              onChange={setModel}
              disabled={modelsLoading}
              ariaLabel="选择模型"
              options={[
                { value: '', label: '默认模型' },
                ...models.map((item) => ({ value: item.id, label: item.displayName || item.id })),
              ]}
            />
          ) : (
            <Input
              value={model}
              onChange={(event) => setModel(event.target.value)}
              placeholder={unavailable ? '代理不可用' : modelsLoading ? '正在加载模型…' : '模型 ID（可选）'}
              disabled={modelsLoading || unavailable}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              className="h-12 rounded-xl font-mono text-base md:text-base"
            />
          )}
          {mobile && !unavailable && !models.length && (
            <div className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
              {modelsLoading ? '正在读取可用模型…' : '服务端未返回模型列表，将使用默认模型'}
            </div>
          )}
        </div>

        {usesPermissionCards(provider) ? (
          <Choice
            mobile={mobile}
            label="权限"
            value={PERMISSIONS[selectedCard].label}
            hint={permissionHint(selectedCard)}
            warning={selectedCard === 'unattended'}
          >
            <div className={mobile ? 'space-y-1.5' : 'grid grid-cols-3 gap-1.5'}>
              {cards.map((card) => (
                <Option
                  mobile={mobile}
                  key={card}
                  selected={selectedCard === card}
                  onClick={() => setCardPermission(card)}
                  label={PERMISSIONS[card].label}
                  hint={permissionHint(card)}
                  danger={card === 'unattended'}
                />
              ))}
              {fullAccessUnavailable && (
                <Option
                  mobile={mobile}
                  disabled
                  selected={false}
                  label={PERMISSIONS.unattended.label}
                  hint="当前执行机不可用"
                />
              )}
            </div>
          </Choice>
        ) : (
          <>
            <Choice
              mobile={mobile}
              label="权限范围"
              value={SANDBOXES.find((o) => o.value === sandbox)?.label}
              hint={SANDBOXES.find((o) => o.value === sandbox)?.hint}
              warning={sandbox === 'danger-full-access'}
            >
              <div className={mobile ? 'space-y-1.5' : 'grid grid-cols-3 gap-1.5'}>
                {SANDBOXES.map((option) => (
                  <Option
                    mobile={mobile}
                    key={option.value}
                    selected={sandbox === option.value}
                    onClick={() => setSandbox(option.value)}
                    label={option.label}
                    hint={option.hint}
                    danger={option.value === 'danger-full-access'}
                  />
                ))}
              </div>
            </Choice>

            <Choice
              mobile={mobile}
              label="授权策略"
              value={POLICIES.find((o) => o.value === approvalPolicy)?.label}
              hint={POLICIES.find((o) => o.value === approvalPolicy)?.hint}
              warning={approvalPolicy === 'never'}
            >
              <div className={mobile ? 'space-y-1.5' : 'grid grid-cols-3 gap-1.5'}>
                {POLICIES.map((option) => (
                  <Option
                    mobile={mobile}
                    key={option.value}
                    selected={approvalPolicy === option.value}
                    onClick={() => setApprovalPolicy(option.value)}
                    label={option.label}
                    hint={option.hint}
                  />
                ))}
              </div>
            </Choice>
          </>
        )}
      </div>
    </Sheet>
  )
}

function DesktopRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[4rem_minmax(0,1fr)] items-start gap-3">
      <span className="pt-2 text-sm text-muted-foreground">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  )
}

function Option({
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

function Choice({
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
  children: React.ReactNode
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
