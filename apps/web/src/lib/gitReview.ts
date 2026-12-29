import { useEffect } from 'react'
import { matchesFilePath } from './fileLink'
import { useRunnerId } from './runnerScope'
import { registerLogoutCleanup } from './runtime'
export type GitRange = 'staged' | 'working'
export interface GitSelection {
  threadId?: string
  cwd?: string
  repo: string
  range?: GitRange
  commit?: string
  commitSubject?: string
  relative?: string
  renamedFrom?: string
  deleted?: boolean
  untracked?: boolean
}
export const gitDrafts = new Map<string, string>()
export const gitSelected = new Map<string, string[]>()
export const gitScroll = new Map<string, number>()
registerLogoutCleanup(() => {
  gitDrafts.clear()
  gitSelected.clear()
  gitScroll.clear()
})
export const scopeLabel = (range?: GitRange, commit?: string) =>
  commit ? `提交 ${commit.slice(0, 7)}` : range === 'staged' ? '将提交' : range === 'working' ? '未暂存' : '全部改动'
const changes = new EventTarget()
export function gitChanged(runner: string, root: string) {
  changes.dispatchEvent(new CustomEvent('refresh', { detail: { runner, root } }))
}
export function useGitRefresh(root: string | undefined, refresh: () => void) {
  const runner = useRunnerId()
  useEffect(() => {
    if (!root) return
    const onChange = (event: Event) => {
      const update = (event as CustomEvent<{ runner: string; root: string }>).detail
      if (
        update.runner === runner &&
        (matchesFilePath(root, update.root, true) || matchesFilePath(update.root, root, true))
      )
        refresh()
    }
    changes.addEventListener('refresh', onChange)
    window.addEventListener('focus', refresh)
    return () => {
      changes.removeEventListener('refresh', onChange)
      window.removeEventListener('focus', refresh)
    }
  }, [runner, root, refresh])
}
