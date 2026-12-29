import type { GitFileStatus } from '@aiveos/protocol'

const baseButton =
  'inline-flex min-h-10 md:min-h-6 items-center justify-center rounded-md px-2 md:px-1.5 gap-1 text-sm md:text-xs disabled:opacity-45'

export const gitBtn = `${baseButton} hover:bg-secondary`
export const gitPrimary = `${baseButton} bg-primary text-primary-foreground hover:bg-primary/90 font-medium`
export const gitField =
  'w-full min-w-0 rounded-md border border-input bg-background px-2 py-1.5 text-sm md:text-xs outline-none focus:border-primary'
export const gitIcon =
  'grid size-11 md:size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-40'
export const gitLabel = 'text-[11px] font-medium text-muted-foreground'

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
