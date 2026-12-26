import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Check,
  ChevronRight,
  Download,
  HardDrive,
  LoaderCircle,
  MoreVertical,
  Pencil,
  Plus,
  Server,
  Trash2,
  X,
} from 'lucide-react'
import type {
  AgentProfile,
  AgentProfilesResponse,
  AgentProfileId,
  ModelInfo,
  NativeAgentProfile,
} from '@aiveos/protocol'
import { useRunnerApi } from '../lib/api'
import { cachedModels, refreshModels } from '../lib/modelCache'
import { useRunnerId } from '../lib/runnerScope'
import { clearProviderSnapshot } from '../lib/providerSnapshot'
import { agentProfileErrorLabel } from '../lib/agentProfileErrors'
import { DEFAULT_NATIVE_PROFILE_LABEL, nativeProfileLabel } from '../lib/currentProvider'
import AntigravityNativeLoginSheet from './AntigravityNativeLoginSheet'
import SelectField from './SelectField'
import Sheet from './Sheet'
import { Button } from './ui/button'
import { Input } from './ui/input'

const AGENT_NAMES: Record<AgentProfileId, string> = {
  codex: 'Codex',
  claude: 'Claude',
  opencode: 'OpenCode',
  antigravity: 'Antigravity',
}

function isNative(profile?: AgentProfile): profile is NativeAgentProfile {
  return Boolean(profile && 'sourcePath' in profile)
}

type Panel =
  | { kind: 'native-login' }
  | { kind: 'edit'; profile?: AgentProfile }
  | { kind: 'menu'; profile: AgentProfile }
  | { kind: 'delete'; profile: AgentProfile }
  | { kind: 'activate'; profile?: AgentProfile }

const EMPTY_DATA: AgentProfilesResponse = {
  data: { codex: [], claude: [], opencode: [], antigravity: [] },
  active: { codex: null, claude: null, opencode: null, antigravity: null },
}

function editorSnapshot(
  name: string,
  baseUrl: string,
  model: string,
  providerId: string,
  aliases: Record<string, string>,
  models: string[],
  contextWindows: Record<string, number>,
) {
  return JSON.stringify([
    name.trim(),
    baseUrl.trim(),
    model.trim(),
    providerId,
    Object.entries(aliases)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => [key, value.trim()]),
    [...models].sort(),
    Object.entries(contextWindows).sort(([a], [b]) => a.localeCompare(b)),
  ])
}

export default function AgentProfilesSection({
  agent: selected,
  onChanged,
}: {
  agent: AgentProfileId
  onChanged?: () => void
}) {
  const api = useRunnerApi()
  const runnerId = useRunnerId()
  const [data, setData] = useState<AgentProfilesResponse>(EMPTY_DATA)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [panel, setPanel] = useState<Panel | null>(null)
  const [name, setName] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [model, setModel] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [clearKey, setClearKey] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [providerId, setProviderId] = useState('')
  const [modelAliases, setModelAliases] = useState<Record<string, string>>({})
  const [refreshResult, setRefreshResult] = useState<'success' | 'failed'>()
  const [providerModels, setProviderModels] = useState<string[]>([])
  const [modelContextWindows, setModelContextWindows] = useState<Record<string, number>>({})
  const [newModel, setNewModel] = useState('')
  const [fetchingModels, setFetchingModels] = useState(false)
  const modelFetchId = useRef(0)
  const [modelFetchError, setModelFetchError] = useState<string | null>(null)
  const [editingKey, setEditingKey] = useState(false)
  const [confirmClearKey, setConfirmClearKey] = useState(false)
  const [initialValues, setInitialValues] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const result = await api.agentProfiles()
      if (selected === 'antigravity' && !Array.isArray(result.data.antigravity)) {
        setLoaded(false)
        throw new Error('请更新当前执行机以使用 Antigravity 供应商配置。')
      }
      setData(result)
      setLoaded(true)
      setError(null)
    } catch (err) {
      setError(agentProfileErrorLabel(err))
    } finally {
      setLoading(false)
    }
  }, [api, selected])

  useEffect(() => {
    void load()
  }, [load])

  const agentName = AGENT_NAMES[selected]
  const profiles = data.data[selected] ?? []
  const limitation = data.limitations?.[selected]
  const native = data.native?.[selected]
  const nativeLabel = native ? nativeProfileLabel(native.name) : DEFAULT_NATIVE_PROFILE_LABEL
  const nativeEditor = panel?.kind === 'edit' && isNative(panel.profile) ? panel.profile : undefined
  const selectedProvider = nativeEditor?.providers.find((provider) => provider.id === providerId)
  const savedKey =
    nativeEditor && selectedProvider ? selectedProvider.hasApiKey : panel?.kind === 'edit' && panel.profile?.hasApiKey
  const keyEditable = !nativeEditor || nativeEditor.providerId !== providerId || nativeEditor.keyEditable
  const canFetchModels =
    selected === 'antigravity'
      ? Boolean(baseUrl.trim() || apiKey.trim() || (savedKey && !clearKey))
      : Boolean((panel?.kind === 'edit' && panel.profile) || baseUrl.trim())
  const changed = Boolean(
    panel?.kind === 'edit' &&
      (!panel.profile ||
        clearKey ||
        apiKey.trim() ||
        editorSnapshot(name, baseUrl, model, providerId, modelAliases, providerModels, modelContextWindows) !==
          initialValues),
  )
  const connectionChanged =
    panel?.kind === 'edit' && (baseUrl.trim() !== (panel.profile?.baseUrl ?? '') || clearKey || Boolean(apiKey.trim()))

  function edit(profile?: AgentProfile) {
    modelFetchId.current++
    setFetchingModels(false)
    setRefreshResult(undefined)
    const profileName = isNative(profile) ? nativeProfileLabel(profile.name) : (profile?.name ?? '')
    const aliases = isNative(profile) ? { ...profile.modelAliases } : {}
    const models = isNative(profile)
      ? profile.providerId
        ? (profile.providers.find((item) => item.id === profile.providerId)?.models ?? [])
        : []
      : [...new Set([...(profile?.models ?? []), ...(profile?.model ? [profile.model] : [])])]
    setInitialValues(
      editorSnapshot(
        profileName,
        profile?.baseUrl ?? '',
        profile?.model ?? '',
        isNative(profile) ? (profile.providerId ?? '') : '',
        aliases,
        models,
        isNative(profile) ? {} : { ...(profile?.modelContextWindows ?? {}) },
      ),
    )
    setEditingKey(false)
    setConfirmClearKey(false)
    setName(profileName)
    setBaseUrl(profile?.baseUrl ?? '')
    setApiKey('')
    setModel(profile?.model ?? '')
    setShowKey(false)
    setClearKey(false)
    setProviderId(isNative(profile) ? (profile.providerId ?? '') : '')
    setModelAliases(isNative(profile) ? { ...profile.modelAliases } : {})
    setProviderModels(models)
    setModelContextWindows(isNative(profile) ? {} : { ...(profile?.modelContextWindows ?? {}) })
    setNewModel('')
    setModelFetchError(null)
    setError(null)
    setPanel({ kind: 'edit', profile })
  }

  async function action(run: () => Promise<AgentProfilesResponse>, close = true) {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const updated = await run()
      setData(updated)
      modelFetchId.current++
      setFetchingModels(false)
      setRefreshResult(undefined)
      if (data.active[selected] !== updated.active[selected] || (panel?.kind === 'edit' && panel.profile?.active))
        clearProviderSnapshot(runnerId, selected)
      onChanged?.()
      if (close) setPanel(null)
    } catch (err) {
      setError(agentProfileErrorLabel(err))
    } finally {
      setBusy(false)
    }
  }

  const currentCodex =
    nativeEditor?.active && selected === 'codex' && providerId === (nativeEditor.providerId ?? '') && !connectionChanged
  const currentModels = cachedModels(runnerId, selected)
  const refreshError =
    refreshResult === 'failed'
      ? currentModels.length
        ? `拉取失败，继续使用缓存中的 ${currentModels.length} 个模型。`
        : `拉取失败，请检查 ${agentName} 服务和供应商配置。`
      : undefined

  async function fetchCurrentModels() {
    if (busy || fetchingModels || (panel?.kind === 'edit' && !currentCodex)) return
    const id = ++modelFetchId.current
    setFetchingModels(true)
    setRefreshResult(undefined)
    try {
      await refreshModels(runnerId, selected)
      if (id === modelFetchId.current) setRefreshResult('success')
    } catch {
      if (id === modelFetchId.current) setRefreshResult('failed')
    } finally {
      if (id === modelFetchId.current) setFetchingModels(false)
    }
  }

  async function fetchModels() {
    if (fetchingModels || busy || panel?.kind !== 'edit' || isNative(panel.profile)) return
    if (!canFetchModels) return
    const fetchId = ++modelFetchId.current
    setFetchingModels(true)
    setModelFetchError(null)
    try {
      const draft = {
        baseUrl: baseUrl.trim(),
        ...(clearKey ? { apiKey: '' } : apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      }
      const result = panel.profile
        ? await api.fetchAgentProfileModels(selected, panel.profile.id, connectionChanged ? draft : undefined)
        : await api.fetchUnsavedAgentProfileModels(selected, draft)
      if (fetchId !== modelFetchId.current) return
      const fetched = result.data.map((item) => item.id).filter(Boolean)
      const fetchedContextWindows = Object.fromEntries(
        result.data
          .filter((item): item is ModelInfo & { contextWindow: number } => Boolean(item.contextWindow))
          .map((item) => [item.id, item.contextWindow]),
      )
      setProviderModels((current) => [...new Set([...current, ...fetched])].slice(0, 100))
      setModelContextWindows((current) => ({ ...current, ...fetchedContextWindows }))
      if (!model.trim() && fetched.length === 1) setModel(fetched[0])
    } catch (err) {
      if (fetchId === modelFetchId.current) setModelFetchError(agentProfileErrorLabel(err))
    } finally {
      if (fetchId === modelFetchId.current) setFetchingModels(false)
    }
  }

  function save() {
    if (busy || fetchingModels || !changed || panel?.kind !== 'edit' || (!nativeEditor && !name.trim())) return
    const models = [...new Set([...providerModels, ...(model.trim() ? [model.trim()] : [])])]
    const nextName = name.trim()
    const body = {
      name: nativeEditor && nextName === nativeProfileLabel(nativeEditor.name) ? nativeEditor.name : nextName,
      baseUrl: baseUrl.trim(),
      model: model.trim(),
      ...(clearKey ? { apiKey: '' } : apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      ...(nativeEditor
        ? {
            revision: nativeEditor.revision,
            ...(providerId ? { providerId } : {}),
            modelAliases,
            ...(selected === 'opencode' ? { models: providerModels } : {}),
          }
        : {
            models,
            modelContextWindows: Object.fromEntries(
              Object.entries(modelContextWindows).filter(([id]) => models.includes(id)),
            ),
          }),
    }
    void action(() =>
      panel.profile ? api.updateAgentProfile(selected, panel.profile.id, body) : api.createAgentProfile(selected, body),
    )
  }

  return (
    <section aria-label={`${agentName} 供应商配置`}>
      <h2 className="mb-2 text-xs font-medium text-muted-foreground">供应商配置</h2>
      <div>
        {loading ? (
          <div className="flex items-center justify-center gap-2 px-4 py-7 text-xs text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin" /> 读取配置中…
          </div>
        ) : !loaded ? (
          <p className="px-4 py-6 text-center text-xs text-muted-foreground">配置读取失败，请重试。</p>
        ) : profiles.length || native ? (
          <div className="divide-y divide-border/50">
            {native && (
              <div className="flex min-w-0 items-center gap-3 py-3">
                <HardDrive aria-hidden="true" strokeWidth={1.5} className="size-5 shrink-0 text-muted-foreground" />
                <button
                  type="button"
                  onClick={() => (selected === 'antigravity' ? setPanel({ kind: 'native-login' }) : edit(native))}
                  disabled={busy || Boolean(native.error)}
                  className="min-h-11 min-w-0 flex-1 text-left focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
                  aria-label={`${selected === 'antigravity' ? '查看' : '编辑'} ${nativeLabel}`}
                  aria-describedby={selected === 'antigravity' ? 'antigravity-native-login-description' : undefined}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 truncate text-[15px] font-medium text-foreground">{nativeLabel}</span>
                    {native.active && !limitation && (
                      <span className="shrink-0 rounded-full bg-success/10 px-2 py-0.5 text-[10px] text-success">
                        当前使用
                      </span>
                    )}
                  </span>
                  {selected === 'antigravity' && (
                    <span
                      id="antigravity-native-login-description"
                      className="mt-1 block text-xs text-muted-foreground"
                    >
                      使用原生 agy 完成或复用 Google 账号登录
                    </span>
                  )}
                </button>
                {selected === 'antigravity' && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => setPanel({ kind: 'native-login' })}
                    className="h-11 px-3 text-[13px] text-primary"
                  >
                    Google 登录
                  </Button>
                )}
                {!native.active && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy || Boolean(limitation)}
                    onClick={() => {
                      setError(null)
                      setPanel({ kind: 'activate', profile: native })
                    }}
                    className="h-11 px-3 text-[13px] text-primary"
                  >
                    启用
                  </Button>
                )}
                {native.error && <span className="text-xs text-destructive">读取失败</span>}
              </div>
            )}
            {profiles.map((profile) => (
              <div key={profile.id} className="flex min-w-0 items-center gap-3 py-3">
                <Server aria-hidden="true" strokeWidth={1.5} className="size-5 shrink-0 text-muted-foreground" />
                <button
                  type="button"
                  onClick={() => edit(profile)}
                  className="min-h-11 min-w-0 flex-1 rounded-lg text-left focus-visible:outline-2 focus-visible:outline-ring"
                  aria-label={`编辑 ${profile.name}`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 truncate text-[15px] font-medium text-foreground">{profile.name}</span>
                    {profile.active && !limitation && (
                      <span className="shrink-0 rounded-full bg-success/10 px-2 py-0.5 text-[10px] text-success">
                        当前使用
                      </span>
                    )}
                  </span>
                </button>
                {!profile.active && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy || Boolean(limitation)}
                    onClick={() => {
                      setError(null)
                      setPanel({ kind: 'activate', profile })
                    }}
                    className="h-11 px-3 text-[13px] text-primary"
                  >
                    启用
                  </Button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setError(null)
                    setPanel({ kind: 'menu', profile })
                  }}
                  className="tap min-h-11 w-11 shrink-0 rounded-xl text-muted-foreground"
                  aria-label={`${profile.name} 的操作`}
                >
                  <MoreVertical className="mx-auto size-4" />
                </button>
              </div>
            ))}
          </div>
        ) : null}

        <div className="py-2">
          <Button
            type="button"
            variant="ghost"
            onClick={() => edit()}
            disabled={loading || busy || !loaded}
            className="-ml-2 h-11 justify-start px-2 text-sm text-primary"
          >
            <Plus className="size-4" /> 添加供应商
          </Button>
          {limitation && <p className="mt-2 text-xs text-warning">{agentProfileErrorLabel(limitation)}</p>}
        </div>
        {error && !panel && (
          <p role="alert" className="px-4 pb-3 text-xs text-destructive">
            {error}{' '}
            <button type="button" onClick={() => void load()} className="underline">
              重试
            </button>
          </p>
        )}
      </div>

      <div className="space-y-2 border-t border-border/50 pt-4">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <h3 className="text-[13px] text-foreground">模型与思考强度</h3>
            <p className="mt-1 text-xs text-muted-foreground">按当前配置拉取，结果缓存 2 小时。</p>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={fetchingModels || busy}
            onClick={() => void fetchCurrentModels()}
          >
            {fetchingModels ? <LoaderCircle className="size-4 animate-spin" /> : <Download className="size-4" />}
            {fetchingModels ? '拉取中…' : '拉取模型'}
          </Button>
        </div>
        {refreshError ? (
          <p role="alert" className={currentModels.length ? 'text-xs text-warning' : 'text-xs text-destructive'}>
            {refreshError}
          </p>
        ) : refreshResult === 'success' && currentModels.length > 0 ? (
          <p role="status" className="text-xs text-success">
            已更新 {currentModels.length} 个模型。
          </p>
        ) : null}
      </div>

      {panel?.kind === 'native-login' && (
        <AntigravityNativeLoginSheet
          title={nativeLabel}
          nativeActive={Boolean(native?.active)}
          onClose={() => setPanel(null)}
          onAuthChanged={() => {
            clearProviderSnapshot(runnerId, 'antigravity')
            onChanged?.()
          }}
        />
      )}
      {panel?.kind === 'edit' && (
        <Sheet
          title={nativeEditor ? `${agentName} 配置` : `${panel.profile ? '编辑' : '添加'} ${agentName} 供应商`}
          className="sm:inset-x-6 sm:bottom-6 sm:rounded-2xl"
          onClose={() => setPanel(null)}
          dismissable={!busy}
          footer={
            <div className="space-y-3">
              {error && (
                <p role="alert" className="text-xs text-destructive">
                  {error}
                </p>
              )}
              {panel.profile?.active && changed && (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {nativeEditor && limitation
                    ? '保存后需在外部服务中重新加载配置。'
                    : selected === 'claude'
                      ? '新配置从下一回合生效。'
                      : selected === 'antigravity'
                        ? '更改接口、密钥或模型会重新连接 CLI，请在当前回合结束后保存这些更改。'
                        : '保存将重启服务，中断正在进行的回合。'}
                </p>
              )}
              <Button
                type="submit"
                form="agent-profile-editor"
                disabled={
                  busy ||
                  fetchingModels ||
                  !changed ||
                  !name.trim() ||
                  Boolean(!nativeEditor && panel.profile?.active && limitation)
                }
                className="h-12 w-full rounded-xl text-sm"
              >
                {busy ? (
                  <>
                    <LoaderCircle className="size-4 animate-spin" /> 保存中…
                  </>
                ) : panel.profile ? (
                  '保存'
                ) : (
                  '添加供应商'
                )}
              </Button>
            </div>
          }
        >
          <form
            id="agent-profile-editor"
            onSubmit={(event) => {
              event.preventDefault()
              save()
            }}
            className="px-4 pt-3 pb-5"
          >
            <fieldset disabled={busy || fetchingModels} className="m-0 min-w-0 space-y-5 border-0 p-0">
              <label htmlFor="agent-profile-name" className="block space-y-2 text-xs text-muted-foreground">
                <span>
                  配置名称 <span className="text-destructive">*</span>
                </span>
                <Input
                  id="agent-profile-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="例如：公司网关、个人 API"
                  maxLength={100}
                  required
                  className="h-12 rounded-xl text-base md:text-base"
                />
              </label>
              {nativeEditor && nativeEditor.providers.length > 0 && (
                <div className="space-y-2 text-xs text-muted-foreground">
                  <span>供应商</span>
                  <SelectField
                    value={providerId}
                    onChange={(id) => {
                      const provider = nativeEditor.providers.find((item) => item.id === id)
                      setRefreshResult(undefined)
                      setModelFetchError(null)
                      setProviderId(id)
                      setBaseUrl(provider?.baseUrl ?? '')
                      setModel(id === nativeEditor.providerId ? (nativeEditor.model ?? '') : '')
                      setProviderModels(provider?.models ?? [])
                      setApiKey('')
                      setShowKey(false)
                      setClearKey(false)
                      setEditingKey(false)
                      setConfirmClearKey(false)
                    }}
                    options={nativeEditor.providers.map((provider) => ({ value: provider.id, label: provider.name }))}
                    ariaLabel="供应商"
                    disabled={busy}
                  />
                </div>
              )}
              <label htmlFor="agent-profile-model" className="block space-y-2 text-xs text-muted-foreground">
                <span>默认模型</span>
                <Input
                  value={model}
                  id="agent-profile-model"
                  onChange={(event) => setModel(event.target.value)}
                  placeholder="留空使用默认模型"
                  list={selectedProvider ? 'agent-native-models' : undefined}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  className="h-12 rounded-xl font-mono text-base md:text-base"
                />
              </label>
              {nativeEditor && selected === 'codex' && (
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 text-xs text-muted-foreground">
                      {!nativeEditor.active
                        ? '启用此配置后可获取模型'
                        : !currentCodex
                          ? '保存供应商配置后可获取模型'
                          : currentModels.length
                            ? `共 ${currentModels.length} 个模型，点击设为默认`
                            : '从当前 Codex 读取可用模型'}
                    </span>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={!currentCodex || fetchingModels || busy}
                      onClick={() => void fetchCurrentModels()}
                    >
                      {fetchingModels ? '获取中…' : '获取模型列表'}
                    </Button>
                  </div>
                  {currentCodex && refreshError && (
                    <p
                      role="alert"
                      className={currentModels.length ? 'text-xs text-warning' : 'text-xs text-destructive'}
                    >
                      {refreshError}
                    </p>
                  )}
                  {currentCodex && currentModels.length > 0 && (
                    <div className="max-h-56 overflow-y-auto rounded-xl border border-border">
                      {currentModels.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          aria-pressed={model === item.id}
                          onClick={() => setModel(item.id)}
                          className="block min-h-10 w-full break-all px-3 text-left font-mono text-xs hover:bg-secondary aria-pressed:bg-primary/10 aria-pressed:text-primary"
                        >
                          {item.id}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <label htmlFor="agent-profile-base-url" className="block space-y-2 text-xs text-muted-foreground">
                <span>接口地址</span>
                <Input
                  value={baseUrl}
                  id="agent-profile-base-url"
                  onChange={(event) => setBaseUrl(event.target.value)}
                  placeholder={
                    selected === 'antigravity'
                      ? 'https://generativelanguage.googleapis.com'
                      : selected === 'claude'
                        ? 'https://api.anthropic.com'
                        : 'https://api.example.com/v1'
                  }
                  inputMode="url"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  className="h-12 rounded-xl font-mono text-base md:text-base"
                />
                {selected === 'antigravity' && <span>留空使用 Google 官方 Gemini 接口</span>}
              </label>
              <div className="space-y-2">
                <div className="flex min-h-6 items-center justify-between gap-2">
                  <label
                    htmlFor={keyEditable && !clearKey && (!savedKey || editingKey) ? 'agent-profile-key' : undefined}
                    className="text-xs text-muted-foreground"
                  >
                    API Key
                  </label>
                  {editingKey && savedKey && (
                    <button
                      type="button"
                      className="min-h-11 px-2 text-xs text-muted-foreground"
                      onClick={() => {
                        setEditingKey(false)
                        setApiKey('')
                        setShowKey(false)
                      }}
                    >
                      取消更换
                    </button>
                  )}
                </div>
                {clearKey ? (
                  <div
                    role="status"
                    className="flex min-h-12 items-center justify-between gap-2 rounded-xl bg-secondary/50 px-3"
                  >
                    <span className="text-sm text-muted-foreground">保存后移除密钥</span>
                    <button
                      type="button"
                      onClick={() => setClearKey(false)}
                      className="min-h-11 px-2 text-sm text-primary"
                    >
                      撤销
                    </button>
                  </div>
                ) : !keyEditable || (savedKey && !editingKey) ? (
                  <div className="flex min-h-12 items-center justify-between gap-2 rounded-xl bg-secondary/50 px-3">
                    <span className="flex items-center gap-2 text-sm">
                      <Check className="size-4 text-muted-foreground" />
                      {!keyEditable ? '由环境变量管理' : '已配置密钥'}
                    </span>
                    {keyEditable && (
                      <button
                        type="button"
                        onClick={() => setEditingKey(true)}
                        className="min-h-11 px-2 text-sm text-primary"
                      >
                        更换
                      </button>
                    )}
                  </div>
                ) : (
                  <>
                    <div className="relative">
                      <Input
                        id="agent-profile-key"
                        type={showKey ? 'text' : 'password'}
                        value={apiKey}
                        onChange={(event) => setApiKey(event.target.value)}
                        placeholder={savedKey ? '输入新密钥' : '输入 API Key'}
                        autoComplete="new-password"
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        className="h-12 rounded-xl pr-16 font-mono text-base md:text-base"
                      />
                      <button
                        type="button"
                        onClick={() => setShowKey(!showKey)}
                        aria-label={showKey ? '隐藏密钥' : '显示密钥'}
                        className="absolute inset-y-0 right-0 min-w-12 px-3 text-xs text-muted-foreground"
                      >
                        {showKey ? '隐藏' : '显示'}
                      </button>
                    </div>
                    <p className="text-xs text-muted-foreground">密钥仅保存在执行机器上。</p>
                  </>
                )}
              </div>
              {(!nativeEditor || selected === 'opencode') && (
                <details className="group rounded-xl border border-border/70">
                  <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-3 text-sm [&::-webkit-details-marker]:hidden">
                    <span className="flex-1">模型管理</span>
                    <span className="text-xs text-muted-foreground">{providerModels.length} 个</span>
                    <ChevronRight className="size-4 text-muted-foreground transition-transform group-open:rotate-90" />
                  </summary>
                  <div className="space-y-3 px-3 pb-3">
                    {!nativeEditor && (
                      <div className="flex items-center gap-2 rounded-xl bg-secondary/40 p-2">
                        <Download className="size-4 shrink-0 text-primary" />
                        <span className="min-w-0 flex-1 text-xs text-muted-foreground">
                          {selected === 'antigravity' && !canFetchModels
                            ? '填写接口地址或 API Key 后获取模型列表'
                            : panel.profile
                              ? '从供应商同步可用模型'
                              : '获取供应商的可用模型列表'}
                        </span>
                        <Button
                          type="button"
                          variant="secondary"
                          className="h-10 shrink-0 rounded-lg px-3 text-xs"
                          disabled={!canFetchModels || fetchingModels || busy}
                          onClick={() => void fetchModels()}
                        >
                          {fetchingModels ? <LoaderCircle className="size-4 animate-spin" /> : '获取模型列表'}
                        </Button>
                      </div>
                    )}
                    {modelFetchError && <p className="text-xs text-destructive">{modelFetchError}</p>}
                    <p className="text-xs text-muted-foreground">点选模型设为默认，最多添加 100 个。</p>
                    {providerModels.length > 0 ? (
                      <div className="divide-y divide-border/60">
                        {providerModels.map((value) => (
                          <div key={value} className="flex min-w-0 items-center gap-1">
                            <button
                              type="button"
                              className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left"
                              onClick={() => setModel(value)}
                              aria-label={`设为默认模型 ${value}`}
                              aria-pressed={model === value}
                            >
                              <span
                                className={`min-w-0 flex-1 break-all font-mono text-sm ${model === value ? 'text-primary' : 'text-foreground/80'}`}
                              >
                                {value}
                              </span>
                              {model === value && <Check className="size-4 shrink-0 text-primary" />}
                            </button>
                            <button
                              type="button"
                              className="tap size-11 shrink-0 rounded-lg text-muted-foreground hover:text-destructive"
                              onClick={() => {
                                setProviderModels((current) => current.filter((item) => item !== value))
                                if (model === value) setModel('')
                              }}
                              aria-label={`移除模型 ${value}`}
                            >
                              <X className="size-4" />
                            </button>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="py-3 text-center text-xs text-muted-foreground">暂无模型，获取列表或手动添加。</p>
                    )}
                    <div className="flex gap-2">
                      <Input
                        value={newModel}
                        onChange={(event) => setNewModel(event.target.value)}
                        placeholder="输入模型 ID"
                        aria-label="新模型 ID"
                        className="h-12 min-w-0 flex-1 rounded-xl font-mono text-base md:text-base"
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        onKeyDown={(event) => {
                          if (event.key !== 'Enter') return
                          event.preventDefault()
                          const value = newModel.trim()
                          if (value && !providerModels.includes(value) && providerModels.length < 100) {
                            setProviderModels((current) => [...current, value])
                            setModel(value)
                            setNewModel('')
                          }
                        }}
                      />
                      <Button
                        type="button"
                        variant="secondary"
                        className="h-12 shrink-0 rounded-xl px-3"
                        disabled={
                          !newModel.trim() || providerModels.includes(newModel.trim()) || providerModels.length >= 100
                        }
                        onClick={() => {
                          const value = newModel.trim()
                          if (!value || providerModels.includes(value) || providerModels.length >= 100) return
                          setProviderModels((current) => [...current, value])
                          setModel(value)
                          setNewModel('')
                        }}
                        aria-label="添加模型"
                      >
                        <Plus className="size-4" />
                      </Button>
                    </div>
                  </div>
                </details>
              )}
              {selectedProvider && (
                <datalist id="agent-native-models">
                  {(currentCodex
                    ? currentModels.map((item) => item.id)
                    : selected === 'opencode'
                      ? providerModels
                      : selectedProvider.models
                  ).map((value) => (
                    <option key={value} value={value} />
                  ))}
                </datalist>
              )}
              <details className="group border-t border-border/70">
                <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between text-sm text-muted-foreground [&::-webkit-details-marker]:hidden">
                  高级设置
                  <ChevronRight className="size-4 transition-transform group-open:rotate-90" />
                </summary>
                <div className="space-y-4 pt-1 text-xs leading-relaxed text-muted-foreground">
                  {nativeEditor ? (
                    <p>保存会更新本机原始配置，并自动备份修改前的内容。</p>
                  ) : (
                    <p>
                      {selected === 'opencode'
                        ? '支持 OpenAI Chat Completions 兼容接口，启用前需填写接口地址和模型名称。'
                        : selected === 'codex'
                          ? '支持 OpenAI Responses 兼容接口。'
                          : selected === 'antigravity'
                            ? '支持 Gemini 兼容接口，地址留空使用 Google 官方接口。'
                            : '使用此供应商连接 Claude。'}
                    </p>
                  )}
                  {nativeEditor?.keySource && providerId === nativeEditor.providerId && (
                    <p className="break-all">
                      凭据来源：{nativeEditor.keySource}
                      {!keyEditable ? '。请在执行机上修改环境变量。' : ''}
                    </p>
                  )}
                  {nativeEditor && Object.keys(modelAliases).length > 0 && (
                    <div className="space-y-3">
                      <p className="font-medium text-foreground">模型别名</p>
                      {Object.entries(modelAliases).map(([key, value]) => (
                        <label key={key} htmlFor={`native-${key}`} className="block space-y-2">
                          <span>{key.replace('ANTHROPIC_DEFAULT_', '')}</span>
                          <Input
                            id={`native-${key}`}
                            value={value}
                            onChange={(event) => setModelAliases({ ...modelAliases, [key]: event.target.value })}
                            autoCapitalize="none"
                            autoCorrect="off"
                            spellCheck={false}
                            className="h-12 rounded-xl font-mono text-base md:text-base"
                          />
                        </label>
                      ))}
                    </div>
                  )}
                  {savedKey &&
                    keyEditable &&
                    !clearKey &&
                    (confirmClearKey ? (
                      <div className="space-y-2 rounded-xl bg-secondary/40 p-3">
                        <p className="text-foreground">移除密钥后可能无法使用此供应商，保存后生效。</p>
                        <div className="flex gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            className="min-h-11 flex-1 rounded-xl"
                            onClick={() => setConfirmClearKey(false)}
                          >
                            保留密钥
                          </Button>
                          <Button
                            type="button"
                            variant="destructive"
                            className="min-h-11 flex-1 rounded-xl"
                            onClick={() => {
                              setClearKey(true)
                              setApiKey('')
                              setShowKey(false)
                              setEditingKey(false)
                              setConfirmClearKey(false)
                            }}
                          >
                            确认移除
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmClearKey(true)}
                        className="min-h-11 text-sm text-destructive"
                      >
                        移除已保存的密钥
                      </button>
                    ))}
                </div>
              </details>
            </fieldset>
          </form>
        </Sheet>
      )}

      {panel?.kind === 'menu' && (
        <Sheet
          title={panel.profile.name}
          onClose={() => setPanel(null)}
          className="sm:inset-x-6 sm:bottom-6 sm:rounded-2xl"
        >
          <div className="space-y-1 px-3 pt-1 pb-4">
            <button
              type="button"
              onClick={() => edit(panel.profile)}
              className="tap min-h-12 w-full justify-start gap-3 rounded-xl px-3 text-sm active:bg-secondary"
            >
              <Pencil className="size-4 text-muted-foreground" /> 编辑配置{' '}
              <ChevronRight className="ml-auto size-4 text-muted-foreground" />
            </button>
            <button
              type="button"
              disabled={panel.profile.active}
              onClick={() => setPanel({ kind: 'delete', profile: panel.profile })}
              className="tap min-h-12 w-full justify-start gap-3 rounded-xl px-3 text-sm text-destructive active:bg-destructive/10 disabled:opacity-40"
            >
              <Trash2 className="size-4" /> 删除配置
            </button>
            {panel.profile.active && (
              <p className="px-3 text-xs text-muted-foreground">先切换到另一项配置，再删除此项。</p>
            )}
          </div>
        </Sheet>
      )}

      {panel?.kind === 'delete' && (
        <Sheet
          title="删除供应商配置"
          onClose={() => setPanel(null)}
          dismissable={!busy}
          className="sm:inset-x-6 sm:bottom-6 sm:rounded-2xl"
        >
          <div className="space-y-4 px-4 pt-2 pb-5">
            <p className="text-sm text-foreground/85">删除「{panel.profile.name}」？此操作无法撤销。</p>
            {error && (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => void action(() => api.deleteAgentProfile(selected, panel.profile.id))}
              className="h-11 w-full rounded-xl"
            >
              {busy ? '删除中…' : '删除配置'}
            </Button>
          </div>
        </Sheet>
      )}

      {panel?.kind === 'activate' && (
        <Sheet
          title={panel.profile && !isNative(panel.profile) ? '启用供应商配置' : DEFAULT_NATIVE_PROFILE_LABEL}
          onClose={() => setPanel(null)}
          dismissable={!busy}
          className="sm:inset-x-6 sm:bottom-6 sm:rounded-2xl"
        >
          <div className="space-y-4 px-4 pt-2 pb-5">
            <p className="text-sm text-foreground/85">
              将 {agentName} 切换到「{panel.profile && !isNative(panel.profile) ? panel.profile.name : nativeLabel}」。
            </p>
            <p className="text-xs text-warning">
              {selected === 'claude'
                ? '当前回合继续使用原配置，新配置从下一回合生效。'
                : selected === 'antigravity'
                  ? '当前回合结束后可以切换，切换时会重新连接 CLI。'
                  : '切换会重启 Agent 服务，正在进行的回合会中断。'}
            </p>
            {error && (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}
            <Button
              disabled={busy}
              onClick={() => void action(() => api.activateAgentProfile(selected, panel.profile?.id ?? 'native'))}
              className="h-11 w-full rounded-xl"
            >
              {busy ? (
                <>
                  <LoaderCircle className="size-4 animate-spin" /> 切换中…
                </>
              ) : (
                '确认切换'
              )}
            </Button>
          </div>
        </Sheet>
      )}
    </section>
  )
}
