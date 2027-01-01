import type { FileEntry } from '@aiveos/protocol'
import type { FilePaneView } from '../../components/desktop/DesktopFilePane'
import { registerLogoutCleanup } from '../../lib/runtime'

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
