import type { FileContent, FileEntry } from '@aiveos/protocol'
import {
  ArrowUpDown,
  ChevronLeft,
  Code,
  Download,
  Ellipsis,
  Eye,
  EyeOff,
  FilePlus2,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Globe,
  LoaderCircle,
  Pencil,
  RefreshCw,
  Search,
  Upload,
  WrapText,
} from 'lucide-react'
import type { MutableRefObject } from 'react'
import { isRenderable } from '../../components/FileBody'
import RunnerSelector from '../../components/RunnerSelector'
import ToolbarRow from '../../components/ToolbarRow'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../components/ui/dropdown-menu'
import type { FilesView } from './viewState'

export type MobileTool = 'none' | 'git' | 'preview' | 'search'

export interface FilesHeaderProps {
  embedded: boolean
  visible: boolean
  view: FilesView
  editing: boolean
  dirty: boolean
  saving: boolean
  canGoBack: boolean
  viewTitle: string
  viewDetail: string
  mobileTool: MobileTool
  gitCount?: number
  content: FileContent | null
  nativeMedia: boolean
  preview: boolean
  editBlockedBy: string | null
  error: string | null
  searchOpen: boolean
  query: string
  showHidden: boolean
  sortByName: boolean
  wrap: boolean
  downloadUrl: string
  createAfterMenu: MutableRefObject<FileEntry['type'] | null>
  onCancelEdit: () => void
  onSaveEdit: () => void
  onGoBack: () => void
  onTogglePreview: () => void
  onBeginEdit: () => void
  onToggleSearch: () => void
  onQueryChange: (q: string) => void
  onCloseSearch: () => void
  onSetCreating: (type: FileEntry['type']) => void
  onUploadPick: (path: string, directory?: boolean) => void
  onPickDirectory: () => void
  onToggleShowHidden: (checked: boolean) => void
  onToggleSortByName: (checked: boolean) => void
  onToggleWrap: (checked: boolean) => void
  onOpenDiff: () => void
  onSelectMobileTool: (tool: MobileTool) => void
  onToggleGlobalSearch: () => void
  onRefresh: () => void
}

const FILE_TOOL_CLASS = 'tap shrink-0 rounded-xl text-muted-foreground active:bg-secondary'

export function FilesHeader({
  embedded,
  visible,
  view,
  editing,
  dirty,
  saving,
  canGoBack,
  viewTitle,
  viewDetail,
  mobileTool,
  gitCount,
  content,
  nativeMedia,
  preview,
  editBlockedBy,
  error,
  searchOpen,
  query,
  showHidden,
  sortByName,
  wrap,
  downloadUrl,
  createAfterMenu,
  onCancelEdit,
  onSaveEdit,
  onGoBack,
  onTogglePreview,
  onBeginEdit,
  onToggleSearch,
  onQueryChange,
  onCloseSearch,
  onSetCreating,
  onUploadPick,
  onPickDirectory,
  onToggleShowHidden,
  onToggleSortByName,
  onToggleWrap,
  onOpenDiff,
  onSelectMobileTool,
  onToggleGlobalSearch,
  onRefresh,
}: FilesHeaderProps) {
  return (
    <header className="safe-top shrink-0 border-b border-border bg-background/95 backdrop-blur-xl">
      <ToolbarRow compact={embedded}>
        {view.kind === 'file' && editing ? (
          <>
            <div className="min-w-0 flex-1 pl-2">
              <div className="truncate text-[15px] font-semibold text-foreground" title={view.name}>
                {view.name}
              </div>
              <div role="status" className={`text-[11px] ${dirty ? 'text-warning' : 'text-muted-foreground'}`}>
                {saving ? '保存中…' : dirty ? '未保存的修改' : '没有改动'}
              </div>
            </div>
            <button
              type="button"
              onClick={onCancelEdit}
              disabled={saving}
              className="min-h-11 shrink-0 rounded-xl px-3 text-sm text-muted-foreground active:bg-secondary disabled:opacity-40"
              aria-label="取消编辑"
            >
              取消
            </button>
            <button
              type="button"
              onClick={onSaveEdit}
              disabled={saving || !dirty}
              className="min-h-11 shrink-0 rounded-xl bg-primary px-3 text-sm font-medium text-primary-foreground disabled:opacity-40"
              aria-label="保存文件"
            >
              {saving ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin" /> : '保存'}
            </button>
          </>
        ) : (
          <>
            {canGoBack ? (
              <button
                type="button"
                onClick={onGoBack}
                className={FILE_TOOL_CLASS}
                aria-label={view.kind === 'diff' && view.returnDir ? '返回改动' : '上一级'}
                title={view.kind === 'diff' && view.returnDir ? '返回改动' : '上一级'}
              >
                <ChevronLeft aria-hidden="true" className="size-6" strokeWidth={1.8} />
              </button>
            ) : (
              <div className="grid size-9 shrink-0 place-items-center text-foreground">
                <FolderOpen aria-hidden="true" className="size-5" strokeWidth={1.8} />
              </div>
            )}
            <div className="min-w-0 flex-1" title={view.path}>
              <h1 className="truncate text-[15px] font-semibold leading-tight text-foreground">{viewTitle}</h1>
              {viewDetail && mobileTool === 'none' && (
                <p className="mt-0.5 truncate text-[11px] leading-tight text-muted-foreground">{viewDetail}</p>
              )}
            </div>
            {!embedded && !canGoBack && <RunnerSelector compact />}
            {view.kind === 'file' && content && isRenderable(view.path) && (
              <button
                type="button"
                onClick={onTogglePreview}
                aria-label={preview ? '查看源码' : '预览文件'}
                title={preview ? '查看源码' : '预览文件'}
                aria-pressed={preview}
                className={`${FILE_TOOL_CLASS} ${preview ? 'bg-secondary text-foreground' : ''}`}
              >
                {preview ? (
                  <Code aria-hidden="true" className="size-5" />
                ) : (
                  <Eye aria-hidden="true" className="size-5" />
                )}
              </button>
            )}
            {view.kind === 'file' && content && !editBlockedBy && !error && (
              <button
                type="button"
                onClick={onBeginEdit}
                className={FILE_TOOL_CLASS}
                aria-label="编辑文件"
                title="编辑文件"
              >
                <Pencil aria-hidden="true" className="size-5" strokeWidth={1.8} />
              </button>
            )}
            {view.kind === 'list' && mobileTool === 'none' && (
              <button
                type="button"
                onClick={onToggleSearch}
                className={`${FILE_TOOL_CLASS} ${searchOpen ? 'bg-secondary text-foreground' : ''}`}
                aria-label={searchOpen ? '关闭文件搜索' : '搜索文件'}
                aria-expanded={searchOpen}
              >
                <Search aria-hidden="true" className="size-5" />
              </button>
            )}
            {(mobileTool === 'none' || mobileTool === 'search') && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" aria-label="文件操作" title="文件操作" className={FILE_TOOL_CLASS}>
                    <Ellipsis aria-hidden="true" className="size-5" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  className="min-w-44 rounded-xl border-border p-1 shadow-xl"
                  onCloseAutoFocus={(event) => {
                    const type = createAfterMenu.current
                    createAfterMenu.current = null
                    if (type) {
                      event.preventDefault()
                      onSetCreating(type)
                    }
                  }}
                >
                  {view.kind === 'list' && view.path && (
                    <>
                      <DropdownMenuItem
                        onSelect={() => {
                          createAfterMenu.current = 'file'
                        }}
                        className="min-h-11 rounded-lg"
                      >
                        <FilePlus2 /> 新建文件
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() => {
                          createAfterMenu.current = 'directory'
                        }}
                        className="min-h-11 rounded-lg"
                      >
                        <FolderPlus /> 新建文件夹
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => onUploadPick(view.path)} className="min-h-11 rounded-lg">
                        <Upload /> 上传文件
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => onUploadPick(view.path, true)} className="min-h-11 rounded-lg">
                        <Upload /> 上传文件夹
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                    </>
                  )}
                  {view.kind === 'file' && (
                    <DropdownMenuItem asChild className="min-h-11 rounded-lg">
                      <a href={downloadUrl} download>
                        <Download /> 下载文件
                      </a>
                    </DropdownMenuItem>
                  )}
                  {view.kind === 'list' && (
                    <DropdownMenuItem onSelect={onPickDirectory} className="min-h-11 rounded-lg">
                      <FolderOpen /> 选择浏览目录
                    </DropdownMenuItem>
                  )}
                  {view.kind === 'list' && (
                    <DropdownMenuCheckboxItem
                      checked={showHidden}
                      onCheckedChange={(checked) => onToggleShowHidden(checked === true)}
                      className="min-h-11 rounded-lg"
                    >
                      {showHidden ? <EyeOff /> : <Eye />} 显示隐藏文件和目录
                    </DropdownMenuCheckboxItem>
                  )}
                  {view.kind === 'list' && (
                    <DropdownMenuCheckboxItem
                      checked={sortByName}
                      onCheckedChange={(checked) => onToggleSortByName(checked === true)}
                      className="min-h-11 rounded-lg"
                    >
                      <ArrowUpDown /> 按名称排序
                    </DropdownMenuCheckboxItem>
                  )}
                  {view.kind === 'file' && !nativeMedia && (!preview || !isRenderable(view.path)) && (
                    <DropdownMenuCheckboxItem
                      checked={wrap}
                      onCheckedChange={(checked) => onToggleWrap(checked === true)}
                      className="min-h-11 rounded-lg"
                    >
                      <WrapText /> 自动换行
                    </DropdownMenuCheckboxItem>
                  )}
                  {view.kind !== 'diff' && (
                    <DropdownMenuItem onSelect={onOpenDiff} className="min-h-11 rounded-lg">
                      <GitBranch />
                      查看改动
                    </DropdownMenuItem>
                  )}

                  <DropdownMenuItem onSelect={onToggleGlobalSearch} className="min-h-11 rounded-lg">
                    <Search />
                    {mobileTool === 'search' ? '返回文件列表' : '工作区全局搜索'}
                  </DropdownMenuItem>

                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={onRefresh} className="min-h-11 rounded-lg">
                    <RefreshCw />
                    刷新
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </>
        )}
      </ToolbarRow>
      {view.kind === 'list' && !embedded && (
        <nav aria-label="工作区工具" className="flex px-3 text-sm">
          {(
            [
              ['none', '文件', FolderOpen],
              ['git', '改动', GitBranch],
              ['preview', '预览', Globe],
            ] as const
          ).map(([mode, text, Icon]) => (
            <button
              key={mode}
              type="button"
              aria-pressed={mobileTool === mode}
              onClick={() => onSelectMobileTool(mode)}
              className={
                'flex h-11 flex-1 items-center justify-center gap-1.5 border-b-2 ' +
                (mobileTool === mode
                  ? 'border-primary font-semibold text-foreground'
                  : 'border-transparent text-muted-foreground')
              }
            >
              <Icon className="size-4" />
              {text}
              {mode === 'git' && !!gitCount && <span className="text-xs">{gitCount}</span>}
            </button>
          ))}
        </nav>
      )}
      {view.kind === 'list' && searchOpen && (
        <div className="flex items-center gap-2 px-3 pb-2">
          <div className="relative min-w-0 flex-1">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <input
              // biome-ignore lint/a11y/noAutofocus: the user explicitly opens file search.
              autoFocus={visible}
              type="search"
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') onCloseSearch()
              }}
              placeholder="搜索当前目录"
              aria-label="搜索当前目录"
              className="h-11 w-full rounded-xl border border-border bg-secondary pl-9 pr-3 text-[16px] text-foreground placeholder:text-muted-foreground/70 focus:border-ring focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={onCloseSearch}
            className="min-h-11 shrink-0 rounded-xl px-2 text-sm text-muted-foreground"
          >
            取消
          </button>
        </div>
      )}
    </header>
  )
}
