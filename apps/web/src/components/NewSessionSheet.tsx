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
import Field from './Field'
import SelectField from './SelectField'
import { useRunnerApi } from '../lib/api'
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
  onCwdChange,
  onClose,
  onCreated,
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
  onCwdChange?: (cwd: string) => void
  onClose: () => void
  onCreated: (session: SessionSummary) => void
  runnerName?: string
}) {
  const api = useRunnerApi()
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
  const selectedCard = cards.includes(cardPermission) ? cardPermission : 'ask'

  useEffect(() => {
    let cancelled = false
    setModelsLoading(!unavailable)
    setModels([])
    // Model ids are provider-specific, so a selection made for the previous
    // agent is meaningless here and would otherwise be sent as-is. Reset to
    // "默认模型" and let the server choose.
    setModel('')
    // A card from the previous provider may not exist in the new list (Claude's
    // 自动判断 is not offered for opencode/Codex); start from that provider's
    // default, which is Claude's 自动判断 and the safe rung elsewhere.
    setCardPermission(defaultCard(provider))
    if (unavailable) return
    api
      .models(provider)
      .then((res) => !cancelled && setModels(res.data))
      // A provider that cannot enumerate models is not a reason to block
      // session creation — the server picks its own default.
      .catch(() => undefined)
      .finally(() => !cancelled && setModelsLoading(false))
    return () => {
      cancelled = true
    }
  }, [api, provider, unavailable])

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
          onCwdChange?.(path)
          setPickingDirectory(false)
        }}
      />
    )
  }

  return (
    <Sheet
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
            className="tap h-auto w-full py-3 text-[15px]"
          >
            {busy ? '创建中…' : '开始'}
          </Button>
        </>
      }
    >
      <div className="space-y-5 px-4 pt-2 pb-4">
        {((providers?.length ?? 0) > 1 || (provider === 'antigravity' && showProviderStatus)) && (
          <Field label="代理">
            <div className="grid grid-cols-2 gap-1.5">
              {providers?.map((p) => (
                <Option
                  key={p.id}
                  selected={provider === p.id}
                  onClick={() => onProviderChange?.(p.id)}
                  label={p.displayName}
                  providerIcon={p.id}
                  hint={p.available ? (p.authenticated === false ? '未登录' : '可用') : '不可用'}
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
          </Field>
        )}

        <Field label="工作目录">
          <button
            type="button"
            onClick={() => setPickingDirectory(true)}
            disabled={!initialCwd && !projects.length}
            className="tap flex min-h-12 w-full items-center justify-start gap-3 rounded-xl bg-secondary px-3.5 py-3 text-left disabled:opacity-50"
          >
            <FolderOpen className="size-5 shrink-0 text-primary" />
            <span className="min-w-0 flex-1 truncate text-[15px] text-foreground">
              {cwd ? cwd.split(/[\\/]/).filter(Boolean).at(-1) : '未配置工作区'}
            </span>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
          </button>
          <div className="mt-1.5 flex min-w-0 items-start gap-1.5 text-[11px] leading-relaxed text-muted-foreground">
            <span className="mt-0.5 shrink-0 text-primary">●</span>
            <span className="min-w-0">
              <span className="block truncate font-mono text-muted-foreground">{cwd || '未选择目录'}</span>
              <span className="block">{cwdHint}</span>
            </span>
          </div>
        </Field>

        <Field label="模型">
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
          {!unavailable && (
            <div className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
              {modelsLoading
                ? '正在读取可用模型…'
                : models.length > 0
                  ? model || '由服务端决定默认模型'
                  : '服务端未返回模型列表，将使用默认模型'}
            </div>
          )}
        </Field>

        {usesPermissionCards(provider) ? (
          <Field label="权限">
            <div className="space-y-1.5">
              {cards.map((card) => (
                <Option
                  key={card}
                  selected={selectedCard === card}
                  onClick={() => setCardPermission(card)}
                  label={PERMISSIONS[card].label}
                  hint={
                    provider === 'antigravity' && card === 'auto'
                      ? '自动接受编辑，安全命令由 CLI 判断，风险操作仍可要求确认'
                      : provider === 'antigravity' && card === 'unattended'
                        ? '使用 CLI 的免审批模式，仍遵循执行机的权限规则'
                        : PERMISSION_HINTS[card]
                  }
                  danger={card === 'unattended'}
                />
              ))}
              {fullAccessUnavailable && (
                <Option disabled selected={false} label={PERMISSIONS.unattended.label} hint="当前执行机不可用" />
              )}
            </div>
          </Field>
        ) : (
          <>
            <Field label="权限范围">
              <div className="space-y-1.5">
                {SANDBOXES.map((option) => (
                  <Option
                    key={option.value}
                    selected={sandbox === option.value}
                    onClick={() => setSandbox(option.value)}
                    label={option.label}
                    hint={option.hint}
                    danger={option.value === 'danger-full-access'}
                  />
                ))}
              </div>
            </Field>

            <Field label="授权策略">
              <div className="space-y-1.5">
                {POLICIES.map((option) => (
                  <Option
                    key={option.value}
                    selected={approvalPolicy === option.value}
                    onClick={() => setApprovalPolicy(option.value)}
                    label={option.label}
                    hint={option.hint}
                  />
                ))}
              </div>
            </Field>
          </>
        )}
      </div>
    </Sheet>
  )
}

/**
 * A two-line radio card. Kept hand-rolled rather than expressed as a `Button`:
 * the base button centres its content and refuses to wrap, which is the
 * opposite of what a full-width option row with a hint needs. `ui/radio-group`
 * would be the shadcn answer, but nothing else in the app uses a radio group
 * yet and vendoring it for one screen is scope this migration does not need.
 */
function Option({
  selected,
  onClick,
  label,
  hint,
  mono,
  danger,
  providerIcon,
  disabled,
}: {
  selected: boolean
  onClick?: () => void
  label: string
  hint?: string
  mono?: boolean
  danger?: boolean
  providerIcon?: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onClick}
      className={`flex w-full items-start gap-2 rounded-lg border px-3 py-2.5 text-left disabled:opacity-60 ${
        selected ? 'border-primary bg-primary/10' : 'border-border bg-secondary active:bg-raised'
      }`}
    >
      {providerIcon && <ProviderIcon provider={providerIcon} className="mt-0.5 size-5" />}
      <span className="min-w-0 flex-1">
        <span className={`block truncate text-[14px] ${danger && selected ? 'text-destructive' : 'text-foreground'}`}>
          {label}
        </span>
        {hint && (
          <span className={`mt-0.5 block text-[11px] text-muted-foreground ${mono ? 'font-mono' : ''}`}>{hint}</span>
        )}
      </span>
      {selected && <span className="mt-0.5 shrink-0 text-primary">✓</span>}
    </button>
  )
}
