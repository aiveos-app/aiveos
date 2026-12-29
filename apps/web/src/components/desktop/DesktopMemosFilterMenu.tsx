import type { RunnerInfo } from '@aiveos/protocol'
import { Download, ListFilter, Shield, ShieldCheck, Trash2 } from 'lucide-react'
import type { MemoSecurityTab, MemoVaultSummary } from '../../lib/memos'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu'
import { AGENT_TOOL_BUTTON } from './agents/agentSidebarUtils'

export function DesktopMemosFilterMenu({
  hasExtraFilter,
  onlyPinned,
  onlyOpen,
  viewMode,
  runnerFilter,
  runners,
  vault,
  trashedCount,
  onOnlyPinnedChange,
  onOnlyOpenChange,
  onViewModeChange,
  onRunnerFilterChange,
  onOpenSecurity,
}: {
  hasExtraFilter: boolean
  onlyPinned: boolean
  onlyOpen: boolean
  viewMode: 'timeline' | 'category' | 'tree'
  runnerFilter: string
  runners?: RunnerInfo[]
  vault: MemoVaultSummary
  trashedCount: number
  onOnlyPinnedChange: (v: boolean) => void
  onOnlyOpenChange: (v: boolean) => void
  onViewModeChange: (v: 'timeline' | 'category' | 'tree') => void
  onRunnerFilterChange: (v: string) => void
  onOpenSecurity: (tab: MemoSecurityTab) => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          title="筛选与安全设置"
          aria-label="筛选与安全设置"
          className={`${AGENT_TOOL_BUTTON} data-[state=open]:bg-secondary data-[state=open]:text-foreground ${hasExtraFilter ? 'bg-secondary text-foreground' : ''}`}
        >
          <ListFilter className="size-3.5" strokeWidth={1.7} />
          {hasExtraFilter && (
            <span className="absolute top-1 right-1 size-1.5 rounded-full bg-primary ring-1 ring-secondary" />
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-44 rounded-lg">
        <DropdownMenuLabel className="text-xs text-muted-foreground">状态筛选</DropdownMenuLabel>
        <DropdownMenuCheckboxItem checked={onlyPinned} onCheckedChange={(v) => onOnlyPinnedChange(Boolean(v))}>
          仅看置顶
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem checked={onlyOpen} onCheckedChange={(v) => onOnlyOpenChange(Boolean(v))}>
          仅看未完成
        </DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs text-muted-foreground">展示方式</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={viewMode}
          onValueChange={(v) => onViewModeChange(v as 'timeline' | 'category' | 'tree')}
        >
          <DropdownMenuRadioItem value="timeline">按时间列表</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="category">按分类分组</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="tree">按机器分组</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        {runners && runners.length > 1 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs text-muted-foreground">机器</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={runnerFilter} onValueChange={onRunnerFilterChange}>
              <DropdownMenuRadioItem value="">全部机器</DropdownMenuRadioItem>
              {runners.map((r) => (
                <DropdownMenuRadioItem key={r.id} value={r.id}>
                  {r.name}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs text-muted-foreground">数据安全</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => onOpenSecurity('vault')} className="gap-2 text-xs">
          {vault.locked ? (
            <Shield className="size-3.5 text-amber-300" />
          ) : (
            <ShieldCheck className="size-3.5 text-emerald-400" />
          )}
          <span className="flex-1">加密保险库</span>
          <span className="text-[10px] text-muted-foreground">{vault.locked ? '已锁定' : '已解锁'}</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onOpenSecurity('trash')} className="gap-2 text-xs">
          <Trash2 className="size-3.5 text-muted-foreground" />
          <span className="flex-1">回收站</span>
          {trashedCount > 0 && <span className="text-[10px] text-muted-foreground tabular-nums">{trashedCount}</span>}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onOpenSecurity('backup')} className="gap-2 text-xs">
          <Download className="size-3.5 text-muted-foreground" />
          <span>备份与导入</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
