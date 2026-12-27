import type { FileEntry } from '@aiveos/protocol'
import { ChevronRight, FileCode2, FileImage, FileText, FileVideo, Folder, FolderOpen, Search } from 'lucide-react'
import { memo } from 'react'
import FileActions from '../../components/FileActions'
import { isImageFile, isVideoFile } from '../../lib/fileImage'
import { formatBytes } from '../../lib/format'

export interface DirectoryListProps {
  entries: FileEntry[]
  filtered: boolean
  onOpen: (entry: FileEntry) => void
  root: string
  onChanged: () => void
  onFileChanged?: (path: string, replacement?: FileEntry) => void
}

export const DirectoryList = memo(function DirectoryList({
  entries,
  filtered,
  onOpen,
  root,
  onChanged,
  onFileChanged,
}: DirectoryListProps) {
  return (
    <ul className="divide-y divide-border/70 overflow-hidden px-3 py-1">
      {entries.map((entry) => (
        <DirectoryRow
          key={entry.path}
          entry={entry}
          onOpen={onOpen}
          root={root}
          onChanged={onChanged}
          onFileChanged={onFileChanged}
        />
      ))}
      {entries.length === 0 && (
        <li className="flex flex-col items-center gap-3 py-16 text-center text-sm text-muted-foreground">
          {filtered ? (
            <Search aria-hidden="true" className="size-8" strokeWidth={1.5} />
          ) : (
            <FolderOpen aria-hidden="true" className="size-8" strokeWidth={1.5} />
          )}
          {filtered ? '没有匹配的文件' : '空目录'}
        </li>
      )}
    </ul>
  )
})

const DirectoryRow = memo(function DirectoryRow({
  entry,
  onOpen,
  root,
  onChanged,
  onFileChanged,
}: {
  entry: FileEntry
  onOpen: (entry: FileEntry) => void
  root: string
  onChanged: () => void
  onFileChanged?: (path: string, replacement?: FileEntry) => void
}) {
  const directory = entry.type === 'directory'
  const Icon = directory
    ? Folder
    : isVideoFile(entry.path)
      ? FileVideo
      : isImageFile(entry.path)
        ? FileImage
        : /\.(?:md|txt|log|rst)$/i.test(entry.path)
          ? FileText
          : FileCode2
  return (
    <li className="flex items-center [content-visibility:auto] [contain-intrinsic-block-size:auto_49px]">
      <button
        type="button"
        onClick={() => onOpen(entry)}
        className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 py-2.5 text-left active:bg-secondary focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2"
      >
        <span
          className={`grid size-8 shrink-0 place-items-center rounded-lg ${directory ? 'bg-primary/10 text-primary' : 'bg-card text-muted-foreground'}`}
        >
          <Icon aria-hidden="true" className="size-5" strokeWidth={1.6} />
        </span>
        <span className="min-w-0 flex-1 truncate text-[14px] text-foreground" title={entry.name}>
          {entry.name}
        </span>
        {directory ? (
          <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        ) : (
          <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
            {entry.size === 0 ? '0 B' : formatBytes(entry.size)}
          </span>
        )}
      </button>
      {!directory && (
        <FileActions mobile entry={entry} root={root} onChanged={onChanged} onFileChanged={onFileChanged} />
      )}
    </li>
  )
})
