import type { AgentItem, SessionSummary } from '@aiveos/protocol'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useRunnerApi } from '../../lib/api'
import {
  downloadMarkdown,
  type ExportMode,
  markdownFilename,
  sessionMarkdown,
  turnMarkdown,
} from '../../lib/exportMarkdown'
import { notifySessionCreated } from '../../lib/sessionLists'
import type { ChatStore } from '../../lib/store'
import { exportTurns } from '../../lib/transcriptPages'
import { type ExportChoice, PAGE_ITEMS } from './types'

export interface UseChatExportAndForkOptions {
  runnerId: string
  threadId?: string
  session: SessionSummary | null
  chatStore: ChatStore
  getExportTurnCursor: (id: string) => string | undefined
  onSelectSession?: (session: SessionSummary) => void
}

export function useChatExportAndFork({
  runnerId,
  threadId,
  session,
  chatStore,
  getExportTurnCursor,
  onSelectSession,
}: UseChatExportAndForkOptions) {
  const api = useRunnerApi()

  const [exporting, setExporting] = useState(false)
  const [exportChoice, setExportChoice] = useState<ExportChoice | null>(null)
  const [forking, setForking] = useState(false)
  const [forkError, setForkError] = useState<string | null>(null)
  const [forkTurnId, setForkTurnId] = useState<string>()
  const forkRequest = useRef<symbol | null>(null)

  useLayoutEffect(
    () => () => {
      forkRequest.current = null
    },
    [threadId],
  )

  const resetForkState = useCallback(() => {
    setForking(false)
    setForkError(null)
    setForkTurnId(undefined)
  }, [])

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
        cursor: getExportTurnCursor(id),
      })
    },
    [getExportTurnCursor, session],
  )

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

  const closeTurnFork = useCallback(() => {
    setForkTurnId(undefined)
    setForkError(null)
  }, [])

  return {
    exporting,
    exportChoice,
    setExportChoice,
    forking,
    forkError,
    forkTurnId,
    setForkTurnId,
    resetForkState,
    requestSessionExport,
    requestTurnExport,
    runExport,
    forkAndContinue,
    requestTurnFork,
    closeTurnFork,
  }
}
