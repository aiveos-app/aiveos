import type { FileContent, FileEntry, Project } from '@aiveos/protocol'
import type { FilePaneView } from '../../components/desktop/DesktopFilePane'
import { formatBytes, shortPath } from '../../lib/format'
import { registerLogoutCleanup } from '../../lib/runtime'
import { parentPath, workspaceRootFor } from '../../lib/workspace'

export type FilesView = { kind: 'list'; path: string } | FilePaneView
export interface FilesNavigationTarget {
  seq: number
  path: string
  tool: 'none' | 'git'
}
export const EMPTY_ENTRIES: FileEntry[] = []

const MAX_REMEMBERED_VIEWS = 200

export function setBoundedMap<K, V>(map: Map<K, V>, key: K, value: V) {
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  while (map.size > MAX_REMEMBERED_VIEWS) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

export const lastViews = new Map<string, FilesView>()

/** The scroll offset, per screen. A file and a directory are different places. */
export const offsets = new Map<string, number>()

registerLogoutCleanup(() => {
  lastViews.clear()
  offsets.clear()
})

/** Which screen a scroll offset belongs to. */
export function viewKey(view: FilesView): string {
  if (view.kind === 'list') return `list:${view.path}`
  if (view.kind === 'file') return `file:${view.path}`
  return `diff:${view.git?.commit ?? ''}:${view.git?.range ?? ''}:${view.path ?? ''}`
}

export function describeFilesView({
  view,
  fixedView,
  defaultCwd,
  mountedAccess,
  projects,
  loading,
  filtering,
  totalCount,
  visibleCount,
  content,
}: {
  view: FilesView
  fixedView?: FilePaneView
  defaultCwd: string
  mountedAccess: boolean
  projects: Project[]
  loading: boolean
  filtering: boolean
  totalCount: number
  visibleCount: number
  content: FileContent | null
}) {
  const backDirectory =
    view.kind === 'diff' && view.directory ? (view.path ?? defaultCwd) : view.path ? parentPath(view.path) : defaultCwd
  const canGoBack =
    !fixedView &&
    (view.kind !== 'list' ||
      (view.path !== backDirectory &&
        Boolean(backDirectory) &&
        (mountedAccess || Boolean(workspaceRootFor(projects, backDirectory)))))
  const viewTitle =
    view.kind === 'file'
      ? view.name
      : view.kind === 'list'
        ? view.path.split(/[\\/]/).filter(Boolean).at(-1) || '文件'
        : view.path
          ? `改动 · ${shortPath(view.path, 1)}`
          : '工作区改动'
  const directoryCount = loading ? '' : filtering ? `${visibleCount} 个结果` : `${totalCount} 项`
  const parentLabel = canGoBack ? backDirectory.split(/[\\/]/).filter(Boolean).at(-1) || backDirectory : ''
  const fileDetail =
    view.kind === 'file'
      ? [shortPath(parentPath(view.path), 1), content && formatBytes(content.bytes)].filter(Boolean).join(' · ')
      : ''
  const viewDetail =
    view.kind === 'list'
      ? [canGoBack ? shortPath(backDirectory, 1) : '工作区', directoryCount].filter(Boolean).join(' · ')
      : fileDetail
  return { backDirectory, canGoBack, viewTitle, viewDetail, directoryCount, parentLabel }
}

export function filesDocumentTitle(view: FilesView): string {
  if (view.kind === 'file') return view.name
  if (view.kind === 'list') return view.path.split(/[\\/]/).filter(Boolean).pop() || '文件'
  return '改动'
}

export function filterDirectoryEntries(entries: FileEntry[], sortByName: boolean, searchQuery: string): FileEntry[] {
  const sorted = sortByName
    ? [...entries].sort(
        (a, b) =>
          Number(b.type === 'directory') - Number(a.type === 'directory') || a.name.localeCompare(b.name, 'zh-CN'),
      )
    : entries
  const needle = searchQuery.trim().toLocaleLowerCase()
  return needle ? sorted.filter((entry) => entry.name.toLocaleLowerCase().includes(needle)) : sorted
}
