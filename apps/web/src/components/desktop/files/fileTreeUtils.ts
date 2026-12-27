import type { FileEntry } from '@aiveos/protocol'
import { ApiError } from '../../../lib/api'
import { matchesFilePath } from '../../../lib/fileLink'

export interface FileSidebarProps {
  activeFilePath: string | null
  visible?: boolean
  revealTarget?: { path: string; seq: number }
  canSplit: boolean
  runnerName?: string
  onOpenFile: (path: string, name: string, line?: number) => void
  onSplitFile: (path: string, name: string) => void
  onOpenDiff: (path: string, directory: boolean) => void
}

export interface Directory {
  entries?: FileEntry[]
  loading?: boolean
  error?: string
}

export interface TreeRow {
  entry: FileEntry
  parent: string
  level: number
  position: number
  siblings: number
}

export const FILE_TOOLBAR_BUTTON =
  'flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline focus-visible:outline-primary disabled:opacity-40'

export const WORKSPACE_ENTRY_DRAG_TYPE = 'application/x-aiveos-workspace-entry'

export function canMoveTo({ entry, parent }: TreeRow, directory: string) {
  return (
    !matchesFilePath(directory, parent) && !(entry.type === 'directory' && matchesFilePath(directory, entry.path, true))
  )
}

export function moveErrorText(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 409) return '目标文件夹已有同名文件或文件夹。'
    if (error.status === 404) return '找不到要移动的文件或目标文件夹，请刷新后重试。'
    if (error.code === 'file_move_into_self') return '无法将文件夹移动到它自身或其子目录。'
    if (error.code === 'file_move_cross_volume') return '暂不支持跨磁盘移动。'
    if (error.status === 400 && error.code === 'path and name are required') return '请更新 Runner 后再移动文件。'
  }
  return error instanceof Error ? `移动失败。${error.message}` : '移动失败，请重试。'
}

export function sortEntries(entries: FileEntry[]) {
  return entries.sort(
    (a, b) => Number(b.type === 'directory') - Number(a.type === 'directory') || a.name.localeCompare(b.name, 'zh-CN'),
  )
}

export function rowsInDirectory(
  directories: Record<string, Directory>,
  expanded: ReadonlySet<string>,
  parent: string,
  level = 1,
): TreeRow[] {
  const entries = directories[parent]?.entries ?? []
  return entries.flatMap((entry, index) => {
    const row = { entry, parent, level, position: index + 1, siblings: entries.length }
    return entry.type === 'directory' && expanded.has(entry.path)
      ? [row, ...rowsInDirectory(directories, expanded, entry.path, level + 1)]
      : [row]
  })
}
