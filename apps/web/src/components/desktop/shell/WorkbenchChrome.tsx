import type { ReactNode } from 'react'
import { ArrowRight, Focus, FolderOpen, PanelLeft, PanelRight, Search, Terminal as TerminalIcon } from 'lucide-react'
import { shortPath } from '../../../lib/format'
import { RunnerScopeContext } from '../../../lib/runnerScope'
import type { WorkbenchTab } from '../../../lib/workbench'
import { BotIcon, isBotChatTab } from '../../BotIcon'
import { PaneLoadingBar } from '../../LoadingStates'
import ProviderIcon from '../../ProviderIcon'
import { RunnerConnectionDetails } from '../../RunnerConnectionStatus'
import { useUpdateBadge } from '../../UpdateBadge'
import { WorkbenchLayoutMenu } from '../WorkbenchLayoutMenu'
import LucidGlass from '../lucid/LucidGlass'

export const SIDEBAR_LABELS = {
  agents: '会话',
  files: '资源管理器',
  favorites: '收藏',
  git: '源代码管理',
  bots: 'Bots',
}

export function PaneFallback() {
  return <PaneLoadingBar label="正在加载面板…" />
}

export function WorkbenchBrand({ unified, runnerOnline }: { unified: boolean; runnerOnline: boolean }) {
  const badge = useUpdateBadge({ unified, runnerOnline })
  return (
    <div className="flex shrink-0 items-center gap-2 px-1">
      <img src="/icon-192.png" alt="" className="size-[19px] rounded-[5px]" />
      <span className="text-[13px] leading-4 font-semibold tracking-tight">AiveOS</span>
      {badge}
    </div>
  )
}

export function EmptyWorkbench({
  workspace,
  actions,
}: {
  workspace: string
  actions: { label: string; icon: ReactNode; run: () => void; key?: string; disabled?: boolean }[]
}) {
  return (
    <div className="workbench-empty grid h-full min-w-0 place-items-center overflow-y-auto px-7 py-10">
      <div className="w-full min-w-0 max-w-[380px]">
        <div className="mb-6 flex items-center gap-3.5">
          <div className="grid size-11 shrink-0 place-items-center rounded-[12px] border border-primary/20 bg-primary/8 text-primary">
            <FolderOpen className="size-5" strokeWidth={1.6} />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-[22px] leading-tight font-semibold tracking-tight">
              {workspace.split(/[\\/]/).filter(Boolean).at(-1) || 'AiveOS'}
            </h1>
            {workspace && (
              <p title={workspace} className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
                {shortPath(workspace, 3)}
              </p>
            )}
          </div>
        </div>
        <div className="divide-y divide-border rounded-xl border border-border bg-card/55">
          {actions.map(({ label, icon, run, key, disabled }) => (
            <button
              type="button"
              onClick={run}
              disabled={disabled}
              key={label}
              className="flex min-h-11 w-full items-center gap-3 px-3.5 text-left text-[13px] first:rounded-t-xl last:rounded-b-xl hover:bg-secondary focus-visible:bg-secondary disabled:opacity-45"
            >
              <span className="text-primary">{icon}</span>
              <span className="flex-1">{label}</span>
              {key ? (
                <kbd className="workbench-key">{key}</kbd>
              ) : (
                <ArrowRight className="size-3.5 text-muted-foreground" />
              )}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

export function ChromeButton({
  label,
  shortcut,
  active,
  onClick,
  disabled,
  children,
}: {
  label: string
  shortcut?: string
  active?: boolean
  onClick: () => void
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      title={shortcut ? `${label} (${shortcut})` : label}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      disabled={disabled}
      className="workbench-icon"
    >
      {children}
    </button>
  )
}

export function WorkbenchHeader({
  sidebarOpen,
  terminalOpen,
  inspectorOpen,
  focusRunnerId,
  unified,
  runnerOnline,
  mod,
  portalContainer,
  onToggleSidebar,
  onOpenPalette,
  onToggleTerminal,
  onToggleInspector,
}: {
  sidebarOpen: boolean
  terminalOpen: boolean
  inspectorOpen: boolean
  focusRunnerId: string
  unified: boolean
  runnerOnline: boolean
  mod: string
  portalContainer: HTMLElement | null
  onToggleSidebar: () => void
  onOpenPalette: () => void
  onToggleTerminal: () => void
  onToggleInspector: () => void
}) {
  return (
    <header className="grid h-[47px] shrink-0 grid-cols-[minmax(0,1fr)_minmax(230px,410px)_minmax(0,1fr)] items-center gap-3 border-b border-border bg-[var(--workbench-toolbar)] px-3">
      <div className="flex min-w-0 items-center gap-2">
        <ChromeButton label="切换侧边栏" active={sidebarOpen} shortcut={mod + 'B'} onClick={onToggleSidebar}>
          <PanelLeft className="size-4" strokeWidth={1.7} />
        </ChromeButton>
        <RunnerScopeContext.Provider value={focusRunnerId}>
          <WorkbenchBrand unified={unified} runnerOnline={runnerOnline} />
        </RunnerScopeContext.Provider>
      </div>
      <button
        type="button"
        onClick={onOpenPalette}
        aria-label="命令面板"
        className="flex h-[30px] min-w-0 items-center gap-2 rounded-lg border border-border bg-background/70 px-2.5 text-left text-xs text-muted-foreground transition-colors hover:border-input hover:text-foreground"
      >
        <Search aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={1.7} />
        <span className="flex-1 truncate">搜索会话或输入命令</span>
        <kbd className="workbench-key">{mod}K</kbd>
      </button>
      <div className="flex items-center justify-end gap-1">
        <LucidGlass />
        <WorkbenchLayoutMenu container={portalContainer} />
        <ChromeButton label="终端抽屉" active={terminalOpen} shortcut={mod + 'J'} onClick={onToggleTerminal}>
          <TerminalIcon className="size-4" strokeWidth={1.7} />
        </ChromeButton>
        <ChromeButton label="右侧检查器" active={inspectorOpen} shortcut={mod + 'I'} onClick={onToggleInspector}>
          <PanelRight className="size-4" strokeWidth={1.7} />
        </ChromeButton>
      </div>
    </header>
  )
}

export function WorkbenchStatusBar({
  activeTab,
  paneCount,
  focusedPane,
  connection,
  focusConnectionText,
  focusRunnerId,
  focusEngine,
  focusSessionStatus,
  focusCwd,
  pendingApprovals,
  onOpenInspector,
}: {
  activeTab?: WorkbenchTab
  paneCount: number
  focusedPane: number
  connection: string
  focusConnectionText: string
  focusRunnerId: string
  focusEngine: string
  focusSessionStatus?: string
  focusCwd?: string
  pendingApprovals: number
  onOpenInspector: () => void
}) {
  return (
    <footer
      role="contentinfo"
      aria-label="焦点分屏状态栏"
      className="flex h-7 shrink-0 items-center gap-3 border-t border-border bg-[var(--workbench-rail)] px-3 text-[11px] text-muted-foreground"
    >
      <span
        className="flex shrink-0 items-center gap-1.5 text-[var(--workbench-focus)]"
        title={activeTab?.title || '空白分屏'}
      >
        <Focus className="size-3.5" strokeWidth={1.6} />
        {paneCount > 1 ? `分屏 ${focusedPane + 1}` : '焦点'}
      </span>
      <span className="flex min-w-0 items-center gap-1.5">
        <span
          aria-hidden="true"
          className={`size-1.5 shrink-0 rounded-full ${connection === 'open' ? 'bg-success' : connection === 'connecting' ? 'bg-warning' : 'bg-destructive'}`}
        />
        <span className="truncate" title={focusConnectionText}>
          {focusConnectionText}
        </span>
        {connection === 'open' && <RunnerConnectionDetails key={focusRunnerId} scope={focusRunnerId} />}
      </span>
      <span className="flex shrink-0 items-center gap-1.5 font-medium text-foreground/90" title="焦点分屏引擎">
        {activeTab?.kind === 'chat' &&
          (isBotChatTab(activeTab) ? (
            <BotIcon icon={activeTab.botIcon} className="size-3.5" />
          ) : (
            <ProviderIcon provider={activeTab.provider} className="size-3.5" />
          ))}
        {focusEngine}
      </span>
      {focusSessionStatus && (
        <span className="shrink-0" title="焦点会话状态">
          {focusSessionStatus}
        </span>
      )}
      {focusCwd && (
        <span title={focusCwd} className="min-w-0 flex-1 truncate font-mono">
          {focusCwd}
        </span>
      )}
      <div className="ml-auto flex shrink-0 items-center gap-3">
        {pendingApprovals > 0 && (
          <button type="button" onClick={onOpenInspector} className="rounded px-1 text-warning hover:bg-secondary">
            {pendingApprovals} 项待审批
          </button>
        )}
      </div>
    </footer>
  )
}
