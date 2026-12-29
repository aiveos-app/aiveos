import type { RefObject } from 'react'
import { ArrowUp, Ellipsis, FilePlus2, FolderOpen, FolderPlus, GitBranch, RefreshCw, Upload } from 'lucide-react'
import { FileTreeSkeleton } from '../../LoadingStates'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '../../ui/dropdown-menu'
import { Hint } from '../../ui/tooltip'
import { type Directory, FILE_TOOLBAR_BUTTON } from './fileTreeUtils'

export function DirectoryFeedback({
  directory,
  onRetry,
  root = false,
}: {
  directory: Directory | undefined
  onRetry: () => void
  root?: boolean
}) {
  if (directory?.error) {
    return (
      <div className="flex min-w-0 items-center gap-1.5 text-destructive" title={directory.error}>
        <span className="truncate" role="status">
          无法读取{root ? '工作区' : '目录'}
        </span>
        <button
          type="button"
          className="shrink-0 rounded px-1 text-xs underline focus-visible:outline"
          onClick={onRetry}
        >
          重试
        </button>
      </div>
    )
  }
  if (!directory?.entries) return <FileTreeSkeleton root={root} />
  if (directory.entries.length === 0) return <span>{root ? '工作区为空' : '空目录'}</span>
  return null
}

export function FileTreeToolbar({
  rootPath,
  workspaceName,
  diffDirectory,
  followSession,
  parentDirectory,
  canGoUp,
  loading,
  creationDisabled,
  showHidden,
  newFileButtonRef,
  onGoUp,
  onStartCreateFile,
  onStartCreateDirectory,
  onRefresh,
  onChooseDirectory,
  onToggleHidden,
  onOpenDiff,
  onUploadFile,
  onUploadFolder,
}: {
  rootPath: string
  workspaceName: string
  diffDirectory: string
  followSession: boolean
  parentDirectory: string
  canGoUp: boolean
  loading?: boolean
  creationDisabled: boolean
  showHidden: boolean
  newFileButtonRef: RefObject<HTMLButtonElement | null>
  onGoUp: () => void
  onStartCreateFile: () => void
  onStartCreateDirectory: () => void
  onRefresh: () => void
  onChooseDirectory: () => void
  onToggleHidden: () => void
  onOpenDiff: () => void
  onUploadFile: () => void
  onUploadFolder: () => void
}) {
  return (
    <div className="flex h-9 shrink-0 items-center gap-1 px-2.5">
      {!followSession && (
        <button
          type="button"
          onClick={onGoUp}
          disabled={!canGoUp}
          title={canGoUp ? `返回上一级 · ${parentDirectory}` : '已在顶层目录'}
          aria-label="返回上一级目录"
          className={FILE_TOOLBAR_BUTTON}
        >
          <ArrowUp className="size-3.5" strokeWidth={1.6} />
        </button>
      )}
      <span title={rootPath} className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">
        {workspaceName}
      </span>
      <button
        ref={newFileButtonRef}
        type="button"
        onClick={onStartCreateFile}
        title={`新建文件 · ${diffDirectory}`}
        aria-label="新建文件"
        disabled={creationDisabled}
        className={FILE_TOOLBAR_BUTTON}
      >
        <FilePlus2 className="size-3.5" strokeWidth={1.6} />
      </button>
      <button
        type="button"
        onClick={onStartCreateDirectory}
        title={`新建文件夹 · ${diffDirectory}`}
        aria-label="新建文件夹"
        disabled={creationDisabled}
        className={FILE_TOOLBAR_BUTTON}
      >
        <FolderPlus className="size-3.5" strokeWidth={1.6} />
      </button>
      <button
        type="button"
        onClick={onRefresh}
        title="刷新文件树"
        aria-label="刷新文件树"
        className={FILE_TOOLBAR_BUTTON}
      >
        <RefreshCw className={`size-3.5 ${loading ? 'motion-safe:animate-spin' : ''}`} strokeWidth={1.5} />
      </button>
      <DropdownMenu modal={false}>
        <Hint content="更多操作" side="bottom">
          <DropdownMenuTrigger asChild>
            <button type="button" aria-label="资源管理器更多操作" className={FILE_TOOLBAR_BUTTON}>
              <Ellipsis aria-hidden="true" className="size-4" />
            </button>
          </DropdownMenuTrigger>
        </Hint>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={onChooseDirectory}>
            <FolderOpen aria-hidden="true" />
            选择浏览目录
          </DropdownMenuItem>
          <DropdownMenuCheckboxItem
            checked={showHidden}
            onCheckedChange={onToggleHidden}
            onSelect={(event) => event.preventDefault()}
          >
            显示隐藏文件和目录
          </DropdownMenuCheckboxItem>
          <DropdownMenuItem onSelect={onOpenDiff} title={diffDirectory}>
            <GitBranch aria-hidden="true" />
            查看当前目录改动
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger title={`上传 · ${diffDirectory}`}>
              <Upload aria-hidden="true" />
              上传
            </DropdownMenuSubTrigger>
            <DropdownMenuPortal>
              <DropdownMenuSubContent>
                <DropdownMenuItem onSelect={onUploadFile}>上传文件</DropdownMenuItem>
                <DropdownMenuItem onSelect={onUploadFolder}>上传文件夹</DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuPortal>
          </DropdownMenuSub>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
