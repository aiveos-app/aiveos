import type {
  ConversationOperationSummary,
  ConversationTarget,
  ProviderStatus,
  SessionSummary,
  TurnStatus,
} from '@aiveos/protocol'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { type ComposerModelCatalog, effortDisplayName } from '../../components/ComposerModelPicker'
import { ApiError } from '../../lib/api'
import { agentLabel, conversationTargetLabel } from '../../lib/conversation'
import { watchModels } from '../../lib/modelCache'
import { type PermissionCard, permissionCardFor, permissionCardsFor } from '../../lib/permission'
import { readProviderSnapshot } from '../../lib/providerSnapshot'
import { EMPTY_MODELS } from './types'

export interface UseChatTargetOptions {
  runnerId: string
  threadId?: string
  session: SessionSummary | null
  loading: boolean
  loadError: string | null
  readOnly: boolean
  visible: boolean
  running: boolean
  turnId: string | null
  turnStatus: TurnStatus | null
  turnTargets: Record<string, { provider: string; model?: string | null }>
  operations: ConversationOperationSummary[]
  pendingOperation: ConversationOperationSummary | undefined
}

export function useChatTarget({
  runnerId,
  threadId,
  session,
  loading,
  loadError,
  readOnly,
  visible,
  running,
  turnId,
  turnStatus,
  turnTargets,
  operations,
  pendingOperation,
}: UseChatTargetOptions) {
  const [turnProvider, setTurnProvider] = useState<string>()
  const [turnModel, setTurnModel] = useState<string>()
  const [turnEffort, setTurnEffort] = useState<string>()
  const [turnPermission, setTurnPermission] = useState<{ provider: string | undefined; card: PermissionCard }>()
  const [switchedFromFullAccess, setSwitchedFromFullAccess] = useState(false)
  const [providers, setProviders] = useState<ProviderStatus[]>([])
  const [modelCatalogs, setModelCatalogs] = useState<Partial<Record<string, ComposerModelCatalog>>>({})
  const [modelAttempt, setModelAttempt] = useState(0)
  const preferredTargets = useRef(new Map<string, ConversationTarget>())

  const resetTargetState = useCallback(() => {
    setModelCatalogs({})
    setTurnProvider(undefined)
    setTurnModel(undefined)
    setTurnEffort(undefined)
    setTurnPermission(undefined)
    setSwitchedFromFullAccess(false)
    preferredTargets.current.clear()
  }, [])

  const recordPreferredTarget = useCallback((to: { provider: string; model?: string | null }) => {
    if (!preferredTargets.current.get(to.provider)?.useDefaultModel) {
      preferredTargets.current.set(to.provider, { ...to, model: to.model ?? undefined })
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void readProviderSnapshot(false, runnerId)
      .then(({ data }) => {
        if (!cancelled) setProviders(data)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [runnerId])

  const composerProvider = turnProvider ?? session?.provider
  const crossingAgent = !!session && composerProvider !== session.provider
  const catalogProvider = providers.find(({ id }) => id === composerProvider)
  const permissionModes = (crossingAgent ? undefined : session?.permissionModes) ?? catalogProvider?.permissionModes
  const permissionCards = useMemo(
    () => permissionCardsFor(composerProvider, permissionModes),
    [composerProvider, permissionModes],
  )
  const fullAccessUnavailable = permissionModes !== undefined && !permissionCards.includes('unattended')
  const retainedReadOnly = crossingAgent && session?.sandbox === 'read-only'
  const defaultPermission = crossingAgent
    ? retainedReadOnly && permissionCards.includes('readonly')
      ? 'readonly'
      : 'ask'
    : permissionCardFor(session?.sandbox, session?.approvalPolicy, permissionCards)
  const requestedPermission = turnPermission?.provider === composerProvider ? turnPermission?.card : undefined
  const chosenPermission =
    requestedPermission && permissionCards.includes(requestedPermission) ? requestedPermission : undefined
  const selectedPermission = chosenPermission ?? defaultPermission
  const needsPermission = retainedReadOnly && !permissionCards.includes('readonly') && !chosenPermission
  const permissionNotice =
    fullAccessUnavailable &&
    !chosenPermission &&
    (requestedPermission === 'unattended' ||
      (crossingAgent && switchedFromFullAccess) ||
      (session?.sandbox === 'danger-full-access' && session.approvalPolicy === 'never'))
      ? '完全访问在当前执行机不可用，将使用按需确认。'
      : undefined

  const modelCatalog = composerProvider ? modelCatalogs[composerProvider] : undefined
  const models = modelCatalog?.models ?? EMPTY_MODELS
  const agy = composerProvider === 'antigravity'
  const composerChoices = useMemo(() => providers.filter(({ conversationSwitch }) => conversationSwitch), [providers])
  const canSwitchAgents = composerChoices.some(({ id }) => id === session?.provider) && composerChoices.length > 1
  const switchChoices = canSwitchAgents ? composerChoices : undefined
  const singleProvider = switchChoices ? undefined : composerProvider
  const modelGroups = useMemo(() => {
    const choices =
      switchChoices ??
      (composerProvider
        ? [catalogProvider ?? { id: composerProvider, displayName: agentLabel(composerProvider), available: true }]
        : [])
    return choices.map((option) => ({
      ...option,
      displayName: option.displayName || agentLabel(option.id),
      ...(modelCatalogs[option.id] ?? { models: EMPTY_MODELS }),
    }))
  }, [switchChoices, catalogProvider, composerProvider, modelCatalogs])
  const managed = Boolean(session?.conversationManaged || composerChoices.some(({ id }) => id === session?.provider))
  const canConfirmSends = composerChoices.some(({ conversationReceipts }) => conversationReceipts)
  const useDefaultModel = canConfirmSends && turnModel === ''

  const nativeModel =
    !crossingAgent && (!agy || models.some(({ id }) => id === session?.model)) ? session?.model : undefined
  const model = turnModel ?? nativeModel ?? ''
  const selectedModel = models.find(({ id }) => id === model)
  const effortOptions = selectedModel?.efforts
  const nativeEffort =
    !crossingAgent && model && (!effortOptions || effortOptions.includes(session?.reasoningEffort ?? ''))
      ? session?.reasoningEffort
      : undefined
  const selectedEffort = turnEffort && effortOptions && !effortOptions.includes(turnEffort) ? '' : turnEffort
  const effort =
    selectedEffort ?? nativeEffort ?? (agy ? '' : (selectedModel?.defaultEffort ?? effortOptions?.[0] ?? ''))

  const retryModels = useCallback(() => setModelAttempt((attempt) => attempt + 1), [])
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry starts a new request for the same session.
  useEffect(() => {
    if (loading || loadError || readOnly || !visible || session?.id !== threadId) return
    const sources = switchChoices
      ? switchChoices.filter(({ available, authenticated }) => available && authenticated !== false).map(({ id }) => id)
      : singleProvider
        ? [singleProvider]
        : []
    const subscriptions = sources.map((provider) =>
      watchModels(runnerId, provider, (nextModels, pending, error) => {
        const catalog: ComposerModelCatalog = {
          models: nextModels,
          status: nextModels.length ? undefined : pending ? 'loading' : 'unavailable',
          ...(!nextModels.length &&
          provider === 'antigravity' &&
          error instanceof ApiError &&
          error.message.startsWith('Antigravity')
            ? { error: error.message }
            : {}),
        }
        setModelCatalogs((current) => ({ ...current, [provider]: catalog }))
      }),
    )
    return () => {
      for (const unsubscribe of subscriptions) unsubscribe()
    }
  }, [
    runnerId,
    loading,
    loadError,
    readOnly,
    visible,
    session?.id,
    threadId,
    modelAttempt,
    singleProvider,
    switchChoices,
  ])

  const runningTarget = turnId ? turnTargets[turnId] : undefined
  const runningOperation = operations.find(
    (operation) => operation.status === 'accepted' && operation.turnId === turnId,
  )
  const runningModelSwitch =
    managed &&
    running &&
    (crossingAgent ||
      useDefaultModel ||
      (runningTarget?.provider !== undefined && runningTarget.provider !== composerProvider) ||
      (turnModel !== undefined && model !== (runningTarget?.model ?? session?.model ?? '')) ||
      (turnEffort !== undefined && effort !== (runningOperation?.target.effort ?? session?.reasoningEffort ?? '')))
  const queueOnSend = Boolean(managed && (running || Boolean(pendingOperation)))
  const canSteerOperation = useCallback(
    (operation: ConversationOperationSummary) => {
      if (!running || turnStatus !== 'inProgress' || !turnId || operation.status !== 'queued') return false
      if (operation.target.useDefaultModel) return false
      const activeProvider = runningTarget?.provider ?? session?.provider
      if (activeProvider && operation.target.provider !== activeProvider) return false
      const activeModel = runningTarget?.model ?? session?.model
      if (operation.target.model && activeModel && operation.target.model !== activeModel) return false
      return true
    },
    [running, turnStatus, turnId, runningTarget, session?.provider, session?.model],
  )
  const switchNotice =
    composerProvider && (runningModelSwitch || crossingAgent)
      ? !canSwitchAgents && crossingAgent
        ? '目标 Agent 当前不可用。'
        : needsPermission
          ? '请选择目标代理的权限后发送。'
          : [
              runningModelSwitch ? '下一轮' : '下一条消息',
              conversationTargetLabel({
                provider: composerProvider,
                model: selectedModel?.displayName || model || '默认模型',
              }),
              effortOptions?.length ? effortDisplayName(effort) : undefined,
            ]
              .filter(Boolean)
              .join(' · ')
      : undefined

  const changeTarget = useCallback(
    (nextProvider: string, nextModel: string) => {
      const changingProvider = nextProvider !== composerProvider
      const preferred = changingProvider ? preferredTargets.current.get(nextProvider) : undefined
      if (changingProvider && composerProvider) {
        preferredTargets.current.set(composerProvider, {
          provider: composerProvider,
          model: model || undefined,
          effort: effort || undefined,
          useDefaultModel: useDefaultModel || undefined,
        })
        setSwitchedFromFullAccess(selectedPermission === 'unattended')
        setTurnPermission(undefined)
      }
      if (managed) setTurnProvider(nextProvider)
      setTurnModel(nextModel)
      const catalog = modelCatalogs[nextProvider]?.models ?? EMPTY_MODELS
      const selected = catalog.find((item) => item.id === nextModel)
      const savedEffort =
        (preferred?.useDefaultModel ? '' : preferred?.model) === nextModel ? preferred?.effort : undefined
      const validEffort = savedEffort && selected?.efforts?.includes(savedEffort) ? savedEffort : undefined
      setTurnEffort(
        validEffort ??
          (nextProvider === 'antigravity' ? '' : (selected?.defaultEffort ?? selected?.efforts?.[0] ?? '')),
      )
    },
    [composerProvider, effort, managed, model, modelCatalogs, selectedPermission, useDefaultModel],
  )

  const restoreModelSelection = useCallback(() => {
    setTurnProvider(undefined)
    setTurnModel(undefined)
    setTurnEffort(undefined)
    if (crossingAgent) {
      setTurnPermission(undefined)
      setSwitchedFromFullAccess(false)
    }
  }, [crossingAgent])

  const changeEffort = useCallback(
    (nextEffort: string) => {
      if (managed) setTurnProvider(composerProvider)
      setTurnEffort(nextEffort)
    },
    [composerProvider, managed],
  )

  const changePermission = useCallback(
    (permission: PermissionCard) => {
      setTurnPermission({ provider: composerProvider, card: permission })
    },
    [composerProvider],
  )

  const composerAgent = useMemo(
    () => (composerProvider ? { id: composerProvider, choices: modelGroups, onModelChange: changeTarget } : undefined),
    [composerProvider, modelGroups, changeTarget],
  )

  return {
    composerProvider,
    crossingAgent,
    permissionCards,
    fullAccessUnavailable,
    selectedPermission,
    needsPermission,
    permissionNotice,
    agy,
    canSwitchAgents,
    managed,
    canConfirmSends,
    useDefaultModel,
    turnModel,
    selectedEffort,
    model,
    effort,
    queueOnSend,
    canSteerOperation,
    switchNotice,
    composerAgent,
    retryModels,
    restoreModelSelection,
    changeEffort,
    changePermission,
    resetTargetState,
    recordPreferredTarget,
  }
}
