import type { FileEntry } from '@aiveos/protocol'
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { TAB_RESELECT_EVENT } from '../components/BottomNav'
import DesktopFilePane, { type FilePaneView } from '../components/desktop/DesktopFilePane'
import DirectoryPickerSheet from '../components/DirectoryPickerSheet'
import FileCreateForm from '../components/FileCreateForm'
import { useFileUploadPicker } from '../components/FileUploadPicker'
import FileUploadQueue from '../components/FileUploadQueue'
import GitDiffActions from '../components/GitDiffActions'
import PullToRefresh from '../components/PullToRefresh'
import { useRunnerApi } from '../lib/api'
import { isNativeMedia } from '../lib/fileImage'
import { useRunnerFileSnapshots } from '../lib/fileSnapshots'
import { useRunnerId } from '../lib/runnerScope'
import { getRunnerSnapshot } from '../lib/runnerSnapshot'
import { useDocumentTitle } from '../lib/title'
import { parentPath, useWorkspaceStore, workspaceRootFor } from '../lib/workspace'
import DiscardFileDialog from './files/DiscardFileDialog'
import { FilesBody } from './files/FilesBody'
import { FilesHeader, type MobileTool } from './files/FilesHeader'
import { useFileEditorState } from './files/useFileEditorState'
import { useFilesData } from './files/useFilesData'
import {
  describeFilesView,
  EMPTY_ENTRIES,
  type FilesNavigationTarget,
  type FilesView,
  filesDocumentTitle,
  filterDirectoryEntries,
  lastViews,
  offsets,
  setBoundedMap,
  viewKey,
} from './files/viewState'

export interface FilesProps {
  embedded?: boolean
  toolbarHost?: HTMLElement | null
  visible?: boolean
  fixedView?: FilePaneView
  initialDirectory?: string
  navigationTarget?: FilesNavigationTarget
  line?: number
  onOpenFileTab?: (path: string, name: string, line?: number) => void
  onOpenDiffTab?: (path?: string, directory?: boolean) => void
  onFileChanged?: (path: string, replacement?: FileEntry) => void
}

export default function Files({
  embedded = false,
  toolbarHost,
  visible = true,
  fixedView,
  initialDirectory,
  navigationTarget,
  line,
  onOpenFileTab,
  onOpenDiffTab,
  onFileChanged,
}: FilesProps = {}) {
  const runnerId = useRunnerId()
  const api = useRunnerApi()
  const cache = useRunnerFileSnapshots()
  const upload = useFileUploadPicker(getRunnerSnapshot()?.data.find((runner) => runner.id === runnerId)?.name)
  const workspaceCwd = useWorkspaceStore((state) => state.defaultCwd)
  const workspaceLoaded = useWorkspaceStore((state) => state.loaded)
  const mountedAccess = useWorkspaceStore((state) => state.mountedAccess)
  const projects = useWorkspaceStore((state) => state.projects)
  const defaultCwd = initialDirectory || workspaceCwd
  const browserKey = JSON.stringify([runnerId, initialDirectory ?? ''])
  const appliedTargetSeq = useRef(!fixedView && navigationTarget ? navigationTarget.seq : 0)
  const [browserView, setView] = useState<FilesView>(() =>
    !fixedView && navigationTarget
      ? { kind: 'list', path: navigationTarget.path }
      : (lastViews.get(browserKey) ?? { kind: 'list', path: defaultCwd }),
  )
  const view = fixedView ?? browserView
  const browsingRoot = view.path
    ? workspaceRootFor(projects, view.path)?.path ||
      (view.kind === 'list' || (view.kind === 'diff' && view.directory) ? view.path : parentPath(view.path))
    : defaultCwd
  const nativeMedia = view.kind === 'file' && isNativeMedia(view.path)

  useDocumentTitle(embedded || !visible ? '' : filesDocumentTitle(view))

  const [showHidden, setShowHidden] = useState(false)
  const [entries, setEntries] = useState(() =>
    view.kind === 'list' ? (cache.getDirectorySnapshot(view.path) ?? EMPTY_ENTRIES) : EMPTY_ENTRIES,
  )
  const [content, setContent] = useState(() =>
    view.kind === 'file' && !nativeMedia ? cache.getFileSnapshot(view.path) : null,
  )
  const [preview, setPreview] = useState(!line)
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  const searchDirectory = useRef<string | null>(null)
  const [sortByName, setSortByName] = useState(false)
  const [mobileTool, setMobileTool] = useState<MobileTool>(() =>
    !fixedView && navigationTarget ? navigationTarget.tool : 'none',
  )
  const [gitCount, setGitCount] = useState<number>()
  const [wrap, setWrap] = useState(true)
  const [pickingDirectory, setPickingDirectory] = useState(false)
  const [creating, setCreating] = useState<FileEntry['type'] | null>(null)
  const createAfterMenu = useRef<FileEntry['type'] | null>(null)
  const [loading, setLoading] = useState(() =>
    view.kind === 'list' ? !cache.getDirectorySnapshot(view.path) : !content && !nativeMedia,
  )
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [pullRefreshing, setPullRefreshing] = useState(false)
  const refresh = useCallback(() => setReload((n) => n + 1), [])
  const pullRefresh = useCallback(async () => {
    setPullRefreshing(true)
    setReload((n) => n + 1)
    await new Promise((resolve) => window.setTimeout(resolve, 320))
    setPullRefreshing(false)
  }, [])

  const editor = useFileEditorState({ runnerId, browsingRoot, embedded, visible, view, content, setContent })
  const { editing, draft, setDraft, editBase, saving, saveError, discardOpen, setDiscardOpen, dirty, editBlockedBy } =
    editor

  const { diff, diffRoot } = useFilesData({
    runnerId,
    view,
    browsingRoot,
    defaultCwd,
    visible,
    editing,
    nativeMedia,
    showHidden,
    reload,
    refresh,
    setEntries,
    setContent,
    setLoading,
    setError,
  })

  const deferredQuery = useDeferredValue(query)
  const searchQuery = query ? deferredQuery : ''
  const visibleEntries = useMemo(
    () => filterDirectoryEntries(entries, sortByName, searchQuery),
    [entries, sortByName, searchQuery],
  )
  const filtering = view.kind === 'list' && Boolean(query)

  const scrollRef = useRef<HTMLDivElement>(null)
  const key = JSON.stringify([runnerId, viewKey(view)])

  useEffect(() => {
    if (line) setPreview(false)
  }, [line])

  useEffect(() => {
    if (!fixedView) setBoundedMap(lastViews, browserKey, view)
  }, [view, fixedView, browserKey])

  const go = useCallback(
    (next: FilesView) => {
      const image = next.kind === 'file' && isNativeMedia(next.path)
      const cached = next.kind === 'file' && !image ? cache.getFileSnapshot(next.path) : null
      const cachedEntries = next.kind === 'list' ? cache.getDirectorySnapshot(next.path, showHidden) : null
      setLoading(!image && !cached && !cachedEntries)
      setEntries(cachedEntries ?? EMPTY_ENTRIES)
      setContent(cached)
      editor.syncForView(next)
      setError(null)
      if (next.kind === 'list' && next.path !== searchDirectory.current) {
        setQuery('')
        setSearchOpen(false)
        searchDirectory.current = null
      }
      setView(next)
    },
    [cache, editor.syncForView, showHidden],
  )

  const openEntry = useCallback(
    (entry: FileEntry) => {
      if (entry.type === 'directory') go({ kind: 'list', path: entry.path })
      else if (onOpenFileTab) onOpenFileTab(entry.path, entry.name)
      else go({ kind: 'file', path: entry.path, name: entry.name })
    },
    [go, onOpenFileTab],
  )

  useEffect(() => {
    if (fixedView || !navigationTarget || navigationTarget.seq === appliedTargetSeq.current) return
    appliedTargetSeq.current = navigationTarget.seq
    setPickingDirectory(false)
    setCreating(null)
    setSearchOpen(false)
    setQuery('')
    searchDirectory.current = null
    if (view.path !== navigationTarget.path) setGitCount(undefined)
    setMobileTool(navigationTarget.tool)
    go({ kind: 'list', path: navigationTarget.path })
  }, [fixedView, go, navigationTarget, view.path])

  useEffect(() => {
    if (fixedView) return
    if (!defaultCwd) {
      if (workspaceLoaded) setLoading(false)
      return
    }
    if (!workspaceLoaded || (view.path ? mountedAccess || workspaceRootFor(projects, view.path) : view.kind === 'diff'))
      return
    setContent(null)
    go({ kind: 'list', path: defaultCwd })
  }, [defaultCwd, fixedView, go, workspaceLoaded, mountedAccess, projects, view])

  const onScroll = useCallback(() => {
    const el = scrollRef.current
    if (!el || !visible || loading || editing || filtering) return
    setBoundedMap(offsets, key, el.scrollTop)
  }, [key, loading, editing, visible, filtering])

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el || !visible || loading || editing || filtering) return
    el.scrollTop = offsets.get(key) ?? 0
  }, [key, loading, editing, visible, filtering])

  useEffect(() => {
    if (embedded || !visible) return
    const onReselect = (event: Event) => {
      if ((event as CustomEvent<{ path?: string }>).detail?.path !== '/files') return
      const el = scrollRef.current
      if (el && el.scrollTop > 12) el.scrollTo({ top: 0, behavior: 'smooth' })
      else refresh()
    }
    window.addEventListener(TAB_RESELECT_EVENT, onReselect)
    return () => window.removeEventListener(TAB_RESELECT_EVENT, onReselect)
  }, [embedded, visible, refresh])

  const discardDialog = (
    <DiscardFileDialog
      open={visible && discardOpen}
      fileName={view.kind === 'file' ? view.name : '文件'}
      onOpenChange={setDiscardOpen}
      onDiscard={editor.discardEdit}
    />
  )

  if (embedded && fixedView) {
    return (
      <>
        <DesktopFilePane
          visible={visible}
          toolbarHost={toolbarHost}
          view={fixedView}
          root={view.kind === 'diff' ? (diffRoot ?? view.git?.repo ?? browsingRoot) : browsingRoot}
          line={line}
          content={editing ? (content ?? editBase ?? null) : content}
          diff={diff}
          preview={preview}
          loading={loading && !editing}
          error={error}
          scrollRef={scrollRef}
          onScroll={onScroll}
          onPreview={setPreview}
          onOpenFile={
            onOpenFileTab &&
            ((ref) => onOpenFileTab(ref.path, ref.path.split(/[\\/]/).at(-1) || ref.path, ref.line ?? undefined))
          }
          onOpenDiff={onOpenDiffTab && ((path) => onOpenDiffTab(path, false))}
          onRefresh={refresh}
          onEdit={editor.beginEdit}
          editBlockedBy={editBlockedBy}
          imageRevision={reload}
          editor={
            editing
              ? {
                  value: draft,
                  dirty,
                  saving,
                  error: saveError,
                  onChange: setDraft,
                  onCancel: editor.cancelEdit,
                  onSave: () => void editor.save(),
                }
              : undefined
          }
        />
        {discardDialog}
      </>
    )
  }

  const { backDirectory, canGoBack, viewTitle, viewDetail, directoryCount, parentLabel } = describeFilesView({
    view,
    fixedView,
    defaultCwd,
    mountedAccess,
    projects,
    loading,
    filtering,
    totalCount: entries.length,
    visibleCount: visibleEntries.length,
    content,
  })
  const returnToGit = () => {
    if (view.kind !== 'diff' || !view.returnDir) return
    setMobileTool('git')
    go({ kind: 'list', path: view.returnDir })
  }
  const closeSearch = () => {
    setSearchOpen(false)
    setQuery('')
    searchDirectory.current = null
  }

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {upload.inputs}
      <FilesHeader
        embedded={embedded}
        visible={visible}
        view={view}
        projects={projects}
        mountedAccess={mountedAccess}
        editing={editing}
        dirty={dirty}
        saving={saving}
        canGoBack={canGoBack}
        viewTitle={viewTitle}
        viewDetail={viewDetail}
        directoryCount={directoryCount}
        mobileTool={mobileTool}
        gitCount={gitCount}
        content={content}
        nativeMedia={nativeMedia}
        preview={preview}
        editBlockedBy={editBlockedBy}
        error={error}
        searchOpen={searchOpen}
        query={query}
        showHidden={showHidden}
        sortByName={sortByName}
        wrap={wrap}
        downloadUrl={view.kind === 'file' ? api.fileDownloadUrl(view.path) : ''}
        createAfterMenu={createAfterMenu}
        onCancelEdit={editor.cancelEdit}
        onSaveEdit={() => void editor.save()}
        onGoBack={() => {
          if (view.kind === 'diff' && view.returnDir) return returnToGit()
          setMobileTool('none')
          go({ kind: 'list', path: backDirectory })
        }}
        onNavigatePath={(path) => go({ kind: 'list', path })}
        onTogglePreview={() => setPreview(!preview)}
        onBeginEdit={editor.beginEdit}
        onToggleSearch={() => {
          if (searchOpen) closeSearch()
          else {
            searchDirectory.current = view.kind === 'list' ? view.path : null
            setSearchOpen(true)
          }
        }}
        onQueryChange={setQuery}
        onCloseSearch={closeSearch}
        onSetCreating={setCreating}
        onUploadPick={upload.pick}
        onPickDirectory={() => setPickingDirectory(true)}
        onToggleShowHidden={(next) => {
          const cached = view.kind === 'list' ? cache.getDirectorySnapshot(view.path, next) : null
          setEntries(cached ?? EMPTY_ENTRIES)
          setLoading(!cached)
          setShowHidden(next)
        }}
        onToggleSortByName={setSortByName}
        onToggleWrap={setWrap}
        onOpenDiff={() => {
          setMobileTool('none')
          if (onOpenDiffTab) onOpenDiffTab(view.path, view.kind === 'list')
          else go({ kind: 'diff', path: view.path, directory: view.kind === 'list' })
        }}
        onSelectMobileTool={(mode) => {
          closeSearch()
          setMobileTool(mode)
        }}
        onToggleGlobalSearch={() => setMobileTool((m) => (m === 'search' ? 'none' : 'search'))}
        onRefresh={refresh}
      />

      {mobileTool === 'none' && visible && view.kind === 'list' && (
        <FileUploadQueue
          scope={runnerId}
          onLocate={(job) => {
            if (!job.entry) return
            if (job.entry.type === 'directory') go({ kind: 'list', path: job.entry.path })
            else openEntry(job.entry)
          }}
        />
      )}
      {saveError && (
        <div
          role="alert"
          className="shrink-0 border-b border-destructive/35 bg-destructive/10 px-4 py-2 text-sm text-destructive"
        >
          {saveError}
        </div>
      )}
      {view.kind === 'file' && !editing && editBlockedBy && (
        <div className="shrink-0 border-b border-border bg-card px-4 py-2 text-xs text-muted-foreground">
          {editBlockedBy}
        </div>
      )}
      <PullToRefresh
        scrollRef={scrollRef}
        onScroll={onScroll}
        onRefresh={pullRefresh}
        refreshing={pullRefreshing}
        disabled={embedded || editing || view.kind !== 'list' || mobileTool !== 'none'}
        className="scroll-y min-h-0 min-w-0 flex-1"
      >
        <FilesBody
          runnerId={runnerId}
          view={view}
          browsingRoot={browsingRoot}
          mobileTool={mobileTool}
          editing={editing}
          draft={draft}
          saving={saving}
          visible={visible}
          loading={loading}
          error={error}
          visibleEntries={visibleEntries}
          searchQuery={searchQuery}
          nativeMedia={nativeMedia}
          content={content}
          reload={reload}
          line={line}
          preview={preview}
          wrap={wrap}
          diff={diff}
          diffRoot={diffRoot}
          onCount={setGitCount}
          onDraftChange={setDraft}
          onSave={() => void editor.save()}
          onRefresh={refresh}
          onOpenEntry={openEntry}
          onFileChanged={onFileChanged}
          onGo={go}
          onExitMobileTool={() => setMobileTool('none')}
          onGlobalSearch={() => {
            closeSearch()
            setMobileTool('search')
          }}
          canGoBack={!embedded && canGoBack}
          parentLabel={parentLabel}
          onGoBack={() => go({ kind: 'list', path: backDirectory })}
        />
      </PullToRefresh>
      {view.kind === 'diff' && view.git && !loading && !error && (
        <GitDiffActions git={view.git} diff={diff} back={returnToGit} />
      )}
      {discardDialog}
      {creating && visible && view.kind === 'list' && (
        <FileCreateForm
          key={key}
          directory={view.path}
          type={creating}
          onCancel={() => setCreating(null)}
          onCreated={(entry) => {
            setCreating(null)
            if (entry.type === 'file') openEntry(entry)
            else {
              closeSearch()
              refresh()
            }
          }}
        />
      )}
      {pickingDirectory && (
        <DirectoryPickerSheet
          projects={projects}
          initialPath={view.path ?? defaultCwd}
          title="选择浏览目录"
          onClose={() => setPickingDirectory(false)}
          onSelect={(path) => {
            setPickingDirectory(false)
            go({ kind: 'list', path })
          }}
        />
      )}
    </div>
  )
}
