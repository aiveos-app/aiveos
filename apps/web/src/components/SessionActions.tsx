import type { SessionSummary } from '@aiveos/protocol'
import { Archive, ArchiveRestore, Mail, MailOpen, NotebookPen, Pencil, Pin, PinOff, Trash2 } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { useRunnerApi } from '../lib/api'
import { relativeTime } from '../lib/format'
import { useRunnerId } from '../lib/runnerScope'
import { useSessionUnread } from '../lib/sessionUnread'
import { getRunnerSocket } from '../lib/ws'
import { useOpenSessionMemos } from './memos/useOpenSessionMemos'
import ProviderIcon from './ProviderIcon'
import { SessionPalette } from './SessionColors'
import SessionRenameSheet from './SessionRenameSheet'
import Sheet from './Sheet'
import { Button } from './ui/button'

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
  const openSessionMemos = useOpenSessionMemos(session, runnerId)
  const unread = useSessionUnread(runnerId, session.id)
  const [mode, setMode] = useState<Mode>(initialMode)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const archived = session.archived === true
  const pinned = session.pinned === true
  const directory = session.cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? session.cwd

  async function toggleArchive() {
    setBusy(true)
    setError(null)
    try {
      await api.archiveSession(session.id, !archived)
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
    return (
      <Sheet onClose={onClose} dismissable={false}>
        <div className="space-y-3 px-4 pt-3 pb-4">
          <h2 className="text-base font-semibold text-foreground">删除这个会话？</h2>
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
            className="tap h-auto w-full rounded-xl py-3 text-[15px]"
          >
            确认删除
          </Button>
          <Button
            variant="secondary"
            onClick={onClose}
            disabled={busy}
            className="tap h-auto w-full rounded-xl py-3 text-[15px]"
          >
            取消
          </Button>
        </div>
      </Sheet>
    )
  }

  return (
    <Sheet onClose={onClose}>
      <div className="space-y-3 px-4 pt-2 pb-4">
        {/* Session summary header */}
        <div className="rounded-2xl border border-border/60 bg-secondary/45 px-3.5 py-2.5">
          <div className="line-clamp-2 text-[14px] font-semibold leading-5 text-foreground">
            {session.title || '未命名会话'}
          </div>
          <div className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <ProviderIcon provider={session.provider} className="size-3.5 shrink-0" />
            {directory && <span className="truncate">{directory}</span>}
            <span>·</span>
            <span className="shrink-0 tabular-nums">{relativeTime(session.updatedAt)}</span>
          </div>
        </div>

        {error && <div className="rounded-xl bg-destructive/15 px-3 py-2 text-[12px] text-destructive">{error}</div>}

        {/* 4-tile primary action grid */}
        <div className="grid grid-cols-4 gap-2">
          <QuickTile
            disabled={busy}
            active={pinned}
            icon={pinned ? <PinOff className="size-5" /> : <Pin className="size-5" />}
            onClick={togglePin}
          >
            {pinned ? (
              '取消置顶'
            ) : (
              <>
                置顶<span className="sr-only">（排在最前）</span>
              </>
            )}
          </QuickTile>

          <QuickTile disabled={busy} icon={<Pencil className="size-5" />} onClick={() => setMode('rename')}>
            重命名
          </QuickTile>

          <QuickTile
            disabled={busy}
            icon={<NotebookPen className="size-5" />}
            onClick={() => {
              onClose()
              openSessionMemos()
            }}
          >
            备忘录
          </QuickTile>

          <QuickTile
            disabled={busy}
            active={unread}
            icon={unread ? <MailOpen className="size-5" /> : <Mail className="size-5" />}
            onClick={() => {
              void getRunnerSocket(runnerId).setSessionUnread(session.id, !unread, { manual: !unread })
              onClose()
            }}
          >
            {unread ? '标为已读' : '标为未读'}
          </QuickTile>
        </div>

        {/* Color mark palette */}
        <div className="rounded-2xl border border-border/60 bg-secondary/40 px-2.5 pt-2 pb-1 [&>div]:mb-0">
          <SessionPalette id={session.id} close={onClose} disabled={busy} />
        </div>

        {/* Secondary & destructive actions */}
        <div className="overflow-hidden rounded-2xl border border-border/60 bg-secondary/45 divide-y divide-border/50">
          <button
            type="button"
            disabled={busy}
            onClick={toggleArchive}
            className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors active:bg-raised disabled:opacity-50"
          >
            {archived ? (
              <ArchiveRestore aria-hidden="true" className="size-[18px] shrink-0 text-sky-400" />
            ) : (
              <Archive aria-hidden="true" className="size-[18px] shrink-0 text-muted-foreground" />
            )}
            <span className="min-w-0 flex-1">
              <span className="block text-[14px] font-medium text-foreground">
                {archived ? '取消归档' : '归档会话'}
              </span>
              <span className="block text-[11px] text-muted-foreground">
                {archived ? '恢复到主会话列表' : '从列表隐藏，对话记录仍保留'}
              </span>
            </span>
          </button>

          {session.canDelete !== false && (
            <button
              type="button"
              disabled={busy}
              onClick={() => setMode('confirmDelete')}
              className="flex w-full items-center gap-3 px-4 py-3 text-left text-destructive transition-colors active:bg-destructive/15 disabled:opacity-50"
            >
              <Trash2 aria-hidden="true" className="size-[18px] shrink-0" />
              <span className="text-[14px] font-medium">删除会话</span>
            </button>
          )}
        </div>

        <Button
          variant="secondary"
          onClick={onClose}
          disabled={busy}
          className="tap h-auto w-full rounded-xl py-2.5 text-[14px] text-muted-foreground"
        >
          取消
        </Button>
      </div>
    </Sheet>
  )
}

function QuickTile({
  icon,
  active = false,
  disabled = false,
  onClick,
  children,
}: {
  icon: ReactNode
  active?: boolean
  disabled?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`flex min-h-[70px] flex-col items-center justify-center gap-1.5 rounded-2xl border px-1.5 py-2.5 text-[12px] font-medium transition-[background-color,transform] duration-100 active:scale-95 disabled:opacity-50 ${
        active
          ? 'border-amber-400/35 bg-amber-400/12 text-amber-300'
          : 'border-border/60 bg-secondary/65 text-foreground/90 active:bg-raised'
      }`}
    >
      <span aria-hidden="true" className="opacity-90">
        {icon}
      </span>
      <span className="truncate">{children}</span>
    </button>
  )
}
