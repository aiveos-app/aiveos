import { createContext, useContext } from 'react'
import type { MemoTarget, MemoTargetSnapshot, SessionSummary } from '@aiveos/protocol'
import { useMemoStore } from '../../lib/memos'

// The desktop workbench supplies its sidebar. Standalone mobile pages use the target list sheet.
export const MemoListContext = createContext<(target: MemoTarget, snapshot: MemoTargetSnapshot) => void>(
  (target, snapshot) => {
    const cascade =
      target.type === 'session'
        ? { runnerId: target.runnerId, sessionId: target.sessionId, projectPath: snapshot.projectPath }
        : undefined
    useMemoStore.getState().openTargetSheet(target, snapshot, cascade)
  },
)

export function useOpenSessionMemos(session: SessionSummary | null, runnerId: string, runnerName?: string) {
  const revealMemos = useContext(MemoListContext)
  return () => {
    if (!session?.id) return
    revealMemos(
      { type: 'session', runnerId, sessionId: session.id },
      {
        runnerName,
        sessionTitle: session.title || '未命名会话',
        projectPath: session.cwd || undefined,
        projectName: session.cwd?.split(/[\\/]/).filter(Boolean).pop(),
      },
    )
  }
}
