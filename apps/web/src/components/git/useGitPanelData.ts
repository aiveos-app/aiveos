import { useCallback, useEffect, useRef, useState } from 'react'
import type { GitBranchesResponse, GitStatusResponse, GitWorktree } from '@aiveos/protocol'
import { useRunnerApi } from '../../lib/api'
import { gitChanged, gitSelected, useGitRefresh } from '../../lib/gitReview'
import { friendlyGitError } from './gitStyles'

export function useGitPanelData({
  root,
  runner,
  mode,
  branch,
  path,
  onCount,
}: {
  root: string
  runner: string
  mode: 'changes' | 'branch' | 'tree'
  branch: string
  path: string
  onCount?: (n: number) => void
}) {
  const api = useRunnerApi()
  const [status, setStatus] = useState<GitStatusResponse>()
  const [branches, setBranches] = useState<GitBranchesResponse>()
  const [trees, setTrees] = useState<GitWorktree[]>([])
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [target, setTarget] = useState<{ key: string; path?: string; error?: string }>()
  const serial = useRef(0)
  const repo = status?.repoRoot || root

  const refresh = useCallback(async () => {
    if (!root) return
    const id = ++serial.current
    setLoading(true)
    try {
      const result = await api.gitStatus(root)
      if (id !== serial.current) return
      setStatus(result)
      onCount?.(result.files.length)
      setError('')
      const key = JSON.stringify([runner, result.repoRoot || root, result.branch])
      const saved = gitSelected.get(key)
      if (saved) {
        const active = new Set(result.files.filter((f) => f.unstaged || f.untracked).map((f) => f.path))
        const valid = saved.filter((p) => active.has(p))
        if (active.size && (!saved.length || valid.length)) gitSelected.set(key, valid)
        else gitSelected.delete(key)
      }
      if (result.isRepo && mode !== 'changes') {
        const br = await api.gitBranches(root)
        if (id === serial.current) setBranches(br)
        if (mode === 'tree') {
          const wt = await api.gitWorktrees(root)
          if (id === serial.current) setTrees(wt.worktrees)
        }
      }
    } catch (e) {
      if (id === serial.current) setError(friendlyGitError(e))
    } finally {
      if (id === serial.current) setLoading(false)
    }
  }, [root, api, onCount, mode, runner])

  useEffect(() => {
    void refresh()
    return () => {
      serial.current++
    }
  }, [refresh])
  useGitRefresh(repo, refresh)

  const targetKey = JSON.stringify([repo, branch, path])
  useEffect(() => {
    if (mode !== 'tree' || !branch.trim()) return
    let active = true
    const timer = setTimeout(
      () =>
        void api.gitWorktreeTarget(repo, branch.trim(), path.trim() || undefined).then(
          (r) => {
            if (active) setTarget({ key: targetKey, path: r.targetPath })
          },
          (err) => {
            if (active) setTarget({ key: targetKey, error: friendlyGitError(err) })
          },
        ),
      300,
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [api, repo, branch, path, mode, targetKey])

  const action = async (fn: () => Promise<unknown>, success = '') => {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await fn()
      if (success) setNotice(success)
      gitChanged(runner, repo)
    } catch (e) {
      setError(friendlyGitError(e))
    } finally {
      setBusy(false)
    }
  }

  return {
    api,
    repo,
    status,
    branches,
    trees,
    busy,
    setBusy,
    loading,
    error,
    setError,
    notice,
    setNotice,
    target,
    targetKey,
    action,
  }
}
