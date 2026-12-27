import type { GitFileStatus } from '@aiveos/protocol'

const baseButton =
  'inline-flex min-h-11 md:min-h-8 items-center justify-center rounded-lg px-2 gap-1.5 text-sm md:text-xs disabled:opacity-45'

export const gitBtn = baseButton + ' hover:bg-secondary'
export const gitPrimary = baseButton + ' bg-primary text-primary-foreground hover:bg-primary/90 font-medium'
export const gitField =
  'w-full min-w-0 rounded-lg border border-border bg-background px-2 py-2 text-base md:text-xs focus:border-primary'
export const gitIcon =
  'grid size-11 md:size-8 shrink-0 place-items-center rounded-lg hover:bg-secondary disabled:opacity-40'
export const gitLabel = 'text-xs font-medium text-muted-foreground'

export interface GitConfirmState {
  title: string
  description: string
  confirmLabel: string
  destructive?: boolean
  onConfirm: () => void
}

export function friendlyGitError(err: unknown) {
  const msg = err instanceof Error ? err.message : 'Git 操作失败'
  if (msg === 'path_not_allowed' || msg === 'not_found') return '请在「设置 → 更新」升级当前执行机。'
  if (msg.includes('outside the allowed workspace')) return '目录超出当前工作区权限，请选择已授权的目录。'
  return msg
}

export const unstagePaths = (f: GitFileStatus) => (f.index === 'R' && f.origPath ? [f.path, f.origPath] : [f.path])
