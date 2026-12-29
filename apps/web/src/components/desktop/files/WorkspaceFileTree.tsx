import { type DragEvent, type KeyboardEvent, useRef } from 'react'
import { FilePlus2, FolderPlus, Upload } from 'lucide-react'
import { ContextMenu } from 'radix-ui'
import type { FileEntry, Project } from '@aiveos/protocol'
import DirectoryPickerSheet from '../../DirectoryPickerSheet'
import FileCreateForm from '../../FileCreateForm'
import { useFileUploadPicker } from '../../FileUploadPicker'
import WorkbenchContextMenu, { MENU_ITEM } from '../WorkbenchContextMenu'
import { FileTreeRow } from './FileTreeRow'
import { DirectoryFeedback, FileTreeToolbar } from './FileTreeToolbar'
import { canMoveTo, type FileSidebarProps, type TreeRow, WORKSPACE_ENTRY_DRAG_TYPE } from './fileTreeUtils'
import { useFileTreeState } from './useFileTreeState'

export function WorkspaceFileTree({
  rootPath,
  projects,
  followSession,
  parentDirectory,
  canGoUp,
  activeFilePath,
  visible = true,
  revealTarget,
  canSplit,
  runnerName,
  onOpenFile,
  onSplitFile,
  onOpenDiff,
  onGoUp,
  onChooseDirectory,
}: FileSidebarProps & {
  rootPath: string
  projects: Project[]
  followSession: boolean
  parentDirectory: string
  canGoUp: boolean
  onGoUp: () => void
  onChooseDirectory: () => void
}) {
  const upload = useFileUploadPicker(runnerName)
  const createAfterMenu = useRef<FileEntry['type'] | null>(null)
  const state = useFileTreeState({ rootPath, activeFilePath, visible, revealTarget, onOpenFile })

  function activateRow(entry: FileEntry, split = false) {
    state.setFocusedPath(entry.path)
    if (entry.type === 'directory') state.setDirectoryOpen(entry.path, !state.expanded.has(entry.path))
    else if (split) {
      if (canSplit) onSplitFile(entry.path, entry.name)
    } else onOpenFile(entry.path, entry.name)
  }

  function handleRowKey(event: KeyboardEvent<HTMLDivElement>, row: TreeRow, index: number) {
    if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey) return
    const { entry, parent } = row
    let target: string | undefined
    switch (event.key) {
      case 'ArrowUp':
        target = state.rows[index - 1]?.entry.path
        break
      case 'ArrowDown':
        target = state.rows[index + 1]?.entry.path
        break
      case 'Home':
        target = state.rows[0]?.entry.path
        break
      case 'End':
        target = state.rows.at(-1)?.entry.path
        break
      case 'ArrowRight':
        if (entry.type === 'directory') {
          if (!state.expanded.has(entry.path)) state.setDirectoryOpen(entry.path, true)
          else if (state.rows[index + 1]?.parent === entry.path) target = state.rows[index + 1].entry.path
        }
        break
      case 'ArrowLeft':
        if (state.expanded.has(entry.path)) state.setDirectoryOpen(entry.path, false)
        else target = parent
        break
      case 'Enter':
      case ' ':
        activateRow(entry, event.key === 'Enter' && event.shiftKey)
        break
      default:
        return
    }
    event.preventDefault()
    if (target) state.rowElements.current.get(target)?.focus()
  }

  function dropDirectory(target: EventTarget) {
    return (
      (target instanceof Element
        ? target.closest<HTMLElement>('[data-drop-directory]')?.dataset.dropDirectory
        : null) ?? rootPath
    )
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    const internal = event.dataTransfer.types.includes(WORKSPACE_ENTRY_DRAG_TYPE)
    if (!internal && !event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    const directory = dropDirectory(event.target)
    const row = state.draggedRow.current
    if (internal && (!row || state.movingEntry || !canMoveTo(row, directory))) {
      event.dataTransfer.dropEffect = 'none'
      state.setDropTarget(null)
      return
    }
    event.dataTransfer.dropEffect = internal ? 'move' : 'copy'
    state.setDropTarget(directory)
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    const internal = event.dataTransfer.types.includes(WORKSPACE_ENTRY_DRAG_TYPE)
    if (!internal && !event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    state.setDropTarget(null)
    const directory = dropDirectory(event.target)
    if (internal) {
      const row = state.draggedRow.current
      state.draggedRow.current = null
      if (row) void state.moveEntry(row, directory)
    } else {
      if (directory !== rootPath) state.setDirectoryOpen(directory, true)
      void upload.drop(directory, event.dataTransfer)
    }
  }

  function creationRow(directory: string, level: number) {
    if (state.creation?.directory !== directory) return null
    return (
      <div role="none" className="py-0.5" style={{ paddingLeft: `min(${level * 12 + 28}px, 40%)` }}>
        <FileCreateForm
          inline
          directory={directory}
          type={state.creation.type}
          onCreated={(entry) => state.handleCreated(directory, entry)}
          onCancel={state.closeCreation}
        />
      </div>
    )
  }

  const root = state.directories[rootPath]
  const focusedRow = state.rows.find(({ entry }) => entry.path === state.focusedPath)
  const diffDirectory =
    focusedRow?.entry.type === 'directory' ? focusedRow.entry.path : (focusedRow?.parent ?? rootPath)
  const workspaceName =
    rootPath
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .at(-1) || rootPath

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {upload.inputs}
      {state.moveSource && (
        <DirectoryPickerSheet
          projects={projects}
          initialPath={rootPath}
          title={`移动 ${state.moveSource.entry.name}`}
          selectLabel="移到此文件夹"
          canSelect={(path) => (state.moveSource ? canMoveTo(state.moveSource, path) : false)}
          onClose={() => state.setMoveSource(null)}
          onSelect={(path) => {
            const source = state.moveSource
            state.setMoveSource(null)
            if (source) void state.moveEntry(source, path)
          }}
        />
      )}
      <FileTreeToolbar
        rootPath={rootPath}
        workspaceName={workspaceName}
        diffDirectory={diffDirectory}
        followSession={followSession}
        parentDirectory={parentDirectory}
        canGoUp={canGoUp}
        loading={root?.loading}
        creationDisabled={state.creation !== null}
        showHidden={state.showHidden}
        newFileButtonRef={state.newFileButton}
        onGoUp={onGoUp}
        onStartCreateFile={() => state.startCreation(diffDirectory, 'file')}
        onStartCreateDirectory={() => state.startCreation(diffDirectory, 'directory')}
        onRefresh={state.refreshTree}
        onChooseDirectory={onChooseDirectory}
        onToggleHidden={state.toggleHidden}
        onOpenDiff={() => onOpenDiff(diffDirectory, true)}
        onUploadFile={() => upload.pick(diffDirectory)}
        onUploadFolder={() => upload.pick(diffDirectory, true)}
      />

      {upload.reading && (
        <p role="status" className="px-2 text-xs text-muted-foreground">
          正在读取拖入的文件…
        </p>
      )}
      {upload.error && (
        <p role="alert" className="px-2 text-xs text-destructive">
          {upload.error}
        </p>
      )}
      {state.movingEntry && (
        <p role="status" className="truncate px-2 text-xs text-muted-foreground">
          正在移动 {state.movingEntry.name}…
        </p>
      )}
      {state.moveError && (
        <p role="alert" className="break-words px-2 text-xs text-destructive">
          {state.moveError}
        </p>
      )}
      <div
        className={`scroll-y flex min-h-0 flex-1 flex-col px-1.5 pb-3 ${state.dropTarget === rootPath ? 'bg-primary/10 outline-1 -outline-offset-1 outline-primary' : ''}`}
        onDragOver={handleDragOver}
        onDragLeave={(event) => {
          if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget))
            state.setDropTarget(null)
        }}
        onDrop={handleDrop}
      >
        {((!root?.entries?.length && state.creation?.directory !== rootPath) || root?.error) && (
          <div className="px-2 py-1 text-xs text-muted-foreground">
            <DirectoryFeedback root directory={root} onRetry={() => void state.loadDirectory(rootPath)} />
          </div>
        )}
        <div role="tree" aria-label="工作区文件">
          {creationRow(rootPath, 0)}
          {state.rows.map((row, index) => {
            const { entry, level } = row
            const isDirectory = entry.type === 'directory'
            const isOpen = isDirectory && state.expanded.has(entry.path)
            return (
              <FileTreeRow
                key={entry.path}
                row={row}
                index={index}
                rootPath={rootPath}
                directory={state.directories[entry.path]}
                isOpen={isOpen}
                isSelected={entry.path === state.selectedPath}
                isTabbable={state.tabbablePath === entry.path}
                isDropTarget={state.dropTarget === entry.path}
                canSplit={canSplit}
                isMoving={state.movingEntry !== null}
                creation={state.creation}
                creationRow={creationRow(entry.path, level)}
                registerRowElement={state.registerRowElement}
                onFocusRow={state.setFocusedPath}
                onActivateRow={(item) => activateRow(item)}
                onRowKey={handleRowKey}
                onDragStartRow={(item) => {
                  state.draggedRow.current = item
                }}
                onDragEndRow={() => {
                  state.draggedRow.current = null
                  state.setDropTarget(null)
                }}
                onOpenDiff={onOpenDiff}
                onSplitFile={onSplitFile}
                onEntryChanged={state.handleEntryChanged}
                onStartCreation={state.startCreation}
                onUpload={(dir, folder) => upload.pick(dir, folder)}
                onStartMove={state.setMoveSource}
                onRetryDirectory={(path) => void state.loadDirectory(path)}
              />
            )
          })}
        </div>
        <WorkbenchContextMenu
          label="工作区操作"
          container={null}
          trigger={<div className="min-h-4 flex-1" />}
          onCloseAutoFocus={(event) => {
            const type = createAfterMenu.current
            createAfterMenu.current = null
            if (type) {
              event.preventDefault()
              state.startCreation(rootPath, type)
            }
          }}
        >
          <ContextMenu.Item
            className={MENU_ITEM}
            disabled={state.creation !== null}
            onSelect={() => (createAfterMenu.current = 'file')}
          >
            <FilePlus2 className="size-3.5" />
            新建文件
          </ContextMenu.Item>
          <ContextMenu.Item
            className={MENU_ITEM}
            disabled={state.creation !== null}
            onSelect={() => (createAfterMenu.current = 'directory')}
          >
            <FolderPlus className="size-3.5" />
            新建文件夹
          </ContextMenu.Item>
          <ContextMenu.Item className={MENU_ITEM} onSelect={() => upload.pick(rootPath)}>
            <Upload className="size-3.5" />
            上传文件
          </ContextMenu.Item>
          <ContextMenu.Item className={MENU_ITEM} onSelect={() => upload.pick(rootPath, true)}>
            <Upload className="size-3.5" />
            上传文件夹
          </ContextMenu.Item>
        </WorkbenchContextMenu>
      </div>
    </div>
  )
}
