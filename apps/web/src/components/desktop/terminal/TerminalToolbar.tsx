import {
  Check,
  ChevronDown,
  CornerDownRight,
  FolderOpen,
  Link2,
  Maximize2,
  Minimize2,
  Pin,
  Plus,
  X,
} from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../../ui/dropdown-menu'
import {
  directoryName,
  shellName,
  TERMINAL_TOOLBAR_BUTTON,
  type TerminalMeta,
  type TerminalScope,
  type TerminalTabLike,
} from './terminalUtils'

export function TerminalToolbar({
  scopeRunnerId,
  scopeCwd,
  scopeKey,
  scopeOnline,
  showRunner,
  runnerName,
  scopes,
  scopedTerminals,
  activeTerminalId,
  statusMap,
  shells,
  editing,
  followPane,
  differentDirectory,
  fixedMismatch,
  focusedCwd,
  focusedRunnerId,
  terminalMaximized,
  onSetPickingDirectory,
  onSelectScope,
  onSetActiveTerminal,
  onSetEditing,
  onRenameTerminal,
  onRemoveTerminal,
  onAddTerminal,
  onOpenTerminalFor,
  onSetFollowPane,
  onToggleMaximized,
  onCloseDrawer,
}: {
  scopeRunnerId: string
  scopeCwd: string
  scopeKey: string
  scopeOnline: boolean
  showRunner: boolean
  runnerName: (id: string) => string
  scopes: Map<string, TerminalScope>
  scopedTerminals: TerminalTabLike[]
  activeTerminalId: string
  statusMap: Record<string, TerminalMeta>
  shells: string[]
  editing: { id: string; title: string } | null
  followPane: boolean
  differentDirectory: boolean
  fixedMismatch: boolean
  focusedCwd: string
  focusedRunnerId: string
  terminalMaximized: boolean
  onSetPickingDirectory: (picking: boolean) => void
  onSelectScope: (scope: TerminalScope) => void
  onSetActiveTerminal: (id: string) => void
  onSetEditing: (editing: { id: string; title: string } | null) => void
  onRenameTerminal: (id: string, title: string) => void
  onRemoveTerminal: (id: string) => void
  onAddTerminal: (cwd?: string, shell?: string, runnerId?: string) => void
  onOpenTerminalFor: (cwd: string, runnerId?: string) => void
  onSetFollowPane: (follow: boolean) => void
  onToggleMaximized: () => void
  onCloseDrawer: () => void
}) {
  return (
    <div
      role="toolbar"
      className="flex h-8 shrink-0 items-center gap-1.5 border-b border-border bg-[var(--workbench-toolbar)] px-2"
      aria-label="终端工具栏"
    >
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={`${TERMINAL_TOOLBAR_BUTTON} max-w-36 font-medium text-foreground/85`}
            title={showRunner ? `${runnerName(scopeRunnerId)} · ${scopeCwd || '工作区'}` : scopeCwd}
            aria-label="终端工作区"
          >
            <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.6} />
            <span className="truncate">
              {showRunner ? `${runnerName(scopeRunnerId)} · ` : ''}
              {directoryName(scopeCwd)}
            </span>
            <ChevronDown className="size-3 shrink-0 opacity-65" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" className="max-w-[min(420px,90vw)]">
          <DropdownMenuItem disabled={!scopeOnline} onSelect={() => onSetPickingDirectory(true)}>
            <FolderOpen className="size-4" />
            选择目录…
          </DropdownMenuItem>
          {[...scopes].map(([key, scope]) => (
            <DropdownMenuItem key={key} onSelect={() => onSelectScope(scope)} title={scope.cwd}>
              <FolderOpen className="size-4" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs">
                  {showRunner ? `${runnerName(scope.runnerId)} · ` : ''}
                  {directoryName(scope.cwd)}
                </div>
                <div className="truncate font-mono text-[10px] text-muted-foreground">{scope.cwd}</div>
              </div>
              {key === scopeKey && <Check className="size-3.5" />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <span className="h-4 w-px shrink-0 bg-border" aria-hidden="true" />
      <div role="tablist" aria-label="终端标签" className="scroll-x flex min-w-0 items-center gap-0.5">
        {scopedTerminals.map((term, index) => {
          const active = term.id === activeTerminalId
          const meta = statusMap[term.id]
          const shell = meta?.shell || term.shell || shells[0] || ''
          const title = term.customTitle || `${shellName(shell)} #${term.id.replace(/^term-/, '')}`
          const tooltip = [
            showRunner && runnerName(scopeRunnerId),
            shellName(shell),
            term.cwd || scopeCwd,
            meta?.pid && `PID ${meta.pid}`,
            meta?.label,
          ]
            .filter(Boolean)
            .join(' · ')
          return (
            <div
              key={term.id}
              role="tab"
              aria-selected={active}
              aria-label={title}
              title={tooltip}
              tabIndex={active ? 0 : -1}
              onClick={() => onSetActiveTerminal(term.id)}
              onDoubleClick={() => onSetEditing({ id: term.id, title })}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey) return
                const targetIndex = {
                  ArrowLeft: (index + scopedTerminals.length - 1) % scopedTerminals.length,
                  ArrowRight: (index + 1) % scopedTerminals.length,
                  Home: 0,
                  End: scopedTerminals.length - 1,
                }[e.key]
                if (targetIndex !== undefined) {
                  e.preventDefault()
                  onSetActiveTerminal(scopedTerminals[targetIndex].id)
                  e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="tab"]')[targetIndex]?.focus()
                } else if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  onSetActiveTerminal(term.id)
                } else if (e.key === 'F2') {
                  e.preventDefault()
                  onSetEditing({ id: term.id, title })
                }
              }}
              className={`group flex h-6 shrink-0 cursor-pointer select-none items-center gap-1.5 rounded px-2 text-xs transition-colors ${
                active
                  ? 'bg-secondary text-foreground'
                  : 'text-muted-foreground hover:bg-secondary/50 hover:text-foreground'
              }`}
            >
              {meta?.status === 'error' && (
                <span className="size-1.5 shrink-0 rounded-full bg-destructive" title="终端连接异常" />
              )}
              {editing && editing.id === term.id ? (
                <input
                  ref={(input) => input?.focus()}
                  aria-label="终端名称"
                  className="w-24 min-w-0 rounded bg-background px-1 outline-none ring-1 ring-ring/40"
                  value={editing.title}
                  maxLength={64}
                  onFocus={(event) => event.currentTarget.select()}
                  onChange={(event) => onSetEditing({ id: term.id, title: event.target.value })}
                  onClick={(event) => event.stopPropagation()}
                  onBlur={() => {
                    onRenameTerminal(term.id, editing.title)
                    onSetEditing(null)
                  }}
                  onKeyDown={(event) => {
                    event.stopPropagation()
                    if (event.key === 'Enter') event.currentTarget.blur()
                    if (event.key === 'Escape') onSetEditing(null)
                  }}
                />
              ) : (
                <span className="max-w-32 truncate">{title}</span>
              )}
              <button
                type="button"
                aria-label={`关闭 ${title}`}
                onClick={(e) => {
                  e.stopPropagation()
                  onRemoveTerminal(term.id)
                }}
                tabIndex={active ? 0 : -1}
                className={`flex size-4 items-center justify-center rounded text-muted-foreground hover:bg-raised hover:text-foreground group-hover:opacity-100 group-focus-within:opacity-100 ${active ? 'opacity-100' : 'opacity-0'}`}
              >
                <X className="size-3" strokeWidth={1.7} />
              </button>
            </div>
          )
        })}
      </div>
      <div className="flex shrink-0 items-center">
        <button
          type="button"
          className={TERMINAL_TOOLBAR_BUTTON}
          onClick={() => onAddTerminal(scopeCwd || undefined, undefined, scopeRunnerId)}
          title="新建终端"
          aria-label="新建终端"
        >
          <Plus className="size-4" strokeWidth={1.6} />
        </button>
        {shells.length > 1 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="flex h-6 items-center rounded px-0.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
                title="选择 Shell"
                aria-label="选择 Shell"
              >
                <ChevronDown className="size-3" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="end">
              {shells.map((shell, index) => (
                <DropdownMenuItem
                  key={shell}
                  onSelect={() => onAddTerminal(scopeCwd || undefined, shell, scopeRunnerId)}
                  title={shell}
                >
                  <span>{shellName(shell)}</span>
                  {index === 0 && <span className="ml-auto text-xs text-muted-foreground">默认</span>}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      <div className="min-w-0 flex-1" />
      {!followPane && differentDirectory && !fixedMismatch && (
        <button
          type="button"
          onClick={() => onOpenTerminalFor(focusedCwd, focusedRunnerId)}
          title={`切换至 ${showRunner ? `${runnerName(focusedRunnerId)} · ` : ''}${focusedCwd}`}
          className={`${TERMINAL_TOOLBAR_BUTTON} max-w-32 bg-secondary/40`}
        >
          <CornerDownRight className="size-3.5 shrink-0" strokeWidth={1.6} />
          <span className="truncate">
            切至 {showRunner ? `${runnerName(focusedRunnerId)} · ` : ''}
            {directoryName(focusedCwd)}
          </span>
        </button>
      )}
      <button
        type="button"
        aria-pressed={followPane}
        aria-label="跟随分屏"
        onClick={() => onSetFollowPane(!followPane)}
        title={followPane ? '跟随分屏（点击固定）' : '固定终端目录（点击跟随）'}
        className={`${TERMINAL_TOOLBAR_BUTTON} ${followPane ? 'text-[var(--workbench-focus)]' : ''}`}
      >
        {followPane ? <Link2 className="size-3.5" strokeWidth={1.7} /> : <Pin className="size-3.5" strokeWidth={1.6} />}
        <span>{followPane ? '跟随' : '固定'}</span>
      </button>
      <span className="h-4 w-px shrink-0 bg-border" aria-hidden="true" />
      <button
        type="button"
        onClick={onToggleMaximized}
        title={terminalMaximized ? '还原终端高度' : '最大化终端'}
        aria-label={terminalMaximized ? '还原终端高度' : '最大化终端'}
        className={TERMINAL_TOOLBAR_BUTTON}
      >
        {terminalMaximized ? (
          <Minimize2 className="size-3.5" strokeWidth={1.5} />
        ) : (
          <Maximize2 className="size-3.5" strokeWidth={1.5} />
        )}
      </button>
      <button
        type="button"
        onClick={onCloseDrawer}
        title="收起终端"
        aria-label="收起终端"
        className={TERMINAL_TOOLBAR_BUTTON}
      >
        <ChevronDown className="size-4" strokeWidth={1.5} />
      </button>
    </div>
  )
}
