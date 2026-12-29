import type {
  AgentInput,
  AgentItem,
  ConversationOperationSummary,
  ConversationTarget,
  SessionSummary,
  TurnStatus,
} from '@aiveos/protocol'
import {
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import type { TurnOptions } from '../../components/Composer'
import type { QueueAction } from '../../components/ConversationQueue'
import { useRunnerApi } from '../../lib/api'
import { forgetConversationSend, pendingConversationSend, rememberConversationSend } from '../../lib/chatDrafts'
import { conversationMessageId, sameConversationInput, updateConversationOperations } from '../../lib/conversation'
import { PERMISSIONS, type PermissionCard } from '../../lib/permission'
import { retryInput } from '../../lib/retry'
import type { ChatStore } from '../../lib/store'
import { CommandOutcomeUnknownError, useRunnerSocket } from '../../lib/ws'
import {
  AGY_SEND_NOTICE_DELAY_MS,
  isStaleTurnError,
  isUnsupportedConversationSteerError,
  type OptimisticInput,
  type SendNotice,
} from './types'
import { useChatExportAndFork } from './useChatExportAndFork'

const MAX_QUEUED_COMMANDS = 64

export interface UseChatActionsOptions {
  runnerId: string
  threadId?: string
  draftId: string
  session: SessionSummary | null
  readOnly: boolean
  running: boolean
  turnId: string | null
  turnStatus: TurnStatus | null
  lastPrompt: Extract<AgentItem, { kind: 'message' }> | undefined
  chatStore: ChatStore
  loadedThread: MutableRefObject<string | null>
  optimisticInputs: MutableRefObject<Map<string, OptimisticInput>>
  setOperations: Dispatch<SetStateAction<ConversationOperationSummary[]>>
  refreshLatestTranscript: () => Promise<void>
  retryModels: () => void
  getExportTurnCursor: (id: string) => string | undefined
  onBeforeSend?: () => void
  onSelectSession?: (session: SessionSummary) => void
  composerProvider: string | undefined
  crossingAgent: boolean
  canSwitchAgents: boolean
  needsPermission: boolean
  managed: boolean
  canConfirmSends: boolean
  useDefaultModel: boolean
  agy: boolean
  model: string
  effort: string
  turnModel: string | undefined
  selectedEffort: string | undefined
  selectedPermission: PermissionCard
  queueOnSend: boolean
}

export function useChatActions({
  runnerId,
  threadId,
  draftId,
  session,
  readOnly,
  running,
  turnId,
  turnStatus,
  lastPrompt,
  chatStore,
  loadedThread,
  optimisticInputs,
  setOperations,
  refreshLatestTranscript,
  retryModels,
  getExportTurnCursor,
  onBeforeSend,
  onSelectSession,
  composerProvider,
  crossingAgent,
  canSwitchAgents,
  needsPermission,
  managed,
  canConfirmSends,
  useDefaultModel,
  agy,
  model,
  effort,
  turnModel,
  selectedEffort,
  selectedPermission,
  queueOnSend,
}: UseChatActionsOptions) {
  const api = useRunnerApi()
  const socket = useRunnerSocket()

  const [sendStatus, setSendStatus] = useState<string>()
  const [sendNotice, setSendNotice] = useState<SendNotice | null>(null)
  const [retrying, setRetrying] = useState(false)
  const [queueBusy, setQueueBusy] = useState(false)

  const busy = useRef(false)
  const queueFlight = useRef<string | null>(null)
  const queuedCommands = useRef(new Map<string, { input: AgentInput[]; target?: ConversationTarget }>())

  const exportAndFork = useChatExportAndFork({
    runnerId,
    threadId,
    session,
    chatStore,
    getExportTurnCursor,
    onSelectSession,
  })

  useLayoutEffect(
    () => () => {
      optimisticInputs.current.clear()
      queuedCommands.current.clear()
    },
    [threadId, optimisticInputs],
  )

  const resetActionsState = useCallback(() => {
    setQueueBusy(false)
    exportAndFork.resetForkState()
  }, [exportAndFork.resetForkState])

  const showSendFailure = useCallback(
    (error: unknown) => {
      if (agy) retryModels()
      if (error instanceof CommandOutcomeUnknownError) {
        setSendNotice({ kind: 'unconfirmed', message: '发送状态待确认。草稿已保留，请核对对话后再发送。' })
        if (socket.state === 'open') void refreshLatestTranscript().catch(() => undefined)
        return
      }
      setSendNotice({
        kind: 'error',
        message: socket.state === 'open' ? (error as Error).message : '连接已断开，草稿已保留。',
      })
    },
    [agy, refreshLatestTranscript, retryModels, socket],
  )

  const send = useCallback(
    async (input: AgentInput[], opts?: TurnOptions) => {
      if (!threadId || readOnly || busy.current || needsPermission || (crossingAgent && !canSwitchAgents)) return false
      busy.current = true
      onBeforeSend?.()
      setSendNotice(null)
      setSendStatus('发送中…')
      const pending = pendingConversationSend(draftId)
      const retained =
        pending?.threadId === threadId && 'input' in pending && sameConversationInput(pending.input, input)
          ? pending
          : undefined
      const currentTarget: ConversationTarget | undefined = composerProvider
        ? {
            provider: composerProvider,
            model: (agy ? turnModel : model) || undefined,
            effort: (agy ? selectedEffort : effort) || undefined,
            useDefaultModel: useDefaultModel || undefined,
          }
        : undefined
      const samePendingSend =
        retained &&
        currentTarget &&
        retained.target.provider === currentTarget.provider &&
        retained.target.model === currentTarget.model &&
        retained.target.effort === currentTarget.effort &&
        retained.target.useDefaultModel === currentTarget.useDefaultModel &&
        retained.approvalPolicy === opts?.approvalPolicy &&
        retained.sandbox === opts?.sandbox
      const steerTurnId =
        running && turnStatus === 'inProgress' && !queueOnSend && !pending && !currentTarget?.useDefaultModel
          ? turnId
          : null
      const noticeTimer =
        !steerTurnId && agy && !managed
          ? window.setTimeout(() => setSendStatus('正在等待 AGY 启动回合…'), AGY_SEND_NOTICE_DELAY_MS)
          : undefined
      let sendingId: string | undefined
      try {
        if (pending?.threadId === threadId && (canConfirmSends || !('input' in pending))) {
          const previous = await socket.confirmConversationSend(threadId, pending.clientMessageId)
          forgetConversationSend(draftId, pending.clientMessageId)
          if (previous) {
            setOperations((current) => updateConversationOperations(current, previous))
            if (samePendingSend) return true
            setSendNotice({ kind: 'unconfirmed', message: '上一条消息已由执行机接收。请确认记录后再发送当前草稿。' })
            return false
          }
        } else if (pending && !samePendingSend) {
          setSendNotice({ kind: 'unconfirmed', message: '请先用原消息和原发送设置确认上一次发送结果。' })
          return false
        }
        const dispatchFreshTurn = async () => {
          if (managed && currentTarget) {
            const command = (!canConfirmSends ? retained : undefined) ?? {
              threadId,
              clientMessageId: conversationMessageId(),
              input,
              target: currentTarget,
              approvalPolicy: opts?.approvalPolicy,
              sandbox: opts?.sandbox,
            }
            sendingId = command.clientMessageId
            optimisticInputs.current.set(command.clientMessageId, {
              text: command.input
                .filter((part): part is Extract<AgentInput, { type: 'text' }> => part.type === 'text')
                .map((part) => part.text)
                .join('\n'),
              images: command.input
                .filter((part): part is Extract<AgentInput, { type: 'image' }> => part.type === 'image')
                .map((part) => part.url),
              at: Date.now(),
            })
            rememberConversationSend(draftId, command, canConfirmSends)
            const sent = await socket.sendConversationTurn(command)
            forgetConversationSend(draftId, command.clientMessageId)
            const opId = sent?.operationId ?? command.clientMessageId
            if (opId) {
              if (queuedCommands.current.size >= MAX_QUEUED_COMMANDS) {
                const oldest = queuedCommands.current.keys().next().value
                if (oldest) queuedCommands.current.delete(oldest)
              }
              queuedCommands.current.set(opId, { input: command.input, target: command.target })
            }
          } else {
            await socket.startTurn(threadId, input, {
              ...opts,
              model: agy ? turnModel || undefined : model || undefined,
              effort: agy ? selectedEffort || undefined : effort || undefined,
            })
          }
        }
        if (steerTurnId) {
          try {
            await socket.steer(threadId, steerTurnId, input, managed && canConfirmSends ? currentTarget : undefined)
          } catch (steerError) {
            if (!isStaleTurnError(steerError)) throw steerError
            await refreshLatestTranscript().catch(() => undefined)
            const latest = chatStore.getState()
            const stillActive =
              latest.turnStatus === 'inProgress' ||
              latest.status === 'working' ||
              latest.status === 'waitingApproval' ||
              latest.status === 'waitingInput'
            if (stillActive && latest.turnId === steerTurnId) {
              chatStore.setState({ turnId: null, turnStatus: null, status: 'idle' })
            }
            await dispatchFreshTurn()
          }
        } else {
          await dispatchFreshTurn()
        }
        return true
      } catch (error) {
        if (sendingId && !(error instanceof CommandOutcomeUnknownError)) forgetConversationSend(draftId, sendingId)
        showSendFailure(error)
        return false
      } finally {
        window.clearTimeout(noticeTimer)
        setSendStatus(undefined)
        busy.current = false
      }
    },
    [
      socket,
      threadId,
      readOnly,
      running,
      turnStatus,
      queueOnSend,
      turnId,
      managed,
      canConfirmSends,
      composerProvider,
      crossingAgent,
      canSwitchAgents,
      needsPermission,
      draftId,
      model,
      effort,
      agy,
      turnModel,
      selectedEffort,
      useDefaultModel,
      chatStore,
      optimisticInputs,
      setOperations,
      refreshLatestTranscript,
      showSendFailure,
      onBeforeSend,
    ],
  )

  const retryLastPrompt = useCallback(async () => {
    if (!threadId || readOnly || running || busy.current || !lastPrompt) return
    busy.current = true
    setRetrying(true)
    setSendNotice(null)
    try {
      const input = await retryInput(lastPrompt, async (token) => {
        const response = await fetch(api.imageUrl(token), { credentials: 'include' })
        if (!response.ok) throw new Error('无法读取上一条指令的图片，请重新选择图片后发送。')
        const blob = await response.blob()
        return new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result))
          reader.onerror = () => reject(new Error('读取图片失败。'))
          reader.readAsDataURL(blob)
        })
      })
      const permission = PERMISSIONS[selectedPermission]
      busy.current = false
      await send(input, {
        sandbox: permission.sandbox,
        approvalPolicy: permission.approvalPolicy,
      })
    } catch (error) {
      showSendFailure(error)
    } finally {
      busy.current = false
      setRetrying(false)
    }
  }, [api, threadId, readOnly, running, lastPrompt, selectedPermission, send, showSendFailure])

  const queueAction = useCallback(
    async (operationId: string, action: QueueAction) => {
      if (!threadId || queueFlight.current === threadId || readOnly) return
      queueFlight.current = threadId
      setQueueBusy(true)
      setSendNotice(null)
      try {
        if (action === 'cancel') {
          await socket.cancelConversationTurn(threadId, operationId)
          queuedCommands.current.delete(operationId)
        } else if (action === 'steer') {
          try {
            await socket.steerConversationTurn(threadId, operationId)
            queuedCommands.current.delete(operationId)
          } catch (steerError) {
            if (!isUnsupportedConversationSteerError(steerError)) throw steerError
            const activeTurnId = chatStore.getState().turnId
            if (!activeTurnId) throw new Error('当前回合已结束，无法继续引导。')
            const cached = queuedCommands.current.get(operationId)
            if (!cached) {
              throw new Error('当前执行机版本较旧，无法直接引导刷新前排队的旧消息；请升级该执行机，或先取消后再发送。')
            }
            // Older Runner (< 0.1.160) lacks `conversation.steer` but already supports
            // `steer` + `conversation.cancel`. Steer first so a failure keeps the queue intact.
            await socket.steer(threadId, activeTurnId, cached.input, canConfirmSends ? cached.target : undefined)
            queuedCommands.current.delete(operationId)
            await socket.cancelConversationTurn(threadId, operationId).catch(() => undefined)
          }
        } else if (action === 'retry') {
          await socket.retryConversationTurn(threadId, operationId, conversationMessageId())
        } else {
          await socket.resolveConversationTurn(threadId, operationId, action)
          if (action === 'discard') queuedCommands.current.delete(operationId)
        }
      } catch (error) {
        if (loadedThread.current === threadId) showSendFailure(error)
      } finally {
        if (queueFlight.current === threadId) queueFlight.current = null
        if (loadedThread.current === threadId) setQueueBusy(false)
      }
    },
    [canConfirmSends, chatStore, loadedThread, readOnly, showSendFailure, socket, threadId],
  )

  const stop = useCallback(async () => {
    if (readOnly || !threadId) return
    if (!turnId) {
      setSendNotice({ kind: 'error', message: '还不知道当前回合的编号，稍等一下再试。' })
      return
    }
    if (busy.current) return
    busy.current = true
    try {
      await socket.interrupt(threadId, turnId)
    } catch (err) {
      if (isStaleTurnError(err)) {
        await refreshLatestTranscript().catch(() => undefined)
        const latest = chatStore.getState()
        if (latest.turnId === turnId) chatStore.setState({ turnStatus: 'interrupted', status: 'idle' })
        setSendNotice(null)
      } else {
        setSendNotice({ kind: 'error', message: (err as Error).message })
      }
    } finally {
      busy.current = false
    }
  }, [chatStore, readOnly, refreshLatestTranscript, socket, threadId, turnId])

  return {
    sendStatus,
    sendNotice,
    retrying,
    queueBusy,
    resetActionsState,
    send,
    retryLastPrompt,
    queueAction,
    stop,
    ...exportAndFork,
  }
}
