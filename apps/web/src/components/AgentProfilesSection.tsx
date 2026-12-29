import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentProfile, AgentProfileId, AgentProfilesResponse, ModelInfo } from '@aiveos/protocol'
import { useRunnerApi } from '../lib/api'
import { cachedModels, refreshModels } from '../lib/modelCache'
import { useRunnerId } from '../lib/runnerScope'
import { clearProviderSnapshot } from '../lib/providerSnapshot'
import { agentProfileErrorLabel } from '../lib/agentProfileErrors'
import { DEFAULT_NATIVE_PROFILE_LABEL, nativeProfileLabel } from '../lib/currentProvider'
import AntigravityNativeLoginSheet from './AntigravityNativeLoginSheet'
import CodexNativeLoginSheet from './CodexNativeLoginSheet'
import { AGENT_NAMES, EMPTY_DATA, type Panel, editorSnapshot, isNative } from './agentProfiles/shared'
import { ProfileListView } from './agentProfiles/ProfileListView'
import { ProfileEditorSheet } from './agentProfiles/ProfileEditorSheet'
import { ProfileActivateSheet, ProfileDeleteSheet, ProfileMenuSheet } from './agentProfiles/ProfileActionSheets'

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

  const currentCodex = Boolean(
    nativeEditor?.active &&
      selected === 'codex' &&
      providerId === (nativeEditor.providerId ?? '') &&
      !connectionChanged,
  )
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
      <ProfileListView
        selected={selected}
        loading={loading}
        loaded={loaded}
        busy={busy}
        profiles={profiles}
        native={native}
        nativeLabel={nativeLabel}
        limitation={limitation}
        error={error}
        hasPanel={Boolean(panel)}
        fetchingModels={fetchingModels}
        refreshResult={refreshResult}
        refreshError={refreshError}
        currentModels={currentModels}
        onEdit={edit}
        onOpenNativeLogin={() => setPanel({ kind: 'native-login' })}
        onActivate={(profile) => {
          setError(null)
          setPanel({ kind: 'activate', profile })
        }}
        onOpenMenu={(profile) => {
          setError(null)
          setPanel({ kind: 'menu', profile })
        }}
        onReload={() => void load()}
        onFetchCurrentModels={() => void fetchCurrentModels()}
      />

      {panel?.kind === 'native-login' && selected === 'antigravity' && (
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
      {panel?.kind === 'native-login' && selected === 'codex' && (
        <CodexNativeLoginSheet
          title={nativeLabel}
          nativeActive={Boolean(native?.active)}
          onClose={() => setPanel(null)}
          onAuthChanged={() => {
            clearProviderSnapshot(runnerId, 'codex')
            onChanged?.()
          }}
        />
      )}
      {panel?.kind === 'edit' && (
        <ProfileEditorSheet
          selected={selected}
          agentName={agentName}
          profile={panel.profile}
          nativeEditor={nativeEditor}
          limitation={limitation}
          busy={busy}
          fetchingModels={fetchingModels}
          changed={changed}
          error={error}
          name={name}
          baseUrl={baseUrl}
          apiKey={apiKey}
          model={model}
          showKey={showKey}
          clearKey={clearKey}
          editingKey={editingKey}
          confirmClearKey={confirmClearKey}
          providerId={providerId}
          modelAliases={modelAliases}
          providerModels={providerModels}
          newModel={newModel}
          modelFetchError={modelFetchError}
          savedKey={Boolean(savedKey)}
          keyEditable={keyEditable}
          canFetchModels={canFetchModels}
          currentCodex={currentCodex}
          currentModels={currentModels}
          refreshError={refreshError}
          onClose={() => setPanel(null)}
          onSave={save}
          onSetName={setName}
          onSetBaseUrl={setBaseUrl}
          onSetApiKey={setApiKey}
          onSetModel={setModel}
          onSetShowKey={setShowKey}
          onSetClearKey={setClearKey}
          onSetEditingKey={setEditingKey}
          onSetConfirmClearKey={setConfirmClearKey}
          onSelectNativeProvider={(id) => {
            if (!nativeEditor) return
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
          onSetModelAliases={setModelAliases}
          onSetProviderModels={setProviderModels}
          onSetNewModel={setNewModel}
          onFetchCurrentModels={() => void fetchCurrentModels()}
          onFetchModels={() => void fetchModels()}
        />
      )}
      {panel?.kind === 'menu' && (
        <ProfileMenuSheet
          profile={panel.profile}
          onClose={() => setPanel(null)}
          onEdit={() => edit(panel.profile)}
          onDelete={() => setPanel({ kind: 'delete', profile: panel.profile })}
        />
      )}
      {panel?.kind === 'delete' && (
        <ProfileDeleteSheet
          profile={panel.profile}
          busy={busy}
          error={error}
          onClose={() => setPanel(null)}
          onConfirm={() => void action(() => api.deleteAgentProfile(selected, panel.profile.id))}
        />
      )}
      {panel?.kind === 'activate' && (
        <ProfileActivateSheet
          selected={selected}
          agentName={agentName}
          profile={panel.profile}
          nativeLabel={nativeLabel}
          busy={busy}
          error={error}
          onClose={() => setPanel(null)}
          onConfirm={() => void action(() => api.activateAgentProfile(selected, panel.profile?.id ?? 'native'))}
        />
      )}
    </section>
  )
}
