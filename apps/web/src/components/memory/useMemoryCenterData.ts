import { useEffect, useState } from 'react'
import type { MemoryDirectory, MemoryProject } from '@aiveos/protocol'
import {
  type Availability,
  type MasterSetting,
  memoryErrorMessage,
  mutate,
  type Outbox,
  type Page,
  read,
  readAll,
  type ServiceStatus,
  type Skill,
} from './memoryTypes'

export function useMemoryCenterData({
  active,
  runnerId,
  page,
  project,
  skillTargetsOpen,
  refresh,
  onSetProject,
  onError,
  onRefresh,
}: {
  active: boolean
  runnerId: string
  page: Page
  project: string
  skillTargetsOpen: boolean
  refresh: number
  onSetProject: (updater: (id: string) => string) => void
  onError: (message: string) => void
  onRefresh: () => void
}) {
  const [availability, setAvailability] = useState<Availability>()
  const [masterEnabled, setMasterEnabled] = useState<boolean>()
  const [masterLoadError, setMasterLoadError] = useState('')
  const [masterSaveError, setMasterSaveError] = useState('')
  const [savingMaster, setSavingMaster] = useState(false)
  const [projectList, setProjectList] = useState<MemoryProject[]>()
  const [directoryList, setDirectoryList] = useState<{ runner: string; items?: MemoryDirectory[]; error?: string }>()
  const [savingDirectory, setSavingDirectory] = useState<string>()
  const [directoryError, setDirectoryError] = useState<{ runner: string; message: string }>()
  const [status, setStatus] = useState<ServiceStatus>()
  const [runnerOutbox, setRunnerOutbox] = useState<{ runner: string; status: Outbox | null }>()
  const [skillTargets, setSkillTargets] = useState<{ project: string; items: Skill[] }>()

  const enabled = availability?.enabled
  const runner = runnerId || availability?.defaultRunner || 'local'
  const outbox = runnerOutbox?.runner === runner ? runnerOutbox.status : undefined
  const directories = directoryList?.runner === runner ? directoryList : undefined
  const listEnabled = Boolean(active && enabled && project)

  // biome-ignore lint/correctness/useExhaustiveDependencies: Reload available revision targets after a skill mutation.
  useEffect(() => {
    if (!listEnabled || page !== 'skills' || !skillTargetsOpen) return
    const abort = new AbortController()
    void readAll<Skill>('skills', abort.signal, { kind: 'project', project_id: project })
      .then((items) => {
        if (!abort.signal.aborted) setSkillTargets({ project, items })
      })
      .catch((err: Error) => {
        if (!abort.signal.aborted) onError(memoryErrorMessage(err))
      })
    return () => abort.abort()
  }, [listEnabled, page, project, refresh, skillTargetsOpen])

  // biome-ignore lint/correctness/useExhaustiveDependencies: The refresh action reruns the availability check.
  useEffect(() => {
    if (!active) return
    const abort = new AbortController()
    read<Availability>('availability', abort.signal)
      .then((result) => {
        if (!abort.signal.aborted) setAvailability(result)
      })
      .catch(() => {
        if (!abort.signal.aborted) {
          setAvailability({ enabled: false, defaultRunner: 'local' })
          onError('暂时无法读取记忆服务。')
        }
      })
    return () => abort.abort()
  }, [active, refresh])

  // biome-ignore lint/correctness/useExhaustiveDependencies: Refresh rereads the Hub preference.
  useEffect(() => {
    if (!enabled || !active || savingMaster) return
    const abort = new AbortController()
    read<MasterSetting>('enabled', abort.signal)
      .then(({ enabled: current }) => {
        if (abort.signal.aborted) return
        setMasterEnabled(current)
        setMasterLoadError('')
      })
      .catch((err: Error) => {
        if (abort.signal.aborted) return
        setMasterEnabled(undefined)
        setMasterLoadError(memoryErrorMessage(err))
      })
    return () => abort.abort()
  }, [active, enabled, refresh, savingMaster])

  // biome-ignore lint/correctness/useExhaustiveDependencies: Page changes and refresh can reveal newly discovered projects.
  useEffect(() => {
    if (!enabled || !active) return
    const abort = new AbortController()
    readAll<MemoryProject>('projects', abort.signal)
      .then((items) => {
        if (abort.signal.aborted) return
        setProjectList(items)
        onSetProject((id) => (items.some((entry) => entry.id === id) ? id : (items[0]?.id ?? '')))
      })
      .catch((err: Error) => {
        if (!abort.signal.aborted) {
          setProjectList((previous) => previous ?? [])
          onError(memoryErrorMessage(err))
        }
      })
    return () => abort.abort()
  }, [active, enabled, page, refresh])

  // biome-ignore lint/correctness/useExhaustiveDependencies: Page changes and refresh can reveal newly discovered directories.
  useEffect(() => {
    if (!enabled || !active || savingDirectory) return
    const abort = new AbortController()
    readAll<MemoryDirectory>('project-directories', abort.signal, { runner_id: runner })
      .then((items) => {
        if (!abort.signal.aborted)
          setDirectoryList({ runner, items: items.filter((entry) => entry.runner_id === runner) })
      })
      .catch((err: Error) => {
        if (!abort.signal.aborted) setDirectoryList({ runner, error: memoryErrorMessage(err) })
      })
    return () => abort.abort()
  }, [active, enabled, page, refresh, runner, savingDirectory])

  // biome-ignore lint/correctness/useExhaustiveDependencies: A refresh generation restarts the status read.
  useEffect(() => {
    if (!enabled || !active || page !== 'settings') return
    const abort = new AbortController()
    async function check() {
      const next = await read<Outbox>(`outbox/${encodeURIComponent(runner)}`, abort.signal).catch(() => null)
      if (!abort.signal.aborted) setRunnerOutbox({ runner, status: next })
    }
    void check()
    const timer = window.setInterval(() => {
      if (!document.hidden) void check()
    }, 15_000)
    return () => {
      abort.abort()
      window.clearInterval(timer)
    }
  }, [active, enabled, page, refresh, runner])

  // biome-ignore lint/correctness/useExhaustiveDependencies: Refresh updates service diagnostics.
  useEffect(() => {
    if (!enabled || !active || page !== 'settings') return
    const abort = new AbortController()
    const check = () => {
      void read<ServiceStatus>('status', abort.signal)
        .then((result) => {
          if (!abort.signal.aborted) setStatus(result)
        })
        .catch(() => {
          if (!abort.signal.aborted) setStatus(undefined)
        })
    }
    check()
    const timer = window.setInterval(() => {
      if (!document.hidden) check()
    }, 15_000)
    return () => {
      abort.abort()
      window.clearInterval(timer)
    }
  }, [active, enabled, page, refresh])

  async function toggleMaster() {
    if (masterEnabled === undefined || savingMaster) return
    setSavingMaster(true)
    setMasterSaveError('')
    try {
      const { enabled: current } = await mutate<MasterSetting>('enabled', { enabled: !masterEnabled }, 'PATCH')
      setMasterEnabled(current)
      onRefresh()
    } catch (err) {
      setMasterSaveError(err instanceof Error ? memoryErrorMessage(err) : '暂时无法保存，请重试。')
    } finally {
      setSavingMaster(false)
    }
  }

  async function toggleDirectory(directory: MemoryDirectory) {
    if (savingDirectory) return
    setSavingDirectory(directory.id)
    setDirectoryError(undefined)
    try {
      const updated = await mutate<MemoryDirectory>(
        `project-directories/${encodeURIComponent(directory.id)}`,
        { enabled: !directory.enabled },
        'PATCH',
      )
      setDirectoryList((current) =>
        current?.runner === directory.runner_id
          ? { ...current, items: current.items?.map((entry) => (entry.id === updated.id ? updated : entry)) }
          : current,
      )
    } catch (err) {
      const message = err instanceof Error ? memoryErrorMessage(err) : '暂时无法保存，请重试。'
      setDirectoryError({ runner: directory.runner_id, message })
    } finally {
      setSavingDirectory(undefined)
    }
  }

  return {
    availability,
    enabled,
    runner,
    listEnabled,
    masterEnabled,
    masterLoadError,
    masterSaveError,
    savingMaster,
    projectList,
    projects: projectList ?? [],
    directories,
    savingDirectory,
    directoryError,
    status,
    outbox,
    skillTargets,
    setSkillTargets,
    toggleMaster,
    toggleDirectory,
  }
}
