import { useEffect, useState } from 'react'
import { FolderOpen, Search } from 'lucide-react'
import { useRunnerId } from '../../lib/runnerScope'
import { parentPath, useWorkspaceStore, workspaceRootFor } from '../../lib/workspace'
import DirectoryPickerSheet from '../DirectoryPickerSheet'
import WorkspaceSearchPanel from '../WorkspaceSearchPanel'
import type { FileSidebarProps } from './files/fileTreeUtils'
import { WorkspaceFileTree } from './files/WorkspaceFileTree'

export default function DesktopFileSidebar({
  rootPath,
  followSession,
  waitingForSession,
  onChangeRoot,
  ...props
}: FileSidebarProps & {
  rootPath: string
  followSession: boolean
  waitingForSession: boolean
  onChangeRoot: (path: string) => void
}) {
  const runnerId = useRunnerId()
  const projects = useWorkspaceStore((state) => state.projects)
  const mountedAccess = useWorkspaceStore((state) => state.mountedAccess)
  const workspaceLoaded = useWorkspaceStore((state) => state.loaded)
  const workspaceError = useWorkspaceStore((state) => state.error)
  const loadWorkspace = useWorkspaceStore((state) => state.load)
  const [pickingDirectory, setPickingDirectory] = useState(false)
  const [panelMode, setPanelMode] = useState<'files' | 'search'>('files')
  const revealSeq = props.revealTarget?.seq
  useEffect(() => {
    if (revealSeq) setPanelMode('files')
  }, [revealSeq])

  const parentDirectory = rootPath ? parentPath(rootPath) : ''
  const canGoUp =
    !followSession &&
    Boolean(rootPath) &&
    parentDirectory !== rootPath &&
    (mountedAccess || Boolean(workspaceRootFor(projects, parentDirectory)))

  if (workspaceLoaded && rootPath) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1">
          {(
            [
              { id: 'files', label: '文件', Icon: FolderOpen },
              { id: 'search', label: '搜索', Icon: Search },
            ] as const
          ).map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              aria-pressed={panelMode === id}
              onClick={() => setPanelMode(id)}
              className={`inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors ${
                panelMode === id
                  ? 'bg-secondary text-foreground'
                  : 'text-muted-foreground hover:bg-secondary/60 hover:text-foreground'
              }`}
            >
              <Icon className="size-3" strokeWidth={1.6} />
              {label}
            </button>
          ))}
        </div>
        <div className="min-h-0 flex-1">
          {panelMode === 'files' ? (
            <WorkspaceFileTree
              key={JSON.stringify([runnerId, rootPath])}
              rootPath={rootPath}
              projects={projects}
              followSession={followSession}
              parentDirectory={parentDirectory}
              canGoUp={canGoUp}
              onGoUp={() => {
                if (canGoUp) onChangeRoot(parentDirectory)
              }}
              onChooseDirectory={() => setPickingDirectory(true)}
              {...props}
            />
          ) : (
            <WorkspaceSearchPanel
              key={JSON.stringify(['search', runnerId, rootPath])}
              root={rootPath}
              onOpenFile={(path, name, line) => props.onOpenFile(path, name, line)}
            />
          )}
        </div>
        {pickingDirectory && (
          <DirectoryPickerSheet
            key={runnerId}
            projects={projects}
            initialPath={rootPath}
            title="选择浏览目录"
            onClose={() => setPickingDirectory(false)}
            onSelect={(path) => {
              onChangeRoot(path)
              setPickingDirectory(false)
            }}
          />
        )}
      </div>
    )
  }

  return (
    <div className="flex items-center gap-2 px-3 py-3 text-xs text-muted-foreground">
      <span role="status">
        {workspaceError
          ? '无法加载工作区'
          : waitingForSession
            ? '正在获取会话目录…'
            : workspaceLoaded
              ? '没有可用的工作区'
              : '正在加载工作区…'}
      </span>
      {workspaceError && (
        <button
          type="button"
          title={workspaceError}
          className="rounded px-1 text-xs text-destructive underline focus-visible:outline"
          onClick={() => void loadWorkspace()}
        >
          重试
        </button>
      )}
    </div>
  )
}
