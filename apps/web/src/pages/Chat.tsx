import type { Transcript } from '@aiveos/protocol'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useStore } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import ChatHeader from '../components/ChatHeader'
import ChatLoadError from '../components/ChatLoadError'
import Composer from '../components/Composer'
import ConnectionBanner from '../components/ConnectionBanner'
import { ChatSkeleton } from '../components/LoadingStates'
import { RetryBanner } from '../components/RetryBanner'
import { SheetPresentation } from '../components/Sheet'
import { RecordingMenuItem } from '../components/WorkbenchRecording'
import { useApprovalStore } from '../lib/approvals'
import { useDisplayPrefs } from '../lib/displayPrefs'
import type { FileRef } from '../lib/fileLink'
import { PreviewContext } from '../lib/preview'
import { useRunnerId } from '../lib/runnerScope'
import { useRunnerName } from '../lib/runnerSnapshot'
import { createChatStore, registerChatStore } from '../lib/store'
import { useDocumentTitle } from '../lib/title'
import { latestTurnItems } from '../lib/turnReview'
import { ChatFooterBanners } from './chat/ChatFooterBanners'
import { ChatModals } from './chat/ChatModals'
import { ChatTranscriptBody } from './chat/ChatTranscriptBody'
import { type ChatProps, EMPTY_COMMANDS, type OptimisticInput } from './chat/types'
import { useChatActions } from './chat/useChatActions'
import { useChatScroll } from './chat/useChatScroll'
import { useChatTarget } from './chat/useChatTarget'
import { useChatTranscript } from './chat/useChatTranscript'

export type { ChatProps }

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
  onOpenProjectArea,
  onSelectSession,
  onExit,
}: ChatProps = {}) {
  const compact = embedded && !touchLayout
  const runnerId = useRunnerId()
  const runnerName = useRunnerName(runnerId) ?? runnerId
  const hidePlan = useDisplayPrefs((state) => state.prefs.hidePlan)
  const draftId = JSON.stringify([runnerId, threadId])

  const chatStore = useMemo(() => createChatStore(threadId ?? null), [threadId])
  useLayoutEffect(() => {
    chatStore.getState().setVisible(visible)
  }, [chatStore, visible])
  useEffect(() => {
    if (embedded && threadId) return registerChatStore(threadId, chatStore, runnerId)
  }, [chatStore, embedded, runnerId, threadId])

  const [showDiff, setShowDiff] = useState(false)
  const [openFile, setOpenFile] = useState<FileRef | null>(null)
  const loadedThread = useRef<string | null>(null)
  const optimisticInputs = useRef(new Map<string, OptimisticInput>())

  const items = useStore(chatStore, (s) => s.items)
  const status = useStore(chatStore, (s) => s.status)
  const turnId = useStore(chatStore, (s) => s.turnId)
  const turnStatus = useStore(chatStore, (s) => s.turnStatus)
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

  const reviewItems = useMemo(
    () =>
      turnStatus === 'completed' && visible ? latestTurnItems(items, turnId, chatStore.getState().turnIdOfItem) : [],
    [turnId, turnStatus, items, visible, chatStore],
  )
  const lastPrompt = useMemo(
    () =>
      items.findLast(
        (item): item is Extract<(typeof items)[number], { kind: 'message' }> =>
          item.kind === 'message' && item.role === 'user',
      ),
    [items],
  )

  const lifecycleRef = useRef({
    onResetForLoad: () => {},
    onInitialCursor: (_transcript: Transcript) => {},
    onResyncCursor: (_transcript: Transcript, _gap: boolean) => {},
    onAgentChanged: (_to: { provider: string; model?: string | null }) => {},
  })
  const handleResetForLoad = useCallback(() => lifecycleRef.current.onResetForLoad(), [])
  const handleInitialCursor = useCallback((t: Transcript) => lifecycleRef.current.onInitialCursor(t), [])
  const handleResyncCursor = useCallback(
    (t: Transcript, gap: boolean) => lifecycleRef.current.onResyncCursor(t, gap),
    [],
  )
  const handleAgentChanged = useCallback(
    (to: { provider: string; model?: string | null }) => lifecycleRef.current.onAgentChanged(to),
    [],
  )

  const {
    session,
    operations,
    setOperations,
    loading,
    loadError,
    loadErrorCode,
    readOnly,
    readOnlyMessage,
    canForkFromTurn,
    retryLoad,
    refreshLatestTranscript,
  } = useChatTranscript({
    runnerId,
    threadId,
    embedded,
    visible,
    chatStore,
    loadedThread,
    optimisticInputs,
    onResetForLoad: handleResetForLoad,
    onInitialCursor: handleInitialCursor,
    onResyncCursor: handleResyncCursor,
    onAgentChanged: handleAgentChanged,
  })

  const isBotSession = /[\\/]bot-workspaces[\\/]/.test(session?.cwd ?? '')
  const pageTitle = session?.title
    ? isBotSession
      ? session.title.replace(/\s*·\s*对话$/, '') || session.title
      : session.title
    : '对话'
  useDocumentTitle(visible && !embedded ? pageTitle : null)

  const running =
    !readOnly &&
    (turnStatus === 'inProgress' || status === 'working' || status === 'waitingApproval' || status === 'waitingInput')
  const pendingOperation = operations.find(
    ({ status: opStatus }) =>
      opStatus === 'queued' || opStatus === 'dispatching' || opStatus === 'uncertain' || opStatus === 'failed',
  )
  const inlineDispatchOperation =
    !readOnly && !running
      ? (operations.find(({ status: opStatus }) => opStatus === 'dispatching') ??
        (operations[0]?.status === 'queued' ? operations[0] : undefined))
      : undefined
  const inlineDispatchHiddenIds = useMemo(
    () => (inlineDispatchOperation ? new Set([inlineDispatchOperation.id]) : undefined),
    [inlineDispatchOperation],
  )

  const target = useChatTarget({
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
  })

  const scroll = useChatScroll({
    threadId,
    chatStore,
    loadedThread,
    items,
    plan,
    loading,
    running,
    visible,
    inlineDispatchOperation,
  })

  const actions = useChatActions({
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
    retryModels: target.retryModels,
    getExportTurnCursor: scroll.getExportTurnCursor,
    onBeforeSend: scroll.pinToBottom,
    onSelectSession,
    composerProvider: target.composerProvider,
    crossingAgent: target.crossingAgent,
    canSwitchAgents: target.canSwitchAgents,
    needsPermission: target.needsPermission,
    managed: target.managed,
    canConfirmSends: target.canConfirmSends,
    useDefaultModel: target.useDefaultModel,
    agy: target.agy,
    model: target.model,
    effort: target.effort,
    turnModel: target.turnModel,
    selectedEffort: target.selectedEffort,
    selectedPermission: target.selectedPermission,
    queueOnSend: target.queueOnSend,
  })

  lifecycleRef.current = {
    onResetForLoad: () => {
      target.resetTargetState()
      scroll.resetScrollState()
      actions.resetActionsState()
    },
    onInitialCursor: scroll.applyInitialCursor,
    onResyncCursor: scroll.applyResyncCursor,
    onAgentChanged: target.recordPreferredTarget,
  }

  useEffect(() => {
    if (session && onSessionMeta) onSessionMeta(session, status)
  }, [session, status, onSessionMeta])

  useEffect(() => {
    onViewState?.(loading ? 'loading' : loadError ? 'error' : readOnly ? 'readOnly' : 'ready')
  }, [loading, loadError, readOnly, onViewState])

  const showFile = useCallback(
    (ref: FileRef) => {
      if (onOpenFileTab) onOpenFileTab(ref)
      else setOpenFile(ref)
    },
    [onOpenFileTab],
  )
  const forkCurrent = useCallback(() => {
    void actions.forkAndContinue()
  }, [actions.forkAndContinue])
  const composerReadOnly = useMemo(
    () =>
      readOnly
        ? {
            forking: actions.forking,
            message: readOnlyMessage ?? undefined,
            error: actions.forkTurnId ? null : actions.forkError,
            onRetry: retryLoad,
            onFork: forkCurrent,
          }
        : undefined,
    [readOnly, actions.forking, readOnlyMessage, actions.forkTurnId, actions.forkError, retryLoad, forkCurrent],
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
    actions.setExportChoice(null)
    actions.setForkTurnId(undefined)
  }, [visible, actions.setExportChoice, actions.setForkTurnId])

  if (loading) return <ChatSkeleton embedded={embedded} />

  if (loadError) {
    return (
      <ChatLoadError
        loadError={loadError}
        sessionInUse={loadErrorCode === 'session_in_use'}
        providerMismatch={loadErrorCode === 'session_provider_mismatch'}
        runnerOffline={loadErrorCode === 'runner_offline'}
        forking={actions.forking}
        forkError={actions.forkError}
        onFork={forkCurrent}
        onRetry={retryLoad}
        onBack={exitChatView}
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
          downloading={actions.exporting}
          embedded={embedded}
          touchLayout={touchLayout}
          showPaneTitle={showPaneTitle}
          toolbarHost={toolbarHost}
          recordingAction={
            compact && (
              <RecordingMenuItem
                label="录制会话"
                name={session?.title || '会话'}
                getTarget={() => scroll.scrollRef.current}
                className="min-h-8"
              />
            )
          }
          onDownload={actions.requestSessionExport}
          onBack={exitChatView}
          onShowDiff={openDiffOverlay}
          onOpenProjectArea={onOpenProjectArea}
        />
      )}

      <ConnectionBanner />
      <RetryBanner notice={retryNotice} />

      <ChatTranscriptBody
        scrollRef={scroll.scrollRef}
        onScroll={scroll.onScroll}
        embedded={embedded}
        compact={compact}
        visible={visible}
        loading={loading}
        readOnly={readOnly}
        isBotSession={isBotSession}
        session={session}
        threadId={threadId}
        items={items}
        chatStore={chatStore}
        turnTimes={turnTimes}
        turnTargets={turnTargets}
        status={status}
        turnId={turnId}
        turnStatus={turnStatus}
        running={running}
        reviewItems={reviewItems}
        diff={diff}
        plan={plan}
        settledPlan={settledPlan}
        hidePlan={hidePlan}
        hasOlder={scroll.hasOlder}
        olderCursor={scroll.olderCursor}
        loadingOlder={scroll.loadingOlder}
        olderError={scroll.olderError}
        isAtBottom={scroll.isAtBottom}
        inlineDispatchOperation={inlineDispatchOperation}
        optimisticInputs={optimisticInputs}
        canForkFromTurn={canForkFromTurn}
        forking={actions.forking}
        onOpenFile={showFile}
        onDownloadTurn={actions.requestTurnExport}
        onForkTurn={actions.requestTurnFork}
        onShowDiff={openDiffOverlay}
        onLoadOlder={() => void scroll.loadOlder()}
        onScrollToBottom={scroll.scrollToBottom}
      />

      <ChatFooterBanners
        visible={visible}
        compact={compact}
        touchLayout={touchLayout}
        readOnly={readOnly}
        showRetryLast={!readOnly && !running && turnStatus === 'failed' && Boolean(lastPrompt) && !pendingOperation}
        retrying={actions.retrying}
        sendStatus={actions.sendStatus}
        sendNotice={actions.sendNotice}
        paneApprovals={paneApprovals}
        operations={operations}
        inlineDispatchHiddenIds={inlineDispatchHiddenIds}
        queueBusy={actions.queueBusy}
        canSteerOperation={target.canSteerOperation}
        switchNotice={target.switchNotice}
        permissionNotice={target.permissionNotice}
        needsPermission={target.needsPermission}
        onRetryLastPrompt={() => void actions.retryLastPrompt()}
        onQueueAction={(id, action) => void actions.queueAction(id, action)}
        onRestoreModelSelection={target.restoreModelSelection}
      />
      <Composer
        key={threadId}
        onSend={actions.send}
        onStop={actions.stop}
        running={running}
        sendStatus={actions.sendStatus}
        disabled={readOnly}
        sessionId={threadId}
        cwd={session?.cwd}
        visible={visible}
        desktopSessionId={compact ? threadId : undefined}
        agent={target.composerAgent}
        queueOnSend={target.queueOnSend}
        sendDisabled={target.needsPermission || (target.crossingAgent && !target.canSwitchAgents)}
        model={target.model}
        effort={target.effort}
        onRetryModels={target.retryModels}
        onEffortChange={target.changeEffort}
        permission={target.needsPermission ? undefined : target.selectedPermission}
        onPermissionChange={target.changePermission}
        cards={target.permissionCards}
        fullAccessUnavailable={target.fullAccessUnavailable}
        commands={target.crossingAgent ? EMPTY_COMMANDS : commands}
        readOnly={composerReadOnly}
      />

      <ChatModals
        visible={visible}
        embedded={embedded}
        compact={compact}
        readOnly={readOnly}
        openFile={openFile}
        onCloseFile={closeFileOverlay}
        onOpenFile={showFile}
        approvals={approvals}
        showDiff={showDiff}
        diff={diff}
        onCloseDiff={closeDiffOverlay}
        forkTurnId={actions.forkTurnId}
        forking={actions.forking}
        forkError={actions.forkError}
        onCloseTurnFork={actions.closeTurnFork}
        onConfirmTurnFork={(id) => void actions.forkAndContinue(id)}
        exportChoice={actions.exportChoice}
        onCloseExport={() => actions.setExportChoice(null)}
        onRunExport={(mode) => void actions.runExport(mode)}
      />
    </div>
  )
  return (
    <PreviewContext.Provider value={previewContextValue}>
      {embedded ? <SheetPresentation centered={compact}>{conversation}</SheetPresentation> : conversation}
    </PreviewContext.Provider>
  )
}
