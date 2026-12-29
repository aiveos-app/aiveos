import {
  BrainCircuit,
  Files as FilesIcon,
  GitBranch,
  Globe,
  MessageCircleMore,
  Settings as SettingsIcon,
  Star,
  StickyNote,
} from 'lucide-react'
import type { SidebarTab, WorkbenchTab } from '../../../lib/workbench'
import { ChromeButton } from './WorkbenchChrome'

export function WorkbenchNavRail({
  sidebarOpen,
  sidebarTab,
  activeTab,
  pendingApprovals,
  hasUnreadSessions,
  openMemosCount = 0,
  explorerRoot,
  gitCount,
  onSelectSidebarTab,
  onShowFiles,
  onOpenGit,
  onOpenPreview,
  onOpenSettings,
}: {
  sidebarOpen: boolean
  sidebarTab: SidebarTab
  activeTab?: WorkbenchTab
  pendingApprovals: number
  hasUnreadSessions: boolean
  openMemosCount?: number
  explorerRoot: string
  gitCount: number
  onSelectSidebarTab: (tab: SidebarTab) => void
  onShowFiles: () => void
  onOpenGit: () => void
  onOpenPreview: () => void
  onOpenSettings: () => void
}) {
  return (
    <nav
      aria-label="工作区导航"
      className="flex w-[47px] shrink-0 flex-col items-center gap-2 border-r border-border bg-[var(--workbench-rail)] py-2"
    >
      <div className="relative">
        <ChromeButton
          label="会话"
          active={sidebarOpen && sidebarTab === 'agents'}
          onClick={() => onSelectSidebarTab('agents')}
        >
          <MessageCircleMore className="size-[18px]" strokeWidth={1.65} />
        </ChromeButton>
        {pendingApprovals > 0 ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-0 right-0 size-1.5 rounded-full bg-warning"
          />
        ) : hasUnreadSessions ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-0 right-0 size-1.5 rounded-full bg-unread"
          />
        ) : null}
      </div>
      <ChromeButton label="文件" active={sidebarOpen && sidebarTab === 'files'} onClick={onShowFiles}>
        <FilesIcon className="size-[18px]" strokeWidth={1.65} />
      </ChromeButton>
      <div className="relative">
        <ChromeButton
          label="Bots"
          active={sidebarOpen && sidebarTab === 'bots'}
          onClick={() => onSelectSidebarTab('bots')}
        >
          <BrainCircuit className="size-[18px]" strokeWidth={1.65} />
        </ChromeButton>
        {pendingApprovals > 0 && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-0 right-0 size-1.5 rounded-full bg-warning"
          />
        )}
      </div>
      <ChromeButton
        label="源代码管理"
        active={sidebarOpen && sidebarTab === 'git'}
        disabled={!explorerRoot}
        onClick={onOpenGit}
      >
        <span className="relative">
          <GitBranch className="size-[17px]" strokeWidth={1.65} />
          {gitCount > 0 && (
            <span className="absolute -right-2 -top-2 rounded-full bg-primary px-1 text-[10px] font-medium leading-4 text-primary-foreground">
              {gitCount}
            </span>
          )}
        </span>
      </ChromeButton>
      <ChromeButton label="应用预览" active={activeTab?.kind === 'preview'} onClick={onOpenPreview}>
        <Globe className="size-[17px]" />
      </ChromeButton>
      <ChromeButton
        label="收藏"
        active={sidebarOpen && sidebarTab === 'favorites'}
        onClick={() => onSelectSidebarTab('favorites')}
      >
        <Star className="size-[18px]" strokeWidth={1.65} />
      </ChromeButton>
      <div className="relative">
        <ChromeButton
          label="备忘录"
          active={sidebarOpen && sidebarTab === 'memos'}
          onClick={() => onSelectSidebarTab('memos')}
        >
          <StickyNote className="size-[18px]" strokeWidth={1.65} />
        </ChromeButton>
        {openMemosCount > 0 && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-0 right-0 size-1.5 rounded-full bg-amber-400"
          />
        )}
      </div>
      <div className="mt-auto">
        <ChromeButton label="设置" active={activeTab?.kind === 'settings'} onClick={onOpenSettings}>
          <SettingsIcon className="size-[18px]" strokeWidth={1.65} />
        </ChromeButton>
      </div>
    </nav>
  )
}
