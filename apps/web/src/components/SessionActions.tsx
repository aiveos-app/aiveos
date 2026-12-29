import { SessionPalette } from './SessionColors'
import { useState } from 'react'
import type { SessionSummary } from '@aiveos/protocol'
import { Button } from './ui/button'
import { useRunnerApi } from '../lib/api'
import { useMemoStore } from '../lib/memos'
import { useRunnerId } from '../lib/runnerScope'
import { useSessionUnread } from '../lib/sessionUnread'
import { getRunnerSocket } from '../lib/ws'
import Sheet from './Sheet'
import SessionRenameSheet from './SessionRenameSheet'

type Mode = 'menu' | 'rename' | 'confirmDelete'

export default function SessionActions({
  session,
  initialMode = 'menu',
  onClose,
  onRename,
  onDelete,
  onArchived,
  onPinned,
}: {
  session: SessionSummary
  initialMode?: Mode
  onClose: () => void
  onRename: (name: string) => void | Promise<void>
  onDelete: () => void | Promise<void>
  /**
   * Reported AFTER the server accepted it, so the list never shows a state the
   * backend does not have. The request itself is made here rather than by the
   * caller because a failure has to keep this sheet open with the reason on it —
   * closing optimistically and showing a banner on the page underneath is how a
   * failed archive comes to look like it worked.
   */
  onArchived: (archived: boolean) => void
  onPinned: (pinned: boolean) => void
}) {
  const api = useRunnerApi()
  const runnerId = useRunnerId()
  const unread = useSessionUnread(runnerId, session.id)
  const [mode, setMode] = useState<Mode>(initialMode)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const archived = session.archived === true
  const pinned = session.pinned === true

  async function toggleArchive() {
    setBusy(true)
    setError(null)
    try {
      await api.archiveSession(session.id, !archived)
      // Only after the await: this is what closes the sheet, and closing it
      // first would take the error message away with it.
      onArchived(!archived)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function togglePin() {
    setBusy(true)
    setError(null)
    try {
      await api.pinSession(session.id, !pinned)
      onPinned(!pinned)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function deleteSession() {
    setBusy(true)
    setError(null)
    try {
      await onDelete()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (mode === 'rename') {
    return <SessionRenameSheet title={session.title} onClose={onClose} onRename={onRename} />
  }

  if (mode === 'confirmDelete') {
    // Deleting a thread is irreversible on both providers — the transcript is
    // gone with no undo — so this sheet is not dismissable by tapping outside.
    //
    // Stays a Sheet rather than becoming ui/alert-dialog: the whole reason this
    // app draws bottom sheets is that a centred dialog puts its buttons at the
    // top of a phone, out of thumb reach (see the note in Sheet.tsx). Radix's
    // Dialog already gives us the focus trap and scroll lock an AlertDialog
    // would have added on top.
    return (
      <Sheet onClose={onClose} dismissable={false}>
        <div className="space-y-3 px-4 pt-3 pb-4">
          <h2 className="text-base font-medium text-foreground">删除这个会话？</h2>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            「{session.title || '未命名会话'}」的{session.conversationManaged ? ' AiveOS ' : ''}对话记录会被永久删除，
            <span className="text-foreground/90">无法恢复</span>。
            {session.conversationManaged ? '各代理的原生记录可在对应 CLI 中管理。' : '工作目录里的文件不受影响。'}
          </p>
          {error && <div className="text-[12px] text-destructive">{error}</div>}
          <Button
            variant="destructive"
            onClick={deleteSession}
            disabled={busy}
            className="tap h-auto w-full py-3 text-[15px]"
          >
            确认删除
          </Button>
          <Button variant="secondary" onClick={onClose} disabled={busy} className="tap h-auto w-full py-3 text-[15px]">
            取消
          </Button>
        </div>
      </Sheet>
    )
  }

  return (
    <Sheet onClose={onClose}>
      <div className="px-4 pt-2 pb-4">
        <div className="mb-3 truncate text-[13px] text-muted-foreground">{session.title || '未命名会话'}</div>
        {error && <div className="mb-2 text-[12px] text-destructive">{error}</div>}
        <SessionPalette id={session.id} close={onClose} disabled={busy} />
        <div className="space-y-2">
          <Action disabled={busy} onClick={() => setMode('rename')}>
            重命名
          </Action>
          <Action
            disabled={busy}
            onClick={() => {
              onClose()
              useMemoStore.getState().openTargetSheet(
                { type: 'session', runnerId, sessionId: session.id },
                {
                  sessionTitle: session.title || '未命名会话',
                  projectPath: session.cwd || undefined,
                  projectName: session.cwd ? session.cwd.split(/[\\/]/).filter(Boolean).pop() : undefined,
                },
                { runnerId, projectPath: session.cwd || undefined, sessionId: session.id },
              )
            }}
          >
            会话备忘录
          </Action>
          <Action
            disabled={busy}
            onClick={() => {
              void getRunnerSocket(runnerId).setSessionUnread(session.id, !unread, { manual: !unread })
              onClose()
            }}
          >
            {unread ? '标为已读' : '标为未读'}
          </Action>
          {/* Labelled with what it will do, not with what the session is. The
              two states are only distinguishable here if the row says so, and a
              session in the archive is exactly where 归档 would be a dead end:
              it was already archived, so tapping it again did nothing visible. */}
          <Action disabled={busy} onClick={toggleArchive}>
            {archived ? '取消归档（回到列表）' : '归档（从列表隐藏，记录保留）'}
          </Action>
          <Action disabled={busy} onClick={togglePin}>
            {pinned ? '取消置顶' : '置顶（排在最前）'}
          </Action>
          {session.canDelete !== false && (
            <Action variant="destructive" disabled={busy} onClick={() => setMode('confirmDelete')}>
              删除会话
            </Action>
          )}
          <Action disabled={busy} onClick={onClose}>
            取消
          </Action>
        </div>
      </div>
    </Sheet>
  )
}

/** One row in the actions sheet -- was four copies of the same class string. */
function Action({
  onClick,
  variant = 'secondary',
  disabled = false,
  children,
}: {
  onClick: () => void
  variant?: 'secondary' | 'destructive'
  disabled?: boolean
  children: React.ReactNode
}) {
  return (
    <Button variant={variant} onClick={onClick} disabled={disabled} className="tap h-auto w-full py-3 text-[15px]">
      {children}
    </Button>
  )
}
