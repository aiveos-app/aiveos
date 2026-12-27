import type { KeyboardEvent, ReactNode } from 'react'
import { ChevronRight, Columns2, FileCode2, FileImage, FileVideo, Folder, FolderOpen, GitBranch } from 'lucide-react'
import type { FileEntry } from '@aiveos/protocol'
import { isImageFile, isVideoFile } from '../../../lib/fileImage'
import FileActions from '../../FileActions'
import { DirectoryFeedback } from './FileTreeToolbar'
import { type Directory, type TreeRow, WORKSPACE_ENTRY_DRAG_TYPE } from './fileTreeUtils'

export function FileTreeRow({
  row,
  index,
  rootPath,
  directory,
  isOpen,
  isSelected,
  isTabbable,
  isDropTarget,
  canSplit,
  isMoving,
  creation,
  creationRow,
  registerRowElement,
  onFocusRow,
  onActivateRow,
  onRowKey,
  onDragStartRow,
  onDragEndRow,
  onOpenDiff,
  onSplitFile,
  onEntryChanged,
  onStartCreation,
  onUpload,
  onStartMove,
  onRetryDirectory,
}: {
  row: TreeRow
  index: number
  rootPath: string
  directory: Directory | undefined
  isOpen: boolean
  isSelected: boolean
  isTabbable: boolean
  isDropTarget: boolean
  canSplit: boolean
  isMoving: boolean
  creation: { directory: string; type: FileEntry['type'] } | null
  creationRow: ReactNode
  registerRowElement: (path: string, element: HTMLDivElement | null) => void
  onFocusRow: (path: string) => void
  onActivateRow: (entry: FileEntry) => void
  onRowKey: (event: KeyboardEvent<HTMLDivElement>, row: TreeRow, index: number) => void
  onDragStartRow: (row: TreeRow) => void
  onDragEndRow: () => void
  onOpenDiff: (path: string, directory: boolean) => void
  onSplitFile: (path: string, name: string) => void
  onEntryChanged: (row: TreeRow, replacement?: FileEntry) => void
  onStartCreation: (directory: string, type: FileEntry['type']) => void
  onUpload: (directory: string, folder: boolean) => void
  onStartMove: (row: TreeRow) => void
  onRetryDirectory: (path: string) => void
}) {
  const { entry, level, position, siblings } = row
  const isDirectory = entry.type === 'directory'
  const Icon = isDirectory
    ? isOpen
      ? FolderOpen
      : Folder
    : isVideoFile(entry.path)
      ? FileVideo
      : isImageFile(entry.path)
        ? FileImage
        : FileCode2
  const indent = `min(${(level - 1) * 12 + 8}px, 40%)`

  const rowElement = (
    <div
      ref={(element) => registerRowElement(entry.path, element)}
      role="treeitem"
      data-drop-directory={isDirectory ? entry.path : row.parent}
      draggable={!isMoving}
      aria-label={entry.name}
      aria-level={level}
      aria-posinset={position}
      aria-setsize={siblings}
      aria-expanded={isDirectory ? isOpen : undefined}
      aria-selected={isSelected}
      aria-keyshortcuts={isDirectory ? undefined : 'Shift+Enter'}
      tabIndex={isTabbable ? 0 : -1}
      style={{ paddingLeft: indent }}
      onFocus={() => onFocusRow(entry.path)}
      onClick={() => onActivateRow(entry)}
      onKeyDown={(event) => onRowKey(event, row, index)}
      onDragStart={(event) => {
        onDragStartRow(row)
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData(WORKSPACE_ENTRY_DRAG_TYPE, 'move')
      }}
      onDragEnd={onDragEndRow}
      className={`group flex h-7 cursor-pointer select-none items-center gap-1.5 rounded-md pr-1.5 text-[12.5px] transition-colors focus-visible:outline focus-visible:-outline-offset-1 focus-visible:outline-primary ${
        isDirectory && isDropTarget
          ? 'bg-primary/15 outline-1 -outline-offset-1 outline-primary'
          : isSelected
            ? 'bg-primary/12 font-medium text-foreground'
            : 'text-foreground/85 hover:bg-secondary/60 hover:text-foreground'
      }`}
    >
      {isDirectory ? (
        <ChevronRight
          className={`size-3.5 shrink-0 text-muted-foreground transition-transform ${isOpen ? 'rotate-90' : ''}`}
          strokeWidth={1.6}
        />
      ) : (
        <span className="size-3.5 shrink-0" />
      )}
      <Icon className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.5} />
      <span className="min-w-0 truncate" title={entry.name}>
        {entry.name}
      </span>
      {isDirectory ? (
        <button
          type="button"
          tabIndex={-1}
          title={`查看 ${entry.name} 改动`}
          aria-label={`查看 ${entry.name} 改动`}
          onClick={(event) => {
            event.stopPropagation()
            onOpenDiff(entry.path, entry.type === 'directory')
          }}
          className="ml-auto flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-raised hover:text-foreground focus:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100"
        >
          <GitBranch className="size-3" strokeWidth={1.6} />
        </button>
      ) : (
        <button
          type="button"
          tabIndex={-1}
          title={canSplit ? '分屏打开 (Shift+Enter)' : '已达到四分屏上限'}
          aria-label={`分屏打开 ${entry.name}`}
          disabled={!canSplit}
          onClick={(event) => {
            event.stopPropagation()
            onSplitFile(entry.path, entry.name)
          }}
          className="ml-auto flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-raised hover:text-foreground focus:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 disabled:opacity-30"
        >
          <Columns2 className="size-3" strokeWidth={1.6} />
        </button>
      )}
    </div>
  )

  return (
    <div role="none">
      <FileActions
        entry={entry}
        root={rootPath}
        onChanged={(replacement) => onEntryChanged(row, replacement)}
        onCreate={!creation && isDirectory ? (type) => onStartCreation(entry.path, type) : undefined}
        onUpload={isDirectory ? (folder) => onUpload(entry.path, folder) : undefined}
        onMove={isMoving ? undefined : () => onStartMove(row)}
      >
        {rowElement}
      </FileActions>
      {isOpen && creationRow}
      {isOpen && ((!directory?.entries?.length && creation?.directory !== entry.path) || directory?.error) && (
        <div
          role="none"
          style={{ paddingLeft: `min(${level * 12 + 26}px, 50%)` }}
          className="py-1 text-[11px] text-muted-foreground"
        >
          <DirectoryFeedback directory={directory} onRetry={() => onRetryDirectory(entry.path)} />
        </div>
      )}
    </div>
  )
}
