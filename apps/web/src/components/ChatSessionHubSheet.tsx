import type { SessionSummary, Usage } from '@aiveos/protocol'
import { FolderOpen, GitBranch, GitFork, NotebookPen, SlidersHorizontal } from 'lucide-react'
import type { ReactNode } from 'react'
import ProviderIcon from './ProviderIcon'
import SessionInfoDetails from './SessionInfo'
import Sheet from './Sheet'

export interface ChatSessionHubSheetProps {
  session: SessionSummary | null
  title: string
  isBot: boolean
  statusText: string
  statusPillClass: string
  statusDotClass: string
  statusPulse?: boolean
  usage: Usage | null
  hasDiff: boolean
  memoCount: number
  downloading: boolean
  projectCwd?: string
  onClose: () => void
  onDownload: () => void
  onShowDiff: () => void
  onOpenSettings: () => void
  onOpenMemos: () => void
  onOpenProjectArea?: (cwd: string, area: 'files' | 'git') => void
}

export default function ChatSessionHubSheet({
  session,
  title,
  isBot,
  statusText,
  statusPillClass,
  statusDotClass,
  statusPulse = false,
  usage,
  hasDiff,
  memoCount,
  downloading,
  projectCwd,
  onClose,
  onDownload,
  onShowDiff,
  onOpenSettings,
  onOpenMemos,
  onOpenProjectArea,
}: ChatSessionHubSheetProps) {
  const canOpenProject = Boolean(projectCwd && onOpenProjectArea)

  return (
    <Sheet title="会话运行信息" closeLabel="关闭" onClose={onClose}>
      <div className="space-y-3 px-4 pt-1 pb-4">
        {/* Full untruncated session summary card */}
        <div className="rounded-2xl border border-border/65 bg-secondary/45 px-3.5 py-3">
          <div className="flex items-start justify-between gap-2.5">
            <div className="min-w-0 flex-1 text-[15px] font-semibold leading-snug text-foreground wrap-anywhere">
              {title}
            </div>
            <span
              className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${statusPillClass}`}
            >
              <span
                aria-hidden="true"
                className={`size-1.5 rounded-full ${statusDotClass} ${statusPulse ? 'motion-safe:animate-pulse' : ''}`}
              />
              {statusText}
            </span>
          </div>
          {session?.cwd && (
            <div className="mt-1.5 flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground/80">
              {session.provider && <ProviderIcon provider={session.provider} className="size-3.5 shrink-0" />}
              <span className="truncate">{isBot ? 'Bot 工作区' : session.cwd}</span>
            </div>
          )}
        </div>

        {/* Contextual diff banner when current turn has code changes */}
        {hasDiff && (
          <button
            type="button"
            onClick={() => {
              onClose()
              onShowDiff()
            }}
            className="flex w-full items-center gap-2.5 rounded-2xl border border-success/30 bg-success/10 px-3.5 py-2.5 text-left transition-colors active:bg-success/18"
          >
            <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-success/15 text-success">
              <GitFork aria-hidden="true" className="size-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] font-semibold text-foreground">查看本轮文件改动</span>
              <span className="block text-[11px] text-muted-foreground">快速预览当前会话产生的代码 Diff</span>
            </span>
          </button>
        )}

        {/* Quick 4-tile navigation & tools grid */}
        <div className={`grid gap-2 ${canOpenProject ? 'grid-cols-4' : 'grid-cols-2'}`}>
          {canOpenProject && projectCwd && onOpenProjectArea && (
            <>
              <HubTile
                icon={<FolderOpen className="size-[18px]" />}
                onClick={() => {
                  onClose()
                  onOpenProjectArea(projectCwd, 'files')
                }}
              >
                项目文件
              </HubTile>
              <HubTile
                icon={<GitBranch className="size-[18px]" />}
                onClick={() => {
                  onClose()
                  onOpenProjectArea(projectCwd, 'git')
                }}
              >
                项目 Git
              </HubTile>
            </>
          )}
          {session?.id && (
            <HubTile
              icon={<NotebookPen className="size-[18px]" />}
              badge={memoCount > 0 ? memoCount : undefined}
              onClick={() => {
                onClose()
                onOpenMemos()
              }}
            >
              备忘录
            </HubTile>
          )}
          <HubTile
            icon={<SlidersHorizontal className="size-[18px]" />}
            onClick={() => {
              onClose()
              onOpenSettings()
            }}
          >
            显示设置
          </HubTile>
        </div>

        {/* Runtime environment, context window usage & Markdown export */}
        <div className="rounded-2xl border border-border/65 bg-secondary/35 px-3.5 py-3">
          <SessionInfoDetails
            provider={session?.provider}
            usage={usage}
            contextWindow={session?.contextWindow}
            onDownload={onDownload}
            downloading={downloading}
          />
        </div>
      </div>
    </Sheet>
  )
}

function HubTile({
  icon,
  badge,
  onClick,
  children,
}: {
  icon: ReactNode
  badge?: number
  onClick: () => void
  children: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="relative flex min-h-[66px] flex-col items-center justify-center gap-1.5 rounded-2xl border border-border/60 bg-secondary/55 px-1.5 py-2 text-[11.5px] font-medium text-foreground/90 transition-[background-color,transform] duration-100 active:scale-95 active:bg-raised"
    >
      <span aria-hidden="true" className="text-muted-foreground">
        {icon}
      </span>
      <span className="truncate">{children}</span>
      {badge !== undefined && (
        <span className="absolute top-1.5 right-2 rounded-full bg-foreground/90 px-1.5 py-0.2 text-[10px] font-semibold text-background tabular-nums">
          {badge}
        </span>
      )}
    </button>
  )
}
