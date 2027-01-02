import type { FileEntry } from '@aiveos/protocol'
import {
  ChevronRight,
  CornerLeftUp,
  FileArchive,
  FileCode2,
  FileImage,
  FileJson2,
  FileText,
  FileVideo,
  Folder,
  FolderOpen,
  Search,
} from 'lucide-react'
import { memo } from 'react'
import FileActions from '../../components/FileActions'
import HighlightText from '../../components/HighlightText'
import { isImageFile, isVideoFile } from '../../lib/fileImage'
import { formatBytes } from '../../lib/format'

export interface DirectoryListProps {
  entries: FileEntry[]
  filtered: boolean
  searchQuery?: string
  canGoBack?: boolean
  parentLabel?: string
  onGoBack?: () => void
  onOpen: (entry: FileEntry) => void
  onGlobalSearch?: () => void
  root: string
  onChanged: () => void
  onFileChanged?: (path: string, replacement?: FileEntry) => void
}

function fileVisual(entry: FileEntry) {
  if (entry.type === 'directory') {
    return { Icon: Folder, badge: 'bg-sky-400/12 text-sky-400/90', fill: true }
  }
  const lower = entry.name.toLowerCase()
  if (isVideoFile(entry.path)) {
    return { Icon: FileVideo, badge: 'bg-purple-400/12 text-purple-300/90', fill: false }
  }
  if (isImageFile(entry.path)) {
    return { Icon: FileImage, badge: 'bg-emerald-400/12 text-emerald-300/90', fill: false }
  }
  if (/\.(?:json|jsonc|yaml|yml|toml|env|lock)$/i.test(lower)) {
    return { Icon: FileJson2, badge: 'bg-amber-400/12 text-amber-300/90', fill: false }
  }
  if (/\.(?:zip|tar|gz|tgz|7z|rar)$/i.test(lower)) {
    return { Icon: FileArchive, badge: 'bg-orange-400/12 text-orange-300/90', fill: false }
  }
  if (/\.(?:md|mdx|txt|log|rst|csv)$/i.test(lower)) {
    return { Icon: FileText, badge: 'bg-secondary/80 text-foreground/75', fill: false }
  }
  return { Icon: FileCode2, badge: 'bg-indigo-400/12 text-indigo-300/90', fill: false }
}

export const DirectoryList = memo(function DirectoryList({
  entries,
  filtered,
  searchQuery = '',
  canGoBack = false,
  parentLabel = '',
  onGoBack,
  onOpen,
  onGlobalSearch,
  root,
  onChanged,
  onFileChanged,
}: DirectoryListProps) {
  const showGoUpRow = canGoBack && Boolean(onGoBack) && !filtered

  if (entries.length === 0 && !showGoUpRow) {
    return (
      <div className="flex flex-col items-center px-8 py-20 text-center">
        <div className="mb-3 grid size-12 place-items-center rounded-2xl border border-border/70 bg-secondary/60 text-muted-foreground">
          {filtered ? (
            <Search aria-hidden="true" className="size-5" />
          ) : (
            <FolderOpen aria-hidden="true" className="size-5" />
          )}
        </div>
        <p className="text-sm font-medium text-foreground/90">{filtered ? '当前目录没有匹配项' : '空目录'}</p>
        <p className="mt-1 text-[12px] text-muted-foreground/75">
          {filtered ? '可尝试切换到工作区全局搜索查找子目录文件' : '点击右上角「···」可新建或上传文件'}
        </p>
        {filtered && onGlobalSearch && (
          <button
            type="button"
            onClick={onGlobalSearch}
            className="mt-4 inline-flex h-9 items-center gap-1.5 rounded-full border border-border/80 bg-secondary/70 px-4 text-[13px] font-medium text-foreground transition-colors active:bg-raised"
          >
            <Search aria-hidden="true" className="size-3.5" />
            在工作区全局搜索
          </button>
        )}
      </div>
    )
  }

  return (
    <ul className="pb-6 [&>li:not(:last-child)]:after:pointer-events-none [&>li:not(:last-child)]:after:absolute [&>li:not(:last-child)]:after:right-4 [&>li:not(:last-child)]:after:left-14 [&>li:not(:last-child)]:after:bottom-0 [&>li:not(:last-child)]:after:h-px [&>li:not(:last-child)]:after:bg-border/50 [&>li:not(:last-child)]:after:content-['']">
      {showGoUpRow && onGoBack && (
        <li className="relative flex items-center">
          <button
            type="button"
            onClick={onGoBack}
            className="flex min-h-[48px] min-w-0 flex-1 items-center gap-3 px-4 py-2 text-left transition-[background-color,transform] duration-100 active:scale-[0.992] active:bg-card/85 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          >
            <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-secondary/75 text-muted-foreground">
              <CornerLeftUp aria-hidden="true" className="size-4" strokeWidth={2} />
            </span>
            <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-muted-foreground">返回上一级</span>
            {parentLabel && (
              <span className="max-w-[120px] shrink-0 truncate font-mono text-[11px] text-muted-foreground/65">
                {parentLabel}
              </span>
            )}
          </button>
        </li>
      )}
      {entries.map((entry) => (
        <DirectoryRow
          key={entry.path}
          entry={entry}
          searchQuery={searchQuery}
          onOpen={onOpen}
          root={root}
          onChanged={onChanged}
          onFileChanged={onFileChanged}
        />
      ))}
      {entries.length === 0 && <li className="px-8 py-14 text-center text-[13px] text-muted-foreground/75">空目录</li>}
    </ul>
  )
})

const DirectoryRow = memo(function DirectoryRow({
  entry,
  searchQuery,
  onOpen,
  root,
  onChanged,
  onFileChanged,
}: {
  entry: FileEntry
  searchQuery: string
  onOpen: (entry: FileEntry) => void
  root: string
  onChanged: () => void
  onFileChanged?: (path: string, replacement?: FileEntry) => void
}) {
  const directory = entry.type === 'directory'
  const isHidden = entry.name.startsWith('.')
  const { Icon, badge, fill } = fileVisual(entry)

  return (
    <li className="relative flex items-center [content-visibility:auto] [contain-intrinsic-block-size:auto_52px]">
      <button
        type="button"
        onClick={() => onOpen(entry)}
        className="flex min-h-[52px] min-w-0 flex-1 items-center gap-3 px-4 py-2.5 text-left transition-[background-color,transform] duration-100 active:scale-[0.992] active:bg-card/85 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <span className={`grid size-8 shrink-0 place-items-center rounded-xl ${badge} ${isHidden ? 'opacity-65' : ''}`}>
          <Icon
            aria-hidden="true"
            className="size-[17px]"
            strokeWidth={1.8}
            fill={fill ? 'currentColor' : 'none'}
            fillOpacity={fill ? 0.22 : undefined}
          />
        </span>
        <span
          className={`min-w-0 flex-1 truncate text-[14.5px] font-medium ${
            isHidden ? 'text-foreground/65' : 'text-foreground'
          }`}
          title={entry.name}
        >
          <HighlightText text={entry.name} query={searchQuery} />
        </span>
        {directory ? (
          <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground/55" />
        ) : (
          <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground/75">
            {entry.size === 0 ? '0 B' : formatBytes(entry.size)}
          </span>
        )}
      </button>
      {!directory && (
        <div className="pr-1.5">
          <FileActions mobile entry={entry} root={root} onChanged={onChanged} onFileChanged={onFileChanged} />
        </div>
      )}
    </li>
  )
})
