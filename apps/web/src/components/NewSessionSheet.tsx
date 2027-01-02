import type {
  ApprovalPolicy,
  ModelInfo,
  Project,
  ProviderId,
  ProviderStatus,
  SandboxMode,
  SessionSummary,
} from '@aiveos/protocol'
import { ChevronRight, FolderOpen } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useRunnerApi } from '../lib/api'
import { watchModels } from '../lib/modelCache'
import { newSessionDefaults, saveSessionDefaults } from '../lib/newSessionDefaults'
import { PERMISSIONS, type PermissionCard, permissionCardsFor, usesPermissionCards } from '../lib/permission'
import { useRunnerId } from '../lib/runnerScope'
import DirectoryPickerSheet from './DirectoryPickerSheet'
import MobileNewSessionForm from './newSession/MobileNewSessionForm'
import {
  Choice,
  DesktopRow,
  defaultCard,
  Option,
  PERMISSION_HINTS,
  POLICIES,
  SANDBOXES,
} from './newSession/NewSessionControls'
import ProviderIcon from './ProviderIcon'
import SelectField from './SelectField'
import Sheet from './Sheet'
import { Button } from './ui/button'
import { Input } from './ui/input'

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
    const saved = newSessionDefaults(scope, provider)
    setModel(saved.model ?? '')
    setSandbox(SANDBOXES.find((option) => option.value === saved.sandbox)?.value ?? 'workspace-write')
    setApprovalPolicy(POLICIES.find((option) => option.value === saved.approvalPolicy)?.value ?? 'on-request')
    setCardPermission(saved.card ?? defaultCard(provider))
    if (unavailable) {
      setModels([])
      setModelsLoading(false)
      return
    }
    return watchModels(scope, provider, (data, pending) => {
      setModels(data)
      setModelsLoading(pending)
      if (data.length) setModel((current) => (data.some((item) => item.id === current) ? current : ''))
    })
  }, [provider, unavailable, scope])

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

  const summaryDir = cwd ? (cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? cwd) : '未选目录'
  const summaryPermission = usesPermissionCards(provider)
    ? PERMISSIONS[selectedCard].label
    : (SANDBOXES.find((o) => o.value === sandbox)?.label ?? '')
  const summaryDanger = usesPermissionCards(provider)
    ? selectedCard === 'unattended'
    : sandbox === 'danger-full-access' || approvalPolicy === 'never'

  return (
    <Sheet
      wrapTitle={mobile}
      title={runnerName ? `新建会话 · ${runnerName}` : '新建会话'}
      onClose={onClose}
      dismissable={!busy}
      footer={
        <>
          {error && (
            <p role="alert" className="mb-2 rounded-xl bg-destructive/15 px-3 py-2 text-xs text-destructive">
              {error}
            </p>
          )}
          {mobile && (
            <div className="mb-1.5 flex items-center justify-center gap-1.5 text-[11px] text-muted-foreground">
              <ProviderIcon provider={provider} className="size-3.5 shrink-0" />
              <span className="truncate font-medium text-foreground/85">
                {selectedProvider?.displayName ?? provider}
              </span>
              <span aria-hidden="true">·</span>
              <span className="max-w-[140px] truncate">{summaryDir}</span>
              {summaryPermission && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className={`shrink-0 ${summaryDanger ? 'font-medium text-warning' : ''}`}>
                    {summaryPermission}
                  </span>
                </>
              )}
            </div>
          )}
          <Button
            type="button"
            onClick={create}
            disabled={!cwd || busy || checkingProvider || unavailable}
            className={
              mobile
                ? 'tap min-h-11 w-full rounded-2xl bg-foreground/90 text-[15px] font-semibold text-background shadow-[0_6px_20px_rgba(0,0,0,0.35)] transition-[transform,background-color,opacity] active:scale-[0.985] hover:bg-foreground'
                : 'h-9 w-full text-sm'
            }
          >
            {busy ? '创建中…' : '开始'}
          </Button>
        </>
      }
    >
      {mobile ? (
        <MobileNewSessionForm
          provider={provider}
          providers={providers}
          selectedProvider={selectedProvider}
          onProviderChange={onProviderChange}
          onRefreshProviders={onProvidersRefresh ? () => void refreshProviders() : undefined}
          checkingProvider={checkingProvider}
          unavailable={unavailable}
          showProviderStatus={showProviderStatus}
          busy={busy}
          projects={projects}
          cwd={cwd}
          initialCwd={initialCwd}
          onCwdChange={setCwd}
          onOpenDirectoryPicker={() => setPickingDirectory(true)}
          model={model}
          models={models}
          modelsLoading={modelsLoading}
          onModelChange={setModel}
          cards={cards}
          selectedCard={selectedCard}
          fullAccessUnavailable={fullAccessUnavailable}
          permissionHint={permissionHint}
          onCardPermissionChange={setCardPermission}
          sandbox={sandbox}
          onSandboxChange={setSandbox}
          approvalPolicy={approvalPolicy}
          onApprovalPolicyChange={setApprovalPolicy}
        />
      ) : (
        <div className="space-y-3 px-5 pt-2 pb-4">
          {((providers?.length ?? 0) > 1 || (provider === 'antigravity' && showProviderStatus)) && (
            <Choice
              mobile={false}
              label="代理"
              value={selectedProvider?.displayName ?? provider}
              warning={showProviderStatus}
              hint={showProviderStatus ? (unavailable ? '不可用' : '未登录') : undefined}
            >
              <div className="grid grid-cols-2 gap-1.5">
                {providers?.map((p) => (
                  <Option
                    mobile={false}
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

          <div
            className="grid grid-cols-[4rem_minmax(0,1fr)] items-center gap-3 [&>button]:h-9! [&>button]:rounded-lg [&>button]:text-sm [&>input]:h-9"
            title={model || '未指定时使用服务端默认模型'}
          >
            <div className="text-sm text-muted-foreground">模型</div>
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
          </div>

          {usesPermissionCards(provider) ? (
            <Choice
              mobile={false}
              label="权限"
              value={PERMISSIONS[selectedCard].label}
              hint={permissionHint(selectedCard)}
              warning={selectedCard === 'unattended'}
            >
              <div className="grid grid-cols-3 gap-1.5">
                {cards.map((card) => (
                  <Option
                    mobile={false}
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
                    mobile={false}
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
                mobile={false}
                label="权限范围"
                value={SANDBOXES.find((o) => o.value === sandbox)?.label}
                hint={SANDBOXES.find((o) => o.value === sandbox)?.hint}
                warning={sandbox === 'danger-full-access'}
              >
                <div className="grid grid-cols-3 gap-1.5">
                  {SANDBOXES.map((option) => (
                    <Option
                      mobile={false}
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
                mobile={false}
                label="授权策略"
                value={POLICIES.find((o) => o.value === approvalPolicy)?.label}
                hint={POLICIES.find((o) => o.value === approvalPolicy)?.hint}
                warning={approvalPolicy === 'never'}
              >
                <div className="grid grid-cols-3 gap-1.5">
                  {POLICIES.map((option) => (
                    <Option
                      mobile={false}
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
      )}
    </Sheet>
  )
}
