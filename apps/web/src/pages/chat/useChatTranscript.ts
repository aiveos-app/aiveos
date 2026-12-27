import type { AgentItem, ConversationOperationSummary, SessionSummary, Transcript } from '@aiveos/protocol'
import { type MutableRefObject, useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, useRunnerApi } from '../../lib/api'
import { updateConversationOperations } from '../../lib/conversation'
import { gitChanged } from '../../lib/gitReview'
import { clearSessionLists, onSessionRenamed } from '../../lib/sessionLists'
import { currentSessionStatusSeq, hydrateSessionStatuses } from '../../lib/sessionStatus'
import { clearManuallyMarkedUnread, isManuallyMarkedUnread, useSessionUnread } from '../../lib/sessionUnread'
import type { ChatStore } from '../../lib/store'
import { useRunnerSocket } from '../../lib/ws'
import { type OptimisticInput, PAGE_ITEMS, type SessionRename } from './types'

export interface UseChatTranscriptOptions {
  runnerId: string
  threadId?: string
  embedded: boolean
  visible: boolean
  chatStore: ChatStore
  loadedThread: MutableRefObject<string | null>
  optimisticInputs: MutableRefObject<Map<string, OptimisticInput>>
  onResetForLoad: () => void
  onInitialCursor: (transcript: Transcript) => void
  onResyncCursor: (transcript: Transcript, gap: boolean) => void
  onAgentChanged: (to: { provider: string; model?: string | null }) => void
}

export function useChatTranscript({
  runnerId,
  threadId,
  embedded,
  visible,
  chatStore,
  loadedThread,
  optimisticInputs,
  onResetForLoad,
  onInitialCursor,
  onResyncCursor,
  onAgentChanged,
}: UseChatTranscriptOptions) {
  const api = useRunnerApi()
  const socket = useRunnerSocket()

  const [session, setSession] = useState<SessionSummary | null>(null)
  const [operations, setOperations] = useState<ConversationOperationSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadErrorCode, setLoadErrorCode] = useState<string | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [readOnly, setReadOnly] = useState(false)
  const [readOnlyMessage, setReadOnlyMessage] = useState<string | null>(null)
  const [canForkFromTurn, setCanForkFromTurn] = useState(false)

  const latestRename = useRef<SessionRename>(undefined)
  const conversationEventVersion = useRef(0)
  const wasVisible = useRef(visible)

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
    setSession(
      rename !== renameAtStart && rename?.threadId === summary.id ? { ...summary, title: rename.title } : summary,
    )
  }, [])

  const retryLoad = useCallback(() => setLoadAttempt((attempt) => attempt + 1), [])

  // Initial load
  // biome-ignore lint/correctness/useExhaustiveDependencies: loadAttempt triggers a fresh transcript load.
  useEffect(() => {
    if (!threadId) return
    let cancelled = false
    const renameAtStart = latestRename.current
    setLoading(true)
    setLoadError(null)
    setLoadErrorCode(null)
    setOperations([])
    conversationEventVersion.current = 0
    setReadOnly(false)
    setReadOnlyMessage(null)
    setCanForkFromTurn(false)
    onResetForLoad()
    chatStore.getState().reset(threadId)

    let viewingReadOnly = false
    let readOnlyError: ApiError | null = null
    const statusSeqAtStart = currentSessionStatusSeq()

    Promise.resolve()
      .then(() => (cancelled ? undefined : api.openSession(threadId)))
      .then(() => (cancelled ? undefined : api.session(threadId, { items: PAGE_ITEMS })))
      .catch((err) => {
        if (cancelled) return
        if (!(err instanceof ApiError) || (err.code !== 'session_in_use' && err.code !== 'session_provider_mismatch'))
          throw err
        viewingReadOnly = true
        readOnlyError = err
        return api.session(threadId, { items: PAGE_ITEMS })
      })
      .then((transcript) => {
        if (cancelled || !transcript) return
        setReadOnly(viewingReadOnly)
        setReadOnlyMessage(readOnlyError?.code === 'session_provider_mismatch' ? readOnlyError.message : null)
        onInitialCursor(transcript)
        setLoadedSession(transcript.session, renameAtStart)
        setOperations(transcript.operations ?? [])
        setCanForkFromTurn(Boolean(transcript.canForkFromTurn))
        const items: AgentItem[] = transcript.turns.flatMap((turn) => turn.items)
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
        loadedThread.current = threadId
        setLoading(false)
      })

    return () => {
      cancelled = true
      if (loadedThread.current === threadId) loadedThread.current = null
    }
  }, [api, chatStore, threadId, loadAttempt, setLoadedSession, runnerId, loadedThread, onInitialCursor, onResetForLoad])

  // Socket events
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
        onAgentChanged(event.to)
      }
    })
    socket.subscribe(threadId)
    return () => {
      unsubscribe()
      socket.unsubscribe(threadId)
    }
  }, [
    chatStore,
    socket,
    threadId,
    loading,
    loadError,
    readOnly,
    runnerId,
    embedded,
    session?.cwd,
    loadedThread,
    optimisticInputs,
    onAgentChanged,
  ])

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
      const gap = Boolean(transcript.hasMore && before.size > 0 && !items.some((item) => before.has(item.id)))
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
      onResyncCursor(transcript, gap)
    },
    [chatStore, loadedThread, onResyncCursor, runnerId, setLoadedSession, threadId],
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
    [api, chatStore, loadedThread, mergeLatestTranscript, threadId],
  )

  // Resume readOnly session on becoming visible again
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
  }, [api, chatStore, loadedThread, mergeLatestTranscript, readOnly, threadId, visible])

  // Re-sync transcript on socket reconnect
  useEffect(() => {
    if (!threadId || readOnly) return
    let cancelled = false
    let previous = socket.state

    const unsubscribe = socket.onState((state) => {
      if (state === 'connecting') return
      const reconnected = state === 'open' && previous === 'closed'
      previous = state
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
  }, [loadError, loadErrorCode, loadedThread, refreshLatestTranscript, socket, threadId, readOnly])

  return {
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
  }
}
