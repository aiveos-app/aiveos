import { useCallback, useEffect } from 'react'
import { Link } from 'react-router-dom'
import { CircleAlert, CircleArrowUp, LoaderCircle, RotateCcw } from 'lucide-react'
import type { UpdateStatus } from '@aiveos/protocol'
import { useRunnerId } from '../lib/runnerScope'
import { useRunnerName, useRunnerSnapshotSelector } from '../lib/runnerSnapshot'
import { workbenchRuntime } from '../lib/runtime'
import { jobRunning, preparationPending, releaseLabel, useSystemUpdateBadgeStore } from '../lib/system'

function updateNotice(status: UpdateStatus | null, submitting: boolean, name: string) {
  if (!status?.supported || status.sharedInstall) return null
  if (submitting || jobRunning(status.job)) return { label: '升级中', icon: LoaderCircle, detail: `${name} 正在升级` }
  if (status.job?.status === 'failed') return { label: '升级失败', icon: CircleAlert, detail: `${name} 升级失败` }
  if (status.job?.status === 'rolled_back') return { label: '已回滚', icon: RotateCcw, detail: `${name} 升级已回滚` }
  if (!status.updateAvailable || preparationPending(status)) return null
  return {
    label: '有新版本',
    icon: CircleArrowUp,
    detail: `${name} · ${status.latest ? releaseLabel(status.latest) : '有新版本'}`,
  }
}

export function useUpdateBadge({ unified = false, runnerOnline = true } = {}) {
  const runnerId = useRunnerId()
  const enabledRunnerCount = useRunnerSnapshotSelector(
    useCallback((snap) => snap?.data.filter((runner) => runner.workbenchEnabled !== false).length ?? 0, []),
  )
  const runnerDisplayName = useRunnerName(runnerId)
  const { current, hub, load, currentSubmitting, hubSubmitting } = useSystemUpdateBadgeStore({
    reloadRunner: !unified && enabledRunnerCount <= 1,
  })
  const hubUpdates = workbenchRuntime().hubUpdates !== false
  // Without a runner prefix the current API already addresses the standalone install.
  const checkCurrent = runnerId ? runnerOnline : !unified && hubUpdates
  const checkHub = hubUpdates && (unified || Boolean(runnerId))
  const running = checkCurrent && jobRunning(current?.job)
  const hubRunning = checkHub && jobRunning(hub?.job)

  useEffect(() => {
    if (!checkCurrent && !checkHub) return
    const refresh = () => {
      if (document.visibilityState === 'hidden') return
      if (checkCurrent) void load()
      if (checkHub) void load({ hub: true })
    }
    refresh()
    const timer = setInterval(refresh, 60_000)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('online', refresh)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('online', refresh)
    }
  }, [checkCurrent, checkHub, load])

  useEffect(() => {
    if (!running && !hubRunning) return
    const timer = setInterval(() => {
      if (running) void load()
      if (hubRunning) void load({ hub: true })
    }, 1500)
    return () => clearInterval(timer)
  }, [running, hubRunning, load])

  const name = runnerId ? runnerDisplayName || runnerId : 'AiveOS'
  const runnerNotice = checkCurrent && updateNotice(current, currentSubmitting, name)
  const hubNotice = checkHub && updateNotice(hub, hubSubmitting, 'Hub')
  const notices = [hubNotice, runnerNotice].filter((notice) => !!notice)
  if (!notices.length) return null
  const { label, icon: Icon } = notices.find((notice) => notice.icon !== CircleArrowUp) ?? notices[0]
  const action = `${label}，查看更新`
  const params = new URLSearchParams({ section: 'updates' })
  if (unified && runnerId) params.set('runner', runnerId)
  return (
    <Link
      to={`/settings?${params}`}
      title={[action, ...notices.map(({ detail }) => detail)].join('\n')}
      aria-label={action}
      className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-amber-600 transition-colors hover:bg-amber-400/10 focus-visible:outline-2 focus-visible:outline-amber-500 lg:-mx-1 lg:size-7 lg:rounded-md dark:text-amber-400"
    >
      <span className="inline-flex size-7 items-center justify-center rounded-full bg-amber-500/12 ring-1 ring-amber-500/25 lg:size-auto lg:bg-transparent lg:ring-0">
        <Icon
          aria-hidden="true"
          className={`size-4 lg:size-[17px] ${Icon === LoaderCircle ? 'motion-safe:animate-spin' : ''}`}
        />
      </span>
    </Link>
  )
}
