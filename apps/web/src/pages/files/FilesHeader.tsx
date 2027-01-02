import type { FileContent, FileEntry, Project } from '@aiveos/protocol'
import {
  ArrowUpDown,
  ChevronDown,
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
  X,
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
import PathBreadcrumbs from './PathBreadcrumbs'
import type { FilesView } from './viewState'

export type MobileTool = 'none' | 'git' | 'preview' | 'search'

export interface FilesHeaderProps {
  embedded: boolean
  visible: boolean
  view: FilesView
  projects: Project[]
  mountedAccess: boolean
  editing: boolean
  dirty: boolean
  saving: boolean
  canGoBack: boolean
  viewTitle: string
  viewDetail: string
  directoryCount: string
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
  onNavigatePath: (path: string) => void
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

const FILE_TOOL_CLASS =
  'tap size-10 shrink-0 rounded-xl text-muted-foreground transition-[transform,background-color,color] hover:text-foreground active:scale-95 active:bg-secondary/70'

export function FilesHeader({
  embedded,
  visible,
  view,
  projects,
  mountedAccess,
  editing,
  dirty,
  saving,
  canGoBack,
  viewTitle,
  viewDetail,
  directoryCount,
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
  onNavigatePath,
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
  const canPickFromTitle = !embedded && view.kind === 'list' && mobileTool === 'none'
  const showBackInBreadcrumb = canPickFromTitle && canGoBack && !searchOpen
  const showBackInToolbar = canGoBack && !showBackInBreadcrumb

  return (
    <header className="safe-top shrink-0 border-b border-border/75 bg-background/92 backdrop-blur-2xl">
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
              className="min-h-10 shrink-0 rounded-xl px-3 text-sm text-muted-foreground active:bg-secondary disabled:opacity-40"
              aria-label="取消编辑"
            >
              取消
            </button>
            <button
              type="button"
              onClick={onSaveEdit}
              disabled={saving || !dirty}
              className="min-h-10 shrink-0 rounded-xl bg-foreground/92 px-3.5 text-sm font-semibold text-background disabled:opacity-40"
              aria-label="保存文件"
            >
              {saving ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin" /> : '保存'}
            </button>
          </>
        ) : (
          <>
            {showBackInToolbar ? (
              <button
                type="button"
                onClick={onGoBack}
                className={FILE_TOOL_CLASS}
                aria-label={view.kind === 'diff' && view.returnDir ? '返回改动' : '上一级'}
                title={view.kind === 'diff' && view.returnDir ? '返回改动' : '上一级'}
              >
                <ChevronLeft aria-hidden="true" className="size-5" strokeWidth={2.1} />
              </button>
            ) : (
              <div className="grid size-9 shrink-0 place-items-center text-foreground/85">
                <FolderOpen aria-hidden="true" className="size-5" strokeWidth={1.8} />
              </div>
            )}

            {canPickFromTitle ? (
              <button
                type="button"
                onClick={onPickDirectory}
                title={view.path}
                className="flex min-w-0 flex-1 items-center gap-2 rounded-xl px-1.5 py-1.5 text-left transition-colors active:bg-secondary/60 focus-visible:outline-2 focus-visible:outline-ring"
              >
                <h1 className="truncate text-[18px] font-semibold leading-6 tracking-tight text-foreground">
                  {viewTitle}
                </h1>
                {directoryCount && (
                  <span className="inline-flex h-5.5 shrink-0 items-center rounded-full border border-white/8 bg-white/[0.05] px-2 text-[11px] font-medium tabular-nums text-muted-foreground">
                    {directoryCount}
                  </span>
                )}
                <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground/65" />
              </button>
            ) : (
              <div className="min-w-0 flex-1 px-1" title={view.path}>
                <h1 className="truncate text-[15.5px] font-semibold leading-5 tracking-tight text-foreground">
                  {viewTitle}
                </h1>
                {viewDetail && mobileTool === 'none' && (
                  <p className="mt-0.5 truncate text-[11px] leading-tight text-muted-foreground/80">{viewDetail}</p>
                )}
              </div>
            )}

            {!embedded && !canGoBack && <RunnerSelector compact showName pill />}

            {view.kind === 'file' && content && isRenderable(view.path) && (
              <button
                type="button"
                onClick={onTogglePreview}
                aria-label={preview ? '查看源码' : '预览文件'}
                title={preview ? '查看源码' : '预览文件'}
                aria-pressed={preview}
                className={FILE_TOOL_CLASS}
              >
                {preview ? (
                  <span className="grid size-8 place-items-center rounded-full bg-secondary text-foreground">
                    <Code aria-hidden="true" className="size-4" />
                  </span>
                ) : (
                  <Eye aria-hidden="true" className="size-[19px]" />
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
                <Pencil aria-hidden="true" className="size-[18px]" strokeWidth={1.9} />
              </button>
            )}

            {view.kind === 'list' && mobileTool === 'none' && (
              <button
                type="button"
                onClick={onToggleSearch}
                className={FILE_TOOL_CLASS}
                aria-label={searchOpen ? '关闭文件搜索' : '搜索文件'}
                aria-expanded={searchOpen}
              >
                {searchOpen ? (
                  <span className="grid size-8 place-items-center rounded-full bg-secondary text-foreground">
                    <X aria-hidden="true" className="size-4" />
                  </span>
                ) : (
                  <Search aria-hidden="true" className="size-[19px]" />
                )}
              </button>
            )}

            {(mobileTool === 'none' || mobileTool === 'search') && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" aria-label="文件操作" title="文件操作" className={FILE_TOOL_CLASS}>
                    <Ellipsis aria-hidden="true" className="size-[19px]" />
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

      {/* Modern segmented workspace tool switcher */}
      {view.kind === 'list' && !embedded && (
        <nav aria-label="工作区工具" className="px-3.5 pb-2">
          <div className="grid grid-cols-3 gap-1 rounded-xl border border-border/60 bg-secondary/45 p-1">
            {(
              [
                ['none', '文件', FolderOpen],
                ['git', '改动', GitBranch],
                ['preview', '预览', Globe],
              ] as const
            ).map(([mode, text, Icon]) => {
              const active = mobileTool === mode
              return (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onSelectMobileTool(mode)}
                  className={`flex h-8.5 items-center justify-center gap-1.5 rounded-lg text-[13px] transition-[background-color,color,box-shadow,transform] duration-150 active:scale-[0.97] ${
                    active
                      ? 'bg-background/95 font-semibold text-foreground shadow-sm ring-1 ring-white/10'
                      : 'font-medium text-muted-foreground hover:text-foreground/90'
                  }`}
                >
                  <Icon aria-hidden="true" className="size-3.5" strokeWidth={active ? 2.1 : 1.8} />
                  <span>{text}</span>
                  {mode === 'git' && !!gitCount && (
                    <span
                      className={`rounded-full px-1.5 py-px text-[10px] font-semibold tabular-nums ${
                        active ? 'bg-warning/20 text-warning' : 'bg-warning/15 text-warning/90'
                      }`}
                    >
                      {gitCount}
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        </nav>
      )}

      {/* Interactive path breadcrumb bar with pinned back-up button at the front */}
      {view.kind === 'list' && !embedded && mobileTool === 'none' && !searchOpen && (
        <PathBreadcrumbs
          path={view.path}
          projects={projects}
          mountedAccess={mountedAccess}
          canGoBack={canGoBack}
          onGoBack={onGoBack}
          onNavigate={onNavigatePath}
        />
      )}

      {/* Inline directory filter bar */}
      {view.kind === 'list' && searchOpen && (
        <div className="px-3.5 pb-2.5 animate-in fade-in slide-in-from-top-1 duration-150">
          <div className="relative flex items-center">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3 size-4 text-muted-foreground/75"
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
              placeholder="筛选当前目录文件名…"
              aria-label="搜索当前目录"
              className="h-10 w-full rounded-xl border border-border/80 bg-secondary/75 pr-9 pl-9 text-[15px] text-foreground placeholder:text-muted-foreground/60 focus:border-foreground/30 focus:bg-secondary focus:outline-none [&::-webkit-search-cancel-button]:hidden"
            />
            {query && (
              <button
                type="button"
                onClick={() => onQueryChange('')}
                aria-label="清除搜索"
                className="absolute right-1.5 grid size-7 place-items-center rounded-lg text-muted-foreground active:bg-raised active:text-foreground"
              >
                <X aria-hidden="true" className="size-4" />
              </button>
            )}
          </div>
        </div>
      )}
    </header>
  )
}
