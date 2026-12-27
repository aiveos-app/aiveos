import { RetryBanner } from '../components/RetryBanner'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useStore } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import type {
  AgentInput,
  AgentItem,
  ConversationOperationSummary,
  ConversationTarget,
  ModelInfo,
  ProviderStatus,
  SessionStatus,
  SessionSummary,
  Transcript,
} from '@aiveos/protocol'
import { ApiError, useRunnerApi } from '../lib/api'
import { CommandOutcomeUnknownError, useRunnerSocket } from '../lib/ws'
import { useApprovalStore } from '../lib/approvals'
import { clearSessionLists, notifySessionCreated, onSessionRenamed } from '../lib/sessionLists'
import { currentSessionStatusSeq, hydrateSessionStatuses } from '../lib/sessionStatus'
import { clearManuallyMarkedUnread, isManuallyMarkedUnread, useSessionUnread } from '../lib/sessionUnread'
import { createChatStore, registerChatStore } from '../lib/store'
import {
  downloadMarkdown,
  markdownFilename,
  sessionMarkdown,
  turnMarkdown,
  type ExportMode,
} from '../lib/exportMarkdown'
import { exportTurns } from '../lib/transcriptPages'
import { useDocumentTitle } from '../lib/title'
import { Button } from '../components/ui/button'
import ApprovalSheet from '../components/ApprovalSheet'
import { useDisplayPrefs } from '../lib/displayPrefs'
import { useRunnerName } from '../lib/runnerSnapshot'
import PlanCard from '../components/PlanCard'
import { MessagesSquare } from 'lucide-react'
import ChatHeader from '../components/ChatHeader'
import { ChatSkeleton, ThinkingIndicator } from '../components/LoadingStates'
import { RecordingMenuItem } from '../components/WorkbenchRecording'
import TurnReview from '../components/TurnReview'
import { latestTurnItems } from '../lib/turnReview'
import ChatItemList from '../components/ChatItemList'
import ChatLoadError from '../components/ChatLoadError'
import ChatOverlays from '../components/ChatOverlays'
import Composer, { type TurnOptions } from '../components/Composer'
import { effortDisplayName, type ComposerModelCatalog } from '../components/ComposerModelPicker'
import ConversationQueue, { type QueueAction } from '../components/ConversationQueue'
import Sheet, { SheetPresentation } from '../components/Sheet'
import ConnectionBanner from '../components/ConnectionBanner'
import { PERMISSIONS, permissionCardFor, permissionCardsFor, type PermissionCard } from '../lib/permission'
import { retryInput } from '../lib/retry'
import { gitChanged } from '../lib/gitReview'
import { PreviewContext } from '../lib/preview'
import { useRunnerId } from '../lib/runnerScope'
import type { FileRef } from '../lib/fileLink'
import { forgetConversationSend, pendingConversationSend, rememberConversationSend } from '../lib/chatDrafts'
import { readProviderSnapshot } from '../lib/providerSnapshot'
import { watchModels } from '../lib/modelCache'
import {
  agentLabel,
  conversationMessageId,
  conversationTargetLabel,
  sameConversationInput,
  updateConversationOperations,
} from '../lib/conversation'

const PAGE_ITEMS = 60
const AGY_SEND_NOTICE_DELAY_MS = 1000

function isStaleTurnError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /this turn is no longer active|回合已结束|no active turn/i.test(message)
}

type SessionRename = { threadId: string; title: string }
type SendNotice = { kind: 'error' | 'unconfirmed'; message: string }
const EMPTY_MODELS: ModelInfo[] = []
const EMPTY_COMMANDS: string[] = []

type ExportChoice =
  | { kind: 'session' }
  | { kind: 'turn'; id: string; items: AgentItem[]; label: string; cursor?: string }

export interface ChatProps {
  threadId?: string
  embedded?: boolean
  touchLayout?: boolean
  visible?: boolean
  showPaneTitle?: boolean
  toolbarHost?: HTMLElement | null
  onViewState?: (state: 'loading' | 'ready' | 'readOnly' | 'error') => void
  onSessionMeta?: (session: SessionSummary, status: SessionStatus) => void
  onOpenFileTab?: (ref: FileRef) => void
  onSelectSession?: (session: SessionSummary) => void
  onExit?: () => void
}

const Chat = memo(function Chat(props: ChatProps) {
  const runnerId = useRunnerId()
  if (props.embedded || (props.threadId && props.onExit && props.onSelectSession))
    return <ChatView key={runnerId} {...props} />
  return <RoutedChat key={runnerId} {...props} />
})

export default Chat

function RoutedChat(props: ChatProps) {
  const { threadId } = useParams<{ threadId: string }>()
  const navigate = useNavigate()
  return (
    <ChatView
      {...props}
      threadId={props.threadId ?? threadId}
      onExit={props.onExit ?? (() => navigate('/'))}
      onSelectSession={
        props.onSelectSession ?? ((session) => navigate(`/chat/${encodeURIComponent(session.id)}`, { replace: true }))
      }
    />
  )
}

function ChatView({
  threadId,
  embedded = false,
  touchLayout = false,
  visible = true,
  showPaneTitle = false,
  toolbarHost,
  onViewState,
  onSessionMeta,
  onOpenFileTab,
  onSelectSession,
  onExit,
}: ChatProps = {}) {
  const compact = embedded && !touchLayout
  const runnerId = useRunnerId()
  const runnerName = useRunnerName(runnerId) ?? runnerId
  const hidePlan = useDisplayPrefs((state) => state.prefs.hidePlan)
  const draftId = JSON.stringify([runnerId, threadId])
  const api = useRunnerApi()
  const socket = useRunnerSocket()
  const chatStore = useMemo(() => createChatStore(threadId ?? null), [threadId])
  useLayoutEffect(() => {
    chatStore.getState().setVisible(visible)
  }, [chatStore, visible])
  useEffect(() => {
    if (embedded && threadId) return registerChatStore(threadId, chatStore, runnerId)
  }, [chatStore, embedded, runnerId, threadId])

  const isUnread = useSessionUnread(runnerId, threadId ?? '')
  useEffect(() => {
    if (!threadId) return
    if (!visible) {
      clearManuallyMarkedUnread(runnerId, threadId)
      return
    }
    if (!isUnread) return
    const markReadIfVisible = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
      if (isManuallyMarkedUnread(runnerId, threadId)) return
      void socket.setSessionUnread(threadId, false)
    }
    markReadIfVisible()
    document.addEventListener('visibilitychange', markReadIfVisible)
    return () => {
      document.removeEventListener('visibilitychange', markReadIfVisible)
    }
  }, [isUnread, runnerId, socket, threadId, visible])
  useEffect(
    () => () => {
      if (threadId) clearManuallyMarkedUnread(runnerId, threadId)
    },
    [runnerId, threadId],
  )

  const [session, setSession] = useState<SessionSummary | null>(null)
  const latestRename = useRef<SessionRename>(undefined)
  useEffect(
    () =>
      onSessionRenamed(runnerId, (id, title) => {
        if (id !== threadId) return
        latestRename.current = { threadId: id, title }
        setSession((current) => (current?.id === id ? { ...current, title } : current))
      }),
    [runnerId, threadId],
  )
  const setLoadedSession = useCallback((summary: SessionSummary, renameAtStart: SessionRename | undefined) => {
    const rename = latestRename.current
    // An earlier transcript request can finish after the rename has been saved.
    setSession(
      rename !== renameAtStart && rename?.threadId === summary.id ? { ...summary, title: rename.title } : summary,
    )
  }, [])
  const isBotSession = /[\\/]bot-workspaces[\\/]/.test(session?.cwd ?? '')
  const pageTitle = session?.title
    ? isBotSession
      ? session.title.replace(/\s*·\s*对话$/, '') || session.title
      : session.title
    : '对话'
  useDocumentTitle(visible && !embedded ? pageTitle : null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [showDiff, setShowDiff] = useState(false)
  const [openFile, setOpenFile] = useState<FileRef | null>(null)
  const [turnProvider, setTurnProvider] = useState<string>()
  const [turnModel, setTurnModel] = useState<string>()
  const [turnEffort, setTurnEffort] = useState<string>()
  const [turnPermission, setTurnPermission] = useState<{ provider: string | undefined; card: PermissionCard }>()
  const [switchedFromFullAccess, setSwitchedFromFullAccess] = useState(false)
  const [providers, setProviders] = useState<ProviderStatus[]>([])
  const [operations, setOperations] = useState<ConversationOperationSummary[]>([])
  const [queueBusy, setQueueBusy] = useState(false)
  const queueFlight = useRef<string | null>(null)
  const preferredTargets = useRef(new Map<string, ConversationTarget>())
  const conversationEventVersion = useRef(0)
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
  const [modelCatalogs, setModelCatalogs] = useState<Partial<Record<string, ComposerModelCatalog>>>({})
  const [modelAttempt, setModelAttempt] = useState(0)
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
  // Keep the native session's reported values as display defaults. Only user
  // selections are overrides for AGY, since a new worker can advertise different models.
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
  const [sendStatus, setSendStatus] = useState<string>()
  const [sendNotice, setSendNotice] = useState<SendNotice | null>(null)
  const [loadErrorCode, setLoadErrorCode] = useState<string | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [readOnly, setReadOnly] = useState(false)
  const [readOnlyMessage, setReadOnlyMessage] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const [exportChoice, setExportChoice] = useState<ExportChoice | null>(null)
  const [forking, setForking] = useState(false)
  const [forkError, setForkError] = useState<string | null>(null)
  const [canForkFromTurn, setCanForkFromTurn] = useState(false)
  const [forkTurnId, setForkTurnId] = useState<string>()
  const optimisticInputs = useRef(new Map<string, { text: string; images: string[]; at: number }>())
  const forkRequest = useRef<symbol | null>(null)
  useLayoutEffect(
    () => () => {
      forkRequest.current = null
      optimisticInputs.current.clear()
    },
    [threadId],
  )
  /**
   * Older turns: whether more exist, how to ask for them, and the fetch in
   * flight.
   *
   * Page-local state, not in the store: it describes one fetch, not the
   * conversation, and putting it in the store would leave it set after anything
   * that re-syncs the transcript in place (a reconnect, a live turn) — at which
   * point the notice would be about a fetch nobody just made.
   *
   * `hasOlder` and `olderCursor` are separate because they answer different
   * questions: a provider may know older turns exist without being able to
   * hand out a cursor, and the screen must then say they are unreachable
   * instead of offering a load that cannot work.
   */
  const [hasOlder, setHasOlder] = useState(false)
  const [olderCursor, setOlderCursor] = useState<string | null>(null)
  /**
   * Deliberately NOT the page-level `loading`: that one swaps the whole page
   * for 加载中…, which would clip the scroll container to 0 and throw away the
   * reader's position every time a page arrives.
   */
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [olderError, setOlderError] = useState<string | null>(null)

  const items = useStore(chatStore, (s) => s.items)
  const status = useStore(chatStore, (s) => s.status)
  const turnId = useStore(chatStore, (s) => s.turnId)
  const turnStatus = useStore(chatStore, (s) => s.turnStatus)
  const reviewItems = useMemo(
    () =>
      turnStatus === 'completed' && visible ? latestTurnItems(items, turnId, chatStore.getState().turnIdOfItem) : [],
    [turnId, turnStatus, items, visible, chatStore],
  )
  const retryNotice = useStore(chatStore, (s) => s.retryNotice)
  const plan = useStore(chatStore, (s) => s.plan)
  const diff = useStore(chatStore, (s) => s.diff)
  const approvals = useApprovalStore(
    useShallow((s) => (threadId ? s.pending.filter((approval) => approval.threadId === threadId) : [])),
  )
  const usage = useStore(chatStore, (s) => s.usage)
  const commands = useStore(chatStore, (s) => s.commands)
  const turnTimes = useStore(chatStore, (s) => s.turnTimes)
  const turnTargets = useStore(chatStore, (s) => s.turnTargets)

  const scrollRef = useRef<HTMLDivElement>(null)
  const rememberedScrollTop = useRef(0)
  const rememberedScrollHeight = useRef(0)
  const restoreScroll = useRef(false)
  const wasVisible = useRef(visible)
  const pinnedToBottom = useRef(true)
  const initialScrollPending = useRef(false)
  /** The thread the initial load finished for; the re-sync waits on it. */
  const loadedThread = useRef<string | null>(null)
  /** In-flight guard: state updates are async, so a ref is what stops a double tap. */
  const busy = useRef(false)

  /**
   * Refs alongside the state: `onScroll` is a plain callback and would
   * otherwise keep whatever values its closure was created with, loading the
   * same page again (or loading at all after the history ran out).
   */
  const loadingOlderRef = useRef(false)
  const hasOlderRef = useRef(false)
  const olderCursorRef = useRef<string | null>(null)
  const partialTurn = useRef<string | null>(null)
  /**
   * A failed page is NOT retried by scrolling.
   *
   * Scroll events fire continuously while a thumb rests near the top, so
   * without this a failing server would be asked again on every frame; the
   * visible retry button is the only way back.
   */
  const olderErrorRef = useRef(false)
  /**
   * Distance from the viewport to the bottom, captured before an older page is
   * prepended.
   *
   * Prepending grows the content ABOVE the reader, so `scrollTop` alone stays
   * put and the screen would jump to the new page's start. Restoring
   * `scrollHeight - top` in `useLayoutEffect` is what keeps the same line under
   * the thumb; doing it in an effect would let one frame of the jumped layout
   * paint first.
   */
  const olderAnchor = useRef<{ height: number; top: number } | null>(null)

  const [isAtBottom, setIsAtBottom] = useState(true)

  const running =
    !readOnly &&
    (turnStatus === 'inProgress' || status === 'working' || status === 'waitingApproval' || status === 'waitingInput')
  const pendingOperation = operations.find(
    ({ status }) => status === 'queued' || status === 'dispatching' || status === 'uncertain' || status === 'failed',
  )
  const inlineDispatchOperation =
    !readOnly && !running
      ? (operations.find(({ status }) => status === 'dispatching') ??
        (operations[0]?.status === 'queued' ? operations[0] : undefined))
      : undefined
  const inlineDispatchHiddenIds = useMemo(
    () => (inlineDispatchOperation ? new Set([inlineDispatchOperation.id]) : undefined),
    [inlineDispatchOperation],
  )
  const runningTarget = turnId ? turnTargets[turnId] : undefined
  const runningOperation = operations.find(
    (operation) => operation.status === 'accepted' && operation.turnId === turnId,
  )
  const runningPermissions = runningOperation?.effectivePermissions
  const runningModelSwitch =
    managed &&
    running &&
    (crossingAgent ||
      useDefaultModel ||
      (runningTarget?.provider !== undefined && runningTarget.provider !== composerProvider) ||
      (turnModel !== undefined && model !== (runningTarget?.model ?? session?.model ?? '')) ||
      (turnEffort !== undefined && effort !== (runningOperation?.target.effort ?? session?.reasoningEffort ?? '')))
  const queueOnSend =
    managed &&
    (Boolean(pendingOperation) ||
      runningModelSwitch ||
      (running &&
        runningPermissions &&
        (runningPermissions.approvalPolicy !== PERMISSIONS[selectedPermission].approvalPolicy ||
          runningPermissions.sandbox !== PERMISSIONS[selectedPermission].sandbox)))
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
  const [retrying, setRetrying] = useState(false)
  const lastPrompt = useMemo(() => items.findLast((item) => item.kind === 'message' && item.role === 'user'), [items])

  // ---------------------------------------------------------------- load

  useEffect(() => {
    if (!threadId) return
    let cancelled = false
    const renameAtStart = latestRename.current
    setLoading(true)
    setLoadError(null)
    setLoadErrorCode(null)
    setModelCatalogs({})
    setTurnProvider(undefined)
    setTurnModel(undefined)
    setTurnEffort(undefined)
    setTurnPermission(undefined)
    setSwitchedFromFullAccess(false)
    setOperations([])
    setQueueBusy(false)
    preferredTargets.current.clear()
    conversationEventVersion.current = 0
    setReadOnly(false)
    setReadOnlyMessage(null)
    setForking(false)
    setForkError(null)
    setForkTurnId(undefined)
    setCanForkFromTurn(false)
    // Cleared with the rest of the per-session state: a notice left over from
    // the previous session would claim THIS conversation was cut short, and a
    // cursor from it would ask the new provider for turns that are not its own.
    setHasOlder(false)
    setOlderCursor(null)
    hasOlderRef.current = false
    olderCursorRef.current = null
    partialTurn.current = null
    olderErrorRef.current = false
    setOlderError(null)
    setLoadingOlder(false)
    loadingOlderRef.current = false
    olderAnchor.current = null
    rememberedScrollTop.current = 0
    rememberedScrollHeight.current = 0
    initialScrollPending.current = true
    pinnedToBottom.current = true
    setIsAtBottom(true)
    chatStore.getState().reset(threadId)

    // Resume first: the transcript is readable straight from disk, but the
    // backend only forwards live events for threads it has re-attached to.
    let viewingReadOnly = false
    let readOnlyError: ApiError | null = null
    const statusSeqAtStart = currentSessionStatusSeq()

    Promise.resolve()
      .then(() => (cancelled ? undefined : api.openSession(threadId)))
      // Same budget as scrolling up. The server's turn-count default is much
      // heavier than a phone screen needs, and every turn renders eagerly.
      .then(() => (cancelled ? undefined : api.session(threadId, { items: PAGE_ITEMS })))
      .catch((err) => {
        if (cancelled) return
        if (!(err instanceof ApiError) || (err.code !== 'session_in_use' && err.code !== 'session_provider_mismatch'))
          throw err
        // Writer locks and provider-key mismatches still permit reading history.
        viewingReadOnly = true
        readOnlyError = err
        return api.session(threadId, { items: PAGE_ITEMS })
      })
      .then((transcript) => {
        if (cancelled || !transcript) return
        setReadOnly(viewingReadOnly)
        setReadOnlyMessage(readOnlyError?.code === 'session_provider_mismatch' ? readOnlyError.message : null)
        hasOlderRef.current = transcript.hasMore === true
        // The cursor is only spendable when it came with `hasMore`; a provider
        // that cannot page answers `hasMore` with no cursor, and the UI says
        // so rather than fetching in circles.
        olderCursorRef.current = transcript.hasMore === true ? (transcript.nextCursor ?? null) : null
        partialTurn.current = transcript.turns[0]?.hasEarlierItems ? transcript.turns[0].id : null
        setHasOlder(hasOlderRef.current)
        setOlderCursor(olderCursorRef.current)
        setLoadedSession(transcript.session, renameAtStart)
        setOperations(transcript.operations ?? [])
        setCanForkFromTurn(Boolean(transcript.canForkFromTurn))
        const items: AgentItem[] = transcript.turns.flatMap((turn) => turn.items)
        // The transcript's last turn being `inProgress` means a turn is still
        // running on the server. Its id is what the stop button sends, so
        // without it a phone that reloaded mid-turn can watch but not stop.
        const open = [...transcript.turns].reverse().find((turn) => turn.status === 'inProgress')
        chatStore.getState().indexTurns(threadId, transcript.turns)
        chatStore.getState().mergeTurnTimes(threadId, transcript.turns)
        chatStore.getState().loadTranscript(threadId, items, {
          turnId: open?.id ?? null,
          turnStatus: open ? 'inProgress' : (transcript.turns.at(-1)?.status ?? null),
        })
        chatStore.setState({ status: transcript.session.status })
        hydrateSessionStatuses(
          [{ scope: runnerId, sessionId: transcript.session.id, status: transcript.session.status }],
          statusSeqAtStart,
        )
      })
      .catch((err) => {
        if (cancelled) return
        setLoadError((err as Error).message)
        setLoadErrorCode(readOnlyError?.code ?? (err instanceof ApiError ? (err.code ?? null) : null))
        if (readOnlyError?.code === 'session_provider_mismatch') setLoadError(readOnlyError.message)
      })
      .finally(() => {
        if (cancelled) return
        // Only now may the reconnect re-sync merge into this transcript; see
        // the effect below for why it has to wait.
        loadedThread.current = threadId
        setLoading(false)
      })

    return () => {
      cancelled = true
      if (loadedThread.current === threadId) loadedThread.current = null
    }
  }, [api, chatStore, threadId, loadAttempt, setLoadedSession])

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
      watchModels(runnerId, provider, (models, pending, error) => {
        const catalog: ComposerModelCatalog = {
          models,
          status: models.length ? undefined : pending ? 'loading' : 'unavailable',
          ...(!models.length &&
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

  // -------------------------------------------------------------- events

  useEffect(() => {
    if (!threadId || loading || loadError || readOnly || loadedThread.current !== threadId) return
    const unsubscribe = socket.onEvent((event) => {
      chatStore.getState().applyEvent(event)
      if (!('threadId' in event) || event.threadId !== threadId) return
      if (event.kind === 'turn.completed' && session?.cwd) gitChanged(runnerId, session.cwd)
      if (event.kind === 'turn.started' || event.kind === 'turn.completed' || event.kind === 'session.status') {
        conversationEventVersion.current++
      }
      if (event.kind === 'conversation.operation') {
        conversationEventVersion.current++
        const { operation } = event
        if (operation.status === 'accepted' || operation.status === 'completed' || operation.status === 'cancelled') {
          optimisticInputs.current.delete(operation.id)
        }
        setOperations((current) => updateConversationOperations(current, operation))
        if (operation.status === 'accepted' && operation.effectivePermissions) {
          const permissions = operation.effectivePermissions
          setSession((current) =>
            current?.id === threadId && current.provider === operation.target.provider
              ? { ...current, ...permissions }
              : current,
          )
        }
      }
      if (event.kind === 'conversation.agentChanged') {
        conversationEventVersion.current++
        if (!embedded) clearSessionLists(runnerId)
        setSession((current) =>
          current?.id === threadId
            ? {
                ...current,
                conversationManaged: true,
                provider: event.to.provider,
                model: event.to.model ?? null,
                ...(event.from.provider !== event.to.provider ? { permissionModes: undefined } : {}),
                sandbox: event.sandbox ?? (event.from.provider === event.to.provider ? current.sandbox : null),
                approvalPolicy:
                  event.approvalPolicy ?? (event.from.provider === event.to.provider ? current.approvalPolicy : null),
                reasoningEffort: null,
                updatedAt: Math.max(current.updatedAt, event.at),
              }
            : current,
        )
        if (!preferredTargets.current.get(event.to.provider)?.useDefaultModel) {
          preferredTargets.current.set(event.to.provider, { ...event.to, model: event.to.model ?? undefined })
        }
      }
    })
    socket.subscribe(threadId)
    return () => {
      unsubscribe()
      socket.unsubscribe(threadId)
    }
  }, [chatStore, socket, threadId, loading, loadError, readOnly, runnerId, embedded, session?.cwd])

  // ---------------------------------------------------------- re-sync

  // A phone loses this socket constantly — screen lock, app switch, WiFi
  // handoff — and everything the agent produced while it was down is gone: the
  // delta stream is not replayed. Reconnecting restores pending approvals
  // and re-subscribes to future events. So a
  // phone that locked mid-turn comes back to a transcript frozen at the moment
  // it locked, with the rest of the answer missing and nothing on screen to say
  // so. Re-reading the transcript on reconnect is what closes that gap.
  //
  // `resyncTranscript`, not `loadTranscript`: the merge keeps the in-flight
  // text and avoids the full-screen "加载中…" that a phone would otherwise
  // flash every time its screen turned off and on.
  const mergeLatestTranscript = useCallback(
    (
      transcript: Transcript,
      before: Set<string>,
      renameAtStart: SessionRename | undefined,
      eventVersion = conversationEventVersion.current,
    ) => {
      if (!threadId || loadedThread.current !== threadId) return
      const items = transcript.turns.flatMap((turn) => turn.items)
      const open = transcript.turns.findLast((turn) => turn.status === 'inProgress')
      const gap = transcript.hasMore && before.size > 0 && !items.some((item) => before.has(item.id))
      const state = chatStore.getState()
      const current = eventVersion === conversationEventVersion.current
      state.indexTurns(threadId, transcript.turns)
      state.mergeTurnTimes(threadId, transcript.turns)
      state.resyncTranscript(
        threadId,
        items,
        current
          ? { turnId: open?.id ?? null, turnStatus: open ? 'inProgress' : (transcript.turns.at(-1)?.status ?? null) }
          : { turnId: state.turnId, turnStatus: state.turnStatus },
        gap ? before : undefined,
      )
      if (current) {
        chatStore.setState({ status: transcript.session.status })
        hydrateSessionStatuses(
          [{ scope: runnerId, sessionId: transcript.session.id, status: transcript.session.status }],
          currentSessionStatusSeq(),
        )
        setLoadedSession(transcript.session, renameAtStart)
        setOperations(transcript.operations ?? [])
      }
      setCanForkFromTurn(Boolean(transcript.canForkFromTurn))

      // Preserve a deeper cursor already loaded by the reader unless the latest page has a gap.
      if (gap || !olderCursorRef.current) {
        hasOlderRef.current = transcript.hasMore === true
        olderCursorRef.current = hasOlderRef.current ? (transcript.nextCursor ?? null) : null
        partialTurn.current = transcript.turns[0]?.hasEarlierItems ? transcript.turns[0].id : null
        setHasOlder(hasOlderRef.current)
        setOlderCursor(olderCursorRef.current)
      }
    },
    [chatStore, runnerId, setLoadedSession, threadId],
  )

  const refreshLatestTranscript = useCallback(
    async (cancelled?: () => boolean) => {
      if (!threadId || loadedThread.current !== threadId) return
      const before = new Set(chatStore.getState().items.map((item) => item.id))
      const renameAtStart = latestRename.current
      const eventVersion = conversationEventVersion.current
      const transcript = await api.session(threadId, { items: PAGE_ITEMS })
      if (!cancelled?.()) mergeLatestTranscript(transcript, before, renameAtStart, eventVersion)
    },
    [api, chatStore, mergeLatestTranscript, threadId],
  )

  useEffect(() => {
    const resumed = visible && !wasVisible.current
    wasVisible.current = visible
    if (!resumed || !readOnly || !threadId || loadedThread.current !== threadId) return
    let cancelled = false
    let writable = false
    const before = new Set(chatStore.getState().items.map((item) => item.id))
    const renameAtStart = latestRename.current
    void api
      .openSession(threadId)
      .then(() => {
        writable = true
      })
      .catch((error: unknown) => {
        if (
          !(error instanceof ApiError) ||
          (error.code !== 'session_in_use' && error.code !== 'session_provider_mismatch')
        )
          throw error
      })
      .then(() => (cancelled ? undefined : api.session(threadId, { items: PAGE_ITEMS })))
      .then((transcript) => {
        if (cancelled || !transcript) return
        mergeLatestTranscript(transcript, before, renameAtStart)
        if (!writable) return
        setReadOnly(false)
        setReadOnlyMessage(null)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [api, chatStore, mergeLatestTranscript, readOnly, threadId, visible])

  useEffect(() => {
    if (!threadId || readOnly) return
    let cancelled = false
    let previous = socket.state

    const unsubscribe = socket.onState((state) => {
      // Reconnects go through connecting between closed and open.
      if (state === 'connecting') return
      const reconnected = state === 'open' && previous === 'closed'
      previous = state
      // Nothing to merge into before the first load has run; that load already
      // fetched the same snapshot, and racing it would only duplicate the GET.
      if (!reconnected || loadedThread.current !== threadId) return
      if (loadError) {
        if (loadErrorCode === 'runner_offline') setLoadAttempt((attempt) => attempt + 1)
        return
      }

      void refreshLatestTranscript(() => cancelled).catch(() => {
        // Best effort. Live events are flowing again, and the next reconnect retries this read.
      })
    })

    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [loadError, loadErrorCode, refreshLatestTranscript, socket, threadId, readOnly])

  // -------------------------------------------------------- older history

  const loadOlder = useCallback(async () => {
    const el = scrollRef.current
    const cursor = olderCursorRef.current
    if (!threadId || !el || !cursor || loadingOlderRef.current) return

    loadingOlderRef.current = true
    olderErrorRef.current = false
    setLoadingOlder(true)
    setOlderError(null)

    try {
      const transcript = await api.session(threadId, { items: PAGE_ITEMS, cursor })
      // The response can land after the user opened another conversation;
      // `prependTranscriptItems` also checks, but everything else here would
      // write the old session's cursor into the new one.
      if (loadedThread.current !== threadId || olderCursorRef.current !== cursor) return

      // Measured at the last moment before the DOM grows, not when the request
      // was sent: a slow page must not undo the scrolling the reader did while
      // waiting for it.
      const anchor = scrollRef.current
      if (anchor?.clientHeight) olderAnchor.current = { height: anchor.scrollHeight, top: anchor.scrollTop }
      else if (rememberedScrollHeight.current) {
        olderAnchor.current = { height: rememberedScrollHeight.current, top: rememberedScrollTop.current }
      }

      const items: AgentItem[] = transcript.turns.flatMap((turn) => turn.items)
      chatStore.getState().indexTurns(threadId, transcript.turns)
      chatStore.getState().mergeTurnTimes(threadId, transcript.turns)
      const added = chatStore.getState().prependTranscriptItems(threadId, items)
      // Nothing added means the page was entirely already on screen (a stale
      // cursor, or a turn that started while paging shifted the window):
      // there is no new content to hold the position for.
      if (added === 0) olderAnchor.current = null

      hasOlderRef.current = transcript.hasMore === true
      const nextCursor = transcript.hasMore === true ? (transcript.nextCursor ?? null) : null
      // A page that added nothing and handed back the same cursor cannot make
      // progress; keeping it would let the auto-fill effect ask again forever.
      // A page of pure duplicates is fine as long as the cursor advanced.
      olderCursorRef.current = added === 0 && nextCursor === cursor ? null : nextCursor
      partialTurn.current = transcript.turns[0]?.hasEarlierItems ? transcript.turns[0].id : null
      setHasOlder(hasOlderRef.current)
      setOlderCursor(olderCursorRef.current)
    } catch (err) {
      olderAnchor.current = null
      olderErrorRef.current = true
      // Kept on screen as a retry: auto-scrolling again is not something the
      // user did, so a transient failure must not look like the end of history.
      setOlderError((err as Error).message)
    } finally {
      // If the reader switched conversations mid-request, that load already
      // reset these — and a new page fetch may already be running.
      if (loadedThread.current === threadId) {
        loadingOlderRef.current = false
        setLoadingOlder(false)
      }
    }
  }, [api, chatStore, threadId])

  // Restore the reading position before the browser paints the taller
  // transcript. `useLayoutEffect`, not `useEffect`: the prepend is a visible
  // jump otherwise.
  useLayoutEffect(() => {
    if (!visible) {
      restoreScroll.current = true
      return
    }
    const el = scrollRef.current
    if (!el?.clientHeight) return
    const anchor = olderAnchor.current
    olderAnchor.current = null
    if (anchor) el.scrollTop = el.scrollHeight - anchor.height + anchor.top
    else if (restoreScroll.current && !initialScrollPending.current) {
      el.scrollTop = pinnedToBottom.current ? el.scrollHeight : rememberedScrollTop.current
    }
    restoreScroll.current = false
    rememberedScrollHeight.current = el.scrollHeight
    rememberedScrollTop.current = el.scrollTop
  }, [items, visible])

  // Paging is normally driven by scrolling up, but a page can be shorter than
  // the viewport on a large display — then the scroller never scrolls, no event
  // fires, and the rest of history is unreachable. Keep asking until the
  // transcript overflows. `loadOlder` refuses a cursor that cannot advance, so
  // this cannot spin.
  useEffect(() => {
    const el = scrollRef.current
    if (!visible || !el?.clientHeight || loadingOlder || !hasOlder || !olderCursor || olderError) return
    if (el.scrollHeight > el.clientHeight + 1) return
    void loadOlder()
  }, [items, loadingOlder, hasOlder, olderCursor, olderError, loadOlder, visible])

  // ---------------------------------------------------------- auto-scroll

  const onScroll = useCallback(() => {
    const el = scrollRef.current
    if (!visible || !el?.clientHeight) return
    rememberedScrollHeight.current = el.scrollHeight
    rememberedScrollTop.current = el.scrollTop
    // 80px of slack so a near-bottom position still counts as "following".
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80
    pinnedToBottom.current = nearBottom
    setIsAtBottom(nearBottom)

    // 160px of slack, so the next page starts loading before the reader hits
    // the top and waits for it. `initialScrollPending` keeps the first layout
    // (which briefly sits at the top) from firing a fetch.
    if (
      el.scrollTop < 160 &&
      !initialScrollPending.current &&
      hasOlderRef.current &&
      olderCursorRef.current &&
      !loadingOlderRef.current &&
      !olderErrorRef.current
    ) {
      void loadOlder()
    }
  }, [loadOlder, visible])

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    pinnedToBottom.current = true
    setIsAtBottom(true)
  }, [])

  useEffect(() => {
    const el = scrollRef.current
    if (!visible || !el?.clientHeight || !pinnedToBottom.current) return
    if (!initialScrollPending.current) {
      el.scrollTop = el.scrollHeight
      return
    }

    // Historical items can change the container height after the first paint.
    // Wait two frames so the browser has laid out the full transcript before
    // applying the initial jump.
    let secondFrame = 0
    const firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        if (!scrollRef.current) return
        scrollRef.current.scrollTop = scrollRef.current.scrollHeight
        initialScrollPending.current = false
        pinnedToBottom.current = true
        setIsAtBottom(true)
      })
    })
    return () => {
      window.cancelAnimationFrame(firstFrame)
      if (secondFrame) window.cancelAnimationFrame(secondFrame)
    }
  }, [items, plan, loading, visible])

  // Streaming updates are rendered by the subscribed message. Follow the
  // bottom after that update without subscribing the whole chat to each delta.
  useEffect(() => {
    if (!visible) return
    let frame = 0
    const unsubscribe = chatStore.subscribe((state, previous) => {
      if (state.streams === previous.streams || frame || initialScrollPending.current || !pinnedToBottom.current) return
      frame = window.requestAnimationFrame(() => {
        frame = 0
        const el = scrollRef.current
        if (pinnedToBottom.current && el?.clientHeight) el.scrollTop = el.scrollHeight
      })
    })
    return () => {
      unsubscribe()
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [chatStore, visible])

  useEffect(() => {
    if (!inlineDispatchOperation || !pinnedToBottom.current) return
    const el = scrollRef.current
    if (el?.clientHeight) el.scrollTop = el.scrollHeight
  }, [inlineDispatchOperation])

  // -------------------------------------------------------------- actions

  const showSendFailure = useCallback(
    (error: unknown) => {
      if (agy) retryModels()
      if (error instanceof CommandOutcomeUnknownError) {
        setSendNotice({ kind: 'unconfirmed', message: '发送状态待确认。草稿已保留，请核对对话后再发送。' })
        // A command can time out while the connection is still up. A closed socket refreshes on reconnect.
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
      // Two taps can land before React has disabled the button.
      busy.current = true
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
            await socket.sendConversationTurn(command)
            forgetConversationSend(draftId, command.clientMessageId)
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
            // The turn ended on the server before this tab noticed. Resync
            // authoritative state and resend as a fresh turn so the user never
            // has to reload the page to recover.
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
      refreshLatestTranscript,
      showSendFailure,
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
        if (action === 'cancel') await socket.cancelConversationTurn(threadId, operationId)
        else if (action === 'retry') await socket.retryConversationTurn(threadId, operationId, conversationMessageId())
        else await socket.resolveConversationTurn(threadId, operationId, action)
      } catch (error) {
        if (loadedThread.current === threadId) showSendFailure(error)
      } finally {
        if (queueFlight.current === threadId) queueFlight.current = null
        if (loadedThread.current === threadId) setQueueBusy(false)
      }
    },
    [readOnly, showSendFailure, socket, threadId],
  )

  const stop = useCallback(async () => {
    if (readOnly || !threadId) return
    if (!turnId) {
      // The button is drawn from `running`, which is true whenever the session
      // reports work — but interrupting needs the turn's id, and there is a
      // window (a reconnect before the re-sync lands) where the server says
      // `working` and we have no id to send. Saying so beats a button that
      // looks live and silently does nothing.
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

  const requestSessionExport = useCallback(() => {
    if (!session || exporting) return
    setExportChoice({ kind: 'session' })
  }, [session, exporting])

  const requestTurnExport = useCallback(
    (id: string, turnItems: AgentItem[]) => {
      if (!session || turnItems.length === 0) return
      const firstUser = turnItems.find((item) => item.kind === 'message' && item.role === 'user')
      const label =
        firstUser?.kind === 'message' && firstUser.text.trim()
          ? firstUser.text.trim().split('\n')[0].slice(0, 60)
          : '本轮'
      setExportChoice({
        kind: 'turn',
        id,
        items: turnItems,
        label,
        cursor: partialTurn.current === id ? (olderCursorRef.current ?? undefined) : undefined,
      })
    },
    [session],
  )

  /** Both entry points ask for the mode first; conversation is the default. */
  const runExport = useCallback(
    async (mode: ExportMode) => {
      const choice = exportChoice
      if (!choice || !session) {
        setExportChoice(null)
        return
      }
      setExportChoice(null)
      if (!threadId || exporting) return
      setExporting(true)
      try {
        const read = (cursor?: string) => api.session(threadId, { items: PAGE_ITEMS, cursor })
        if (choice.kind === 'turn') {
          const items = choice.cursor
            ? (
                await exportTurns(read, {
                  visible: { id: choice.id, items: choice.items, status: 'completed' },
                  olderCursor: choice.cursor,
                })
              )[0].items
            : choice.items
          downloadMarkdown(
            markdownFilename(session.title, mode === 'conversation' ? 'turn-对话' : 'turn-完整'),
            turnMarkdown(session, items, choice.label, chatStore.getState().streams, mode),
          )
          return
        }
        const turns = await exportTurns(read)
        downloadMarkdown(
          markdownFilename(session.title, mode === 'conversation' ? '对话' : '完整'),
          sessionMarkdown(session, turns, mode),
        )
      } catch (err) {
        window.alert(`导出会话失败：${(err as Error).message}`)
      } finally {
        setExporting(false)
      }
    },
    [api, chatStore, exportChoice, session, threadId, exporting],
  )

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

  const restoreModelSelection = () => {
    setTurnProvider(undefined)
    setTurnModel(undefined)
    setTurnEffort(undefined)
    if (crossingAgent) {
      setTurnPermission(undefined)
      setSwitchedFromFullAccess(false)
    }
  }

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

  useEffect(() => {
    if (session && onSessionMeta) onSessionMeta(session, status)
  }, [session, status, onSessionMeta])

  useEffect(() => {
    onViewState?.(loading ? 'loading' : loadError ? 'error' : readOnly ? 'readOnly' : 'ready')
  }, [loading, loadError, readOnly, onViewState])

  const forkAndContinue = useCallback(
    async (fromTurn?: string) => {
      if (!threadId || forkRequest.current) return
      const request = Symbol()
      forkRequest.current = request
      setForking(true)
      setForkError(null)
      try {
        const forked = fromTurn ? await api.forkSessionFromTurn(threadId, fromTurn) : await api.forkSession(threadId)
        notifySessionCreated(runnerId, forked)
        if (forkRequest.current === request) {
          setForkTurnId(undefined)
          onSelectSession?.(forked)
        }
      } catch (err) {
        if (forkRequest.current === request) setForkError((err as Error).message)
      } finally {
        if (forkRequest.current === request) {
          forkRequest.current = null
          setForking(false)
        }
      }
    },
    [api, runnerId, threadId, onSelectSession],
  )

  const requestTurnFork = useCallback((id: string) => {
    if (forkRequest.current) return
    setForkError(null)
    setForkTurnId(id)
  }, [])

  const closeTurnFork = () => {
    setForkTurnId(undefined)
    setForkError(null)
  }

  // --------------------------------------------------------------- render

  // Stable across renders: it is a memo dependency of every message card, and
  // a fresh closure would re-parse the whole transcript on each delta frame.
  const showFile = useCallback(
    (ref: FileRef) => {
      if (onOpenFileTab) onOpenFileTab(ref)
      else setOpenFile(ref)
    },
    [onOpenFileTab],
  )
  const retryLoad = useCallback(() => setLoadAttempt((attempt) => attempt + 1), [])
  const forkCurrent = useCallback(() => {
    void forkAndContinue()
  }, [forkAndContinue])
  const composerAgent = useMemo(
    () => (composerProvider ? { id: composerProvider, choices: modelGroups, onModelChange: changeTarget } : undefined),
    [composerProvider, modelGroups, changeTarget],
  )
  const composerReadOnly = useMemo(
    () =>
      readOnly
        ? {
            forking,
            message: readOnlyMessage ?? undefined,
            error: forkTurnId ? null : forkError,
            onRetry: retryLoad,
            onFork: forkCurrent,
          }
        : undefined,
    [readOnly, forking, readOnlyMessage, forkTurnId, forkError, retryLoad, forkCurrent],
  )
  const previewContextValue = useMemo(
    () => ({ mobile: !embedded, cwd: session?.cwd, threadId }),
    [embedded, session?.cwd, threadId],
  )
  const closeFileOverlay = useCallback(() => setOpenFile(null), [])
  const closeDiffOverlay = useCallback(() => setShowDiff(false), [])
  const openDiffOverlay = useCallback(() => setShowDiff(true), [])
  const exitChatView = useCallback(() => onExit?.(), [onExit])

  useEffect(() => {
    if (visible) return
    setShowDiff(false)
    setOpenFile(null)
    setExportChoice(null)
    setForkTurnId(undefined)
  }, [visible])

  if (loading) {
    return <ChatSkeleton embedded={embedded} />
  }

  if (loadError) {
    return (
      <ChatLoadError
        loadError={loadError}
        sessionInUse={loadErrorCode === 'session_in_use'}
        providerMismatch={loadErrorCode === 'session_provider_mismatch'}
        runnerOffline={loadErrorCode === 'runner_offline'}
        forking={forking}
        forkError={forkError}
        onFork={() => void forkAndContinue()}
        onRetry={() => setLoadAttempt((attempt) => attempt + 1)}
        onBack={() => onExit?.()}
      />
    )
  }

  const settledPlan =
    !embedded &&
    !running &&
    plan.length > 0 &&
    (turnStatus === 'completed' || turnStatus === 'failed' || turnStatus === 'interrupted')
  const paneApprovals = embedded && !readOnly ? approvals : []
  const conversation = (
    <div className="flex h-full min-w-0 flex-col overflow-hidden">
      {visible && (
        <ChatHeader
          session={session}
          readOnly={readOnly}
          status={status}
          turnStatus={turnStatus}
          usage={usage}
          runnerName={runnerName ?? undefined}
          plan={settledPlan ? [] : plan}
          hasDiff={Boolean(diff)}
          downloading={exporting}
          embedded={embedded}
          touchLayout={touchLayout}
          showPaneTitle={showPaneTitle}
          toolbarHost={toolbarHost}
          recordingAction={
            compact && (
              <RecordingMenuItem
                label="录制会话"
                name={session?.title || '会话'}
                getTarget={() => scrollRef.current}
                className="min-h-8"
              />
            )
          }
          onDownload={requestSessionExport}
          onBack={exitChatView}
          onShowDiff={openDiffOverlay}
        />
      )}

      {/* Between the header and the transcript, because `BottomNav` — which
          carries this strip on every other screen — is unmounted here. Without
          it a chat that has lost its socket looks exactly like one where the
          agent is simply thinking. */}
      <ConnectionBanner />
      <RetryBanner notice={retryNotice} />

      {/* ---- transcript ---- */}
      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollRef}
          onScroll={onScroll}
          className={`scroll-y h-full ${embedded ? 'workbench-chat-scroll isolate bg-background px-4 py-5 lg:px-6' : 'mobile-transcript px-4 py-5'}`}
        >
          <div className={embedded ? 'w-full min-w-0' : undefined}>
            {items.length === 0 && !inlineDispatchOperation && !loading && !embedded && !readOnly ? (
              <div className="mx-auto flex max-w-sm flex-col items-center gap-2 px-4 pt-[18dvh] text-center">
                <MessagesSquare aria-hidden className="mb-2 size-8 text-muted-foreground" strokeWidth={1.5} />
                <h2 className="text-lg font-semibold">{isBotSession ? '开始与该 Bot 对话' : '想先处理什么任务？'}</h2>
                <p
                  className={`max-w-full text-sm leading-6 text-muted-foreground ${isBotSession ? 'break-words' : 'break-all'}`}
                >
                  {isBotSession
                    ? '你可以让它汇总已授权会话的进展、排查待审批或异常，或向授权会话派发续接指令。'
                    : session?.cwd || '在下方输入任务，开始会话'}
                </p>
              </div>
            ) : (
              items.length === 0 &&
              !inlineDispatchOperation &&
              !loading && (
                <div className={`text-center text-sm text-muted-foreground ${embedded ? 'px-3 pt-14' : 'mt-16'}`}>
                  {readOnly
                    ? '还没有可查看的历史消息。'
                    : isBotSession
                      ? '开始与该 Bot 对话。你可以让它汇总已授权会话的进展、排查待审批或异常，或向授权会话派发续接指令。'
                      : `还没有消息。在下面输入任务，代理会在 ${session?.cwd ?? '工作目录'} 中执行。`}
                </div>
              )
            )}
            {/* Above the transcript, at the very top, because that is where the
              missing turns would have been — a notice at the bottom would read
              as "the conversation ends here", which is the one thing it must
              not say. It cannot be dismissed and there is nothing to tap: a
              provider answered `hasMore` without a cursor, so the turns are
              genuinely unreachable and offering a button would be a lie.
              (The loading and retry pills are OUTSIDE the scroller: they come
              and go while the reader is at the top, and growing the content
              there would move the lines under their thumb.) */}
            {hasOlder && !olderCursor && (
              <div className="mb-3 rounded-lg border border-border bg-secondary/50 px-3 py-2 text-center text-[11px] text-muted-foreground">
                以上还有更早的记录（未加载）
              </div>
            )}
            <ChatItemList
              items={items}
              chatStore={chatStore}
              turnTimes={turnTimes}
              turnTargets={turnTargets}
              cwd={session?.cwd}
              running={
                turnStatus === 'inProgress' ||
                status === 'working' ||
                status === 'waitingApproval' ||
                status === 'waitingInput'
              }
              onOpenFile={showFile}
              onDownloadTurn={requestTurnExport}
              onForkTurn={canForkFromTurn ? requestTurnFork : undefined}
              forking={forking}
              desktop={compact}
            />
            {inlineDispatchOperation &&
              (() => {
                const draft = optimisticInputs.current.get(inlineDispatchOperation.id)
                const text = draft?.text || inlineDispatchOperation.preview || ''
                const images = draft?.images ?? []
                return (
                  <div className={compact ? 'space-y-2.5 pb-3' : 'space-y-3 pb-4'}>
                    {(text || images.length > 0) && (
                      <div className="my-1 flex min-w-0 flex-col items-end">
                        <div
                          className={`max-w-[85%] wrap-break-word rounded-2xl rounded-tr-xs border border-white/10 bg-[#22242d] px-4 py-2.5 leading-relaxed whitespace-pre-wrap text-foreground shadow-sm ${compact ? 'text-sm' : 'text-[15px]'}`}
                        >
                          {images.length > 0 && (
                            <div className={text ? 'mb-2 flex flex-col gap-2' : 'flex flex-col gap-2'}>
                              {images.map((src, index) => (
                                <img
                                  key={`${inlineDispatchOperation.id}-img-${index}`}
                                  src={src}
                                  alt=""
                                  className="max-h-[50dvh] w-auto max-w-full rounded-lg border border-white/10 object-contain"
                                />
                              ))}
                            </div>
                          )}
                          {text}
                        </div>
                      </div>
                    )}
                    <ThinkingIndicator
                      compact={compact}
                      prefix={conversationTargetLabel(inlineDispatchOperation.target)}
                      label={inlineDispatchOperation.submitted ? '正在思考…' : '正在连接…'}
                    />
                  </div>
                )
              })()}
            {visible && !running && !readOnly && threadId && session?.cwd && turnStatus === 'completed' && (
              <TurnReview
                key={reviewItems[0]?.id ?? turnId}
                items={reviewItems}
                hasDiff={!!diff.trim()}
                showDiff={() => setShowDiff(true)}
                desktop={embedded}
                cwd={session.cwd}
                threadId={threadId}
              />
            )}
            {settledPlan && !hidePlan && (
              <div className="mt-4">
                <PlanCard
                  title={plan.every((step) => step.status === 'completed') ? '计划已完成' : '本轮计划'}
                  steps={plan}
                  compact
                  collapsible
                />
              </div>
            )}
          </div>
        </div>

        {(loadingOlder || olderError) && (
          <div className="pointer-events-none absolute inset-x-0 top-2 z-20 flex justify-center">
            {loadingOlder ? (
              <div className="rounded-full border border-border bg-secondary/95 px-3.5 py-1.5 text-[11px] text-muted-foreground shadow-lg backdrop-blur-md">
                正在加载更早的消息…
              </div>
            ) : (
              <button
                type="button"
                onClick={() => void loadOlder()}
                className="tap pointer-events-auto rounded-full border border-destructive/40 bg-background/95 px-3.5 py-1.5 text-[11px] text-destructive shadow-lg backdrop-blur-md"
              >
                加载更早的消息失败，点击重试
              </button>
            )}
          </div>
        )}

        {!isAtBottom && (
          <button
            type="button"
            onClick={scrollToBottom}
            className={`absolute bottom-3 right-4 z-20 flex items-center gap-1.5 border border-border bg-secondary/90 px-3.5 text-xs font-medium text-primary shadow-xl backdrop-blur-md transition-all ${compact ? 'rounded-md py-1.5' : 'tap rounded-full py-2'}`}
          >
            <span>跳转至最新</span>
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              className="size-4"
            >
              <path d="M19 14l-7 7-7-7M12 21V3" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        )}
      </div>

      {!readOnly && !running && turnStatus === 'failed' && lastPrompt && !pendingOperation && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border px-4 py-2">
          <span className="text-xs text-muted-foreground">重新提交上一条指令</span>
          <Button
            variant="outline"
            className={compact ? 'h-7 shrink-0 text-xs' : 'min-h-11 shrink-0'}
            disabled={retrying || Boolean(sendStatus)}
            onClick={() => void retryLastPrompt()}
          >
            {retrying ? '正在提交…' : '重试上一条'}
          </Button>
        </div>
      )}
      {sendNotice && (
        <div
          role={sendNotice.kind === 'unconfirmed' ? 'status' : 'alert'}
          className={`shrink-0 px-3 py-1.5 text-center text-[11px] ${sendNotice.kind === 'unconfirmed' ? 'bg-warning/10 text-warning' : 'bg-destructive/15 text-destructive'}`}
        >
          {sendNotice.message}
        </div>
      )}

      {visible && paneApprovals.length > 0 && (
        <div className="workbench-chat-scroll scroll-y max-h-[35%] w-full min-w-0 shrink-0 space-y-2 px-4 pt-2 lg:px-6">
          {paneApprovals.map((approval) => (
            <ApprovalSheet key={approval.requestId} approval={approval} inline touchLayout={touchLayout} />
          ))}
        </div>
      )}

      {!readOnly && (
        <ConversationQueue
          operations={operations}
          hiddenIds={inlineDispatchHiddenIds}
          busy={queueBusy}
          onAction={(id, action) => void queueAction(id, action)}
        />
      )}
      {(switchNotice || permissionNotice) && (
        <div className="flex shrink-0 items-center gap-2 px-4 py-1 text-xs text-muted-foreground lg:px-6">
          <span role="status" className={switchNotice && !needsPermission ? 'min-w-0 text-success' : 'min-w-0'}>
            {[switchNotice, permissionNotice].filter(Boolean).join(' · ')}
          </span>
          {switchNotice && (
            <button
              type="button"
              className="shrink-0 rounded-sm px-1 py-0.5 underline underline-offset-2 hover:text-foreground"
              onClick={restoreModelSelection}
              aria-label="撤销模型切换"
            >
              撤销
            </button>
          )}
        </div>
      )}
      <Composer
        key={threadId}
        onSend={send}
        onStop={stop}
        running={running}
        sendStatus={sendStatus}
        disabled={readOnly}
        sessionId={threadId}
        cwd={session?.cwd}
        visible={visible}
        desktopSessionId={compact ? threadId : undefined}
        agent={composerAgent}
        queueOnSend={queueOnSend}
        sendDisabled={needsPermission || (crossingAgent && !canSwitchAgents)}
        model={model}
        effort={effort}
        onRetryModels={retryModels}
        onEffortChange={changeEffort}
        permission={needsPermission ? undefined : selectedPermission}
        onPermissionChange={changePermission}
        cards={permissionCards}
        fullAccessUnavailable={fullAccessUnavailable}
        commands={crossingAgent ? EMPTY_COMMANDS : commands}
        readOnly={composerReadOnly}
      />

      {visible && (
        <ChatOverlays
          openFile={openFile}
          onCloseFile={closeFileOverlay}
          onOpenFile={showFile}
          readOnly={readOnly}
          approvals={embedded ? [] : approvals}
          desktop={compact}
          showDiff={showDiff}
          diff={diff}
          onCloseDiff={closeDiffOverlay}
        />
      )}

      {visible && forkTurnId && (
        <Sheet title="创建会话分支" closeLabel="关闭" onClose={closeTurnFork} dismissable={!forking}>
          <div className="space-y-3 px-4 pt-2 pb-4">
            <p className="text-sm text-muted-foreground">新会话会保留选中的这一轮及之前的对话。</p>
            {forkError && (
              <p role="alert" className="text-xs text-destructive">
                创建分支失败：{forkError}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={closeTurnFork} disabled={forking} className="tap">
                取消
              </Button>
              <Button type="button" onClick={() => void forkAndContinue(forkTurnId)} disabled={forking} className="tap">
                {forking ? '正在创建分支…' : '确认创建'}
              </Button>
            </div>
          </div>
        </Sheet>
      )}

      {visible && exportChoice && (
        <Sheet title="导出 Markdown" onClose={() => setExportChoice(null)}>
          <div className="space-y-2 px-4 pt-2 pb-4">
            <p className="px-0.5 text-[12px] text-muted-foreground">
              {exportChoice.kind === 'session' ? '整个会话' : `本轮：${exportChoice.label}`}
            </p>
            <Button
              type="button"
              variant="secondary"
              onClick={() => void runExport('conversation')}
              className={compact ? 'h-8 w-full justify-start text-sm' : 'tap h-auto w-full py-3.5 text-[15px]'}
            >
              仅对话内容
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => void runExport('full')}
              className={compact ? 'h-8 w-full justify-start text-sm' : 'tap h-auto w-full py-3.5 text-[15px]'}
            >
              完整记录（含思考、工具调用等）
            </Button>
            {!compact && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => setExportChoice(null)}
                className="tap h-auto w-full py-3.5 text-[15px]"
              >
                取消
              </Button>
            )}
          </div>
        </Sheet>
      )}
    </div>
  )
  return (
    <PreviewContext.Provider value={previewContextValue}>
      {embedded ? <SheetPresentation centered={compact}>{conversation}</SheetPresentation> : conversation}
    </PreviewContext.Provider>
  )
}
