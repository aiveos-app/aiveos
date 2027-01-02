import type { FileContent, FileEntry } from '@aiveos/protocol'
import { FileWarning } from 'lucide-react'
import { UnifiedDiff } from '../../components/DiffView'
import FileBody from '../../components/FileBody'
import FileEditor from '../../components/FileEditor'
import GitPanel from '../../components/GitPanel'
import { FileTreeSkeleton, PaneLoadingBar } from '../../components/LoadingStates'
import MediaFilePreview from '../../components/MediaFilePreview'
import { PreviewPane } from '../../components/PortPreviewSheet'
import WorkspaceSearchPanel from '../../components/WorkspaceSearchPanel'
import { getRunnerSnapshot } from '../../lib/runnerSnapshot'
import { DirectoryList } from './DirectoryList'
import type { MobileTool } from './FilesHeader'
import type { FilesView } from './viewState'

export interface FilesBodyProps {
  runnerId: string
  view: FilesView
  browsingRoot: string
  mobileTool: MobileTool
  editing: boolean
  draft: string
  saving: boolean
  visible: boolean
  loading: boolean
  error: string | null
  visibleEntries: FileEntry[]
  searchQuery: string
  nativeMedia: boolean
  content: FileContent | null
  reload: number
  line?: number
  preview: boolean
  wrap: boolean
  diff: string
  diffRoot?: string
  onCount: (count: number) => void
  onDraftChange: (value: string) => void
  onSave: () => void
  onRefresh: () => void
  onOpenEntry: (entry: FileEntry) => void
  onFileChanged?: (path: string, replacement?: FileEntry) => void
  onGo: (next: FilesView) => void
  onExitMobileTool: () => void
  onGlobalSearch?: () => void
  canGoBack?: boolean
  parentLabel?: string
  onGoBack?: () => void
}

export function FilesBody({
  runnerId,
  view,
  browsingRoot,
  mobileTool,
  editing,
  draft,
  saving,
  visible,
  loading,
  error,
  visibleEntries,
  searchQuery,
  nativeMedia,
  content,
  reload,
  line,
  preview,
  wrap,
  diff,
  diffRoot,
  onCount,
  onDraftChange,
  onSave,
  onRefresh,
  onOpenEntry,
  onFileChanged,
  onGo,
  onExitMobileTool,
  onGlobalSearch,
  canGoBack,
  parentLabel,
  onGoBack,
}: FilesBodyProps) {
  if (mobileTool === 'git') {
    return (
      <GitPanel
        key={JSON.stringify([runnerId, view.path])}
        root={view.path || browsingRoot}
        onCount={onCount}
        runnerName={getRunnerSnapshot()?.data.find((r) => r.id === runnerId)?.name}
        onOpenDiff={(path, directory, git) => {
          onExitMobileTool()
          onGo({ kind: 'diff', path, directory, git, returnDir: view.path || browsingRoot })
        }}
      />
    )
  }

  if (mobileTool === 'preview') {
    return <PreviewPane key={runnerId} cwd={view.path || browsingRoot} mobile />
  }

  if (mobileTool === 'search') {
    return (
      <WorkspaceSearchPanel
        root={browsingRoot}
        onOpenFile={(path, name) => {
          onExitMobileTool()
          onGo({ kind: 'file', path, name })
        }}
      />
    )
  }

  if (editing && view.kind === 'file') {
    return (
      <FileEditor
        path={view.path}
        value={draft}
        onChange={onDraftChange}
        disabled={saving}
        visible={visible}
        onSave={onSave}
      />
    )
  }

  if (loading) {
    return view.kind === 'list' ? <FileTreeSkeleton root /> : <PaneLoadingBar variant="code" label="正在读取文件…" />
  }

  if (error) {
    return (
      <div className="grid min-h-full place-content-center justify-items-center gap-3 px-8 text-center">
        <FileWarning aria-hidden="true" className="size-9 text-muted-foreground" strokeWidth={1.4} />
        <p role="alert" className="max-w-sm text-sm leading-relaxed text-muted-foreground">
          {error}
        </p>
        <button
          type="button"
          onClick={onRefresh}
          className="min-h-11 rounded-xl border border-border px-5 text-sm text-foreground active:bg-secondary"
        >
          重试
        </button>
      </div>
    )
  }

  if (view.kind === 'list') {
    return (
      <DirectoryList
        entries={visibleEntries}
        filtered={Boolean(searchQuery)}
        searchQuery={searchQuery}
        canGoBack={canGoBack}
        parentLabel={parentLabel}
        onGoBack={onGoBack}
        onOpen={onOpenEntry}
        onGlobalSearch={onGlobalSearch}
        root={browsingRoot}
        onChanged={onRefresh}
        onFileChanged={onFileChanged}
      />
    )
  }

  if (view.kind === 'file') {
    if (nativeMedia) {
      return <MediaFilePreview key={`${view.path}:${reload}`} path={view.path} refresh={reload > 0} visible={visible} />
    }
    return content ? (
      <FileBody content={content} path={view.path} line={line} preview={preview} visible={visible} wrap={wrap} />
    ) : null
  }

  return (
    <UnifiedDiff
      diff={diff}
      git={view.git}
      onSwitchFile={(path, git) => onGo({ ...view, path, git })}
      root={diffRoot ?? view.git?.repo ?? browsingRoot}
      onOpenFile={(ref) => onGo({ kind: 'file', path: ref.path, name: ref.path.split(/[\\/]/).at(-1) || ref.path })}
    />
  )
}
