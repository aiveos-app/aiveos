import { ChevronRight, LoaderCircle, Pencil, Trash2 } from 'lucide-react'
import type { AgentProfile, AgentProfileId } from '@aiveos/protocol'
import { DEFAULT_NATIVE_PROFILE_LABEL } from '../../lib/currentProvider'
import Sheet from '../Sheet'
import { Button } from '../ui/button'
import { isNative } from './shared'

export function ProfileMenuSheet({
  profile,
  onClose,
  onEdit,
  onDelete,
}: {
  profile: AgentProfile
  onClose: () => void
  onEdit: () => void
  onDelete: () => void
}) {
  return (
    <Sheet title={profile.name} onClose={onClose} className="sm:inset-x-6 sm:bottom-6 sm:rounded-2xl">
      <div className="space-y-1 px-3 pt-1 pb-4">
        <button
          type="button"
          onClick={onEdit}
          className="tap min-h-12 w-full justify-start gap-3 rounded-xl px-3 text-sm active:bg-secondary"
        >
          <Pencil className="size-4 text-muted-foreground" /> 编辑配置{' '}
          <ChevronRight className="ml-auto size-4 text-muted-foreground" />
        </button>
        <button
          type="button"
          disabled={profile.active}
          onClick={onDelete}
          className="tap min-h-12 w-full justify-start gap-3 rounded-xl px-3 text-sm text-destructive active:bg-destructive/10 disabled:opacity-40"
        >
          <Trash2 className="size-4" /> 删除配置
        </button>
        {profile.active && <p className="px-3 text-xs text-muted-foreground">先切换到另一项配置，再删除此项。</p>}
      </div>
    </Sheet>
  )
}

export function ProfileDeleteSheet({
  profile,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  profile: AgentProfile
  busy: boolean
  error: string | null
  onClose: () => void
  onConfirm: () => void
}) {
  return (
    <Sheet
      title="删除供应商配置"
      onClose={onClose}
      dismissable={!busy}
      className="sm:inset-x-6 sm:bottom-6 sm:rounded-2xl"
    >
      <div className="space-y-4 px-4 pt-2 pb-5">
        <p className="text-sm text-foreground/85">删除「{profile.name}」？此操作无法撤销。</p>
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <Button variant="destructive" disabled={busy} onClick={onConfirm} className="h-11 w-full rounded-xl">
          {busy ? '删除中…' : '删除配置'}
        </Button>
      </div>
    </Sheet>
  )
}

export function ProfileActivateSheet({
  selected,
  agentName,
  profile,
  nativeLabel,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  selected: AgentProfileId
  agentName: string
  profile?: AgentProfile
  nativeLabel: string
  busy: boolean
  error: string | null
  onClose: () => void
  onConfirm: () => void
}) {
  return (
    <Sheet
      title={profile && !isNative(profile) ? '启用供应商配置' : DEFAULT_NATIVE_PROFILE_LABEL}
      onClose={onClose}
      dismissable={!busy}
      className="sm:inset-x-6 sm:bottom-6 sm:rounded-2xl"
    >
      <div className="space-y-4 px-4 pt-2 pb-5">
        <p className="text-sm text-foreground/85">
          将 {agentName} 切换到「{profile && !isNative(profile) ? profile.name : nativeLabel}」。
        </p>
        <p className="text-xs text-warning">
          {selected === 'claude'
            ? '当前回合继续使用原配置，新配置从下一回合生效。'
            : selected === 'antigravity'
              ? '当前回合结束后可以切换，切换时会重新连接 CLI。'
              : '切换会重启 Agent 服务，正在进行的回合会中断。'}
        </p>
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <Button disabled={busy} onClick={onConfirm} className="h-11 w-full rounded-xl">
          {busy ? (
            <>
              <LoaderCircle className="size-4 animate-spin" /> 切换中…
            </>
          ) : (
            '确认切换'
          )}
        </Button>
      </div>
    </Sheet>
  )
}
