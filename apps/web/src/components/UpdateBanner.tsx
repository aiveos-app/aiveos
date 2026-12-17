import { lazy, Suspense, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { UpdateSelection } from '@aiveos/protocol'
import { useRunnerSnapshot } from '../lib/runnerSnapshot'
import { useRunnerId } from '../lib/runnerScope'
import {
  channelLabel,
  errorLabel,
  jobRunning,
  phaseLabel,
  releaseLabel,
  releaseSelection,
  useSystemStore,
} from '../lib/system'

const RunnerUpdateSheet = lazy(() => import('./RunnerUpdateSheet'))

/**
 * A one-line strip in the app shell. Deliberately plain: it is imported by
 * `App.tsx` (eager), so it must not pull in Settings, Radix or the Sheet chunk.
 * Single updates confirm inline. The batch sheet loads when opened.
 */
export default function UpdateBanner({
  hubOnly = false,
  runnerOnly = false,
  onViewDetails,
}: {
  hubOnly?: boolean
  runnerOnly?: boolean
  onViewDetails?: () => void
} = {}) {
  const runnerId = useRunnerId()
  const runners = useRunnerSnapshot()?.data.filter((runner) => runner.workbenchEnabled !== false) ?? []
  const canUpdateBatch = !hubOnly && Boolean(runnerId) && runners.length > 1
  const { current, hub, load, start, currentSubmitting, hubSubmitting, currentError, hubError } = useSystemStore({
    reloadRunner: !canUpdateBatch,
  })
  const [confirming, setConfirming] = useState<UpdateSelection | null>(null)
  const [batch, setBatch] = useState<UpdateSelection>()
  const [dismissed, setDismissed] = useState<string | null>(null)
  const navigate = useNavigate()

  const shared = !runnerOnly && (hubOnly || current?.sharedInstall === true)
  const submitting = shared ? hubSubmitting : currentSubmitting
  const status = shared ? hub : current
  const job = status?.job
  const running = jobRunning(job)
  const failed = job?.status === 'failed' || job?.status === 'rolled_back'
  const latest = status?.latest
  const version = latest ? releaseLabel(latest) : ''
  const runnerName = runnerOnly ? runners.find(({ id }) => id === runnerId)?.name : undefined
  const identity = failed ? (job?.id ?? '') : latest ? `${latest.channel}.${latest.tag}.${latest.commit}` : ''
  const dismissKey = identity ? `aiveos.update.dismissed.${status?.scope}.${identity}` : ''

  useEffect(() => {
    void load(hubOnly ? { hub: true } : undefined)
  }, [hubOnly, load])

  // The Hub's default runner shares the Hub install, so its own status is
  // meaningless; the Hub row is the one that can update.
  useEffect(() => {
    if (!hubOnly && shared && !hub) void load({ hub: true })
  }, [hubOnly, shared, hub, load])

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') void load(shared ? { hub: true } : undefined)
    }, 60_000)
    const refresh = () => {
      if (document.visibilityState !== 'hidden') void load(shared ? { hub: true } : undefined)
    }
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('online', refresh)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('online', refresh)
    }
  }, [load, shared])

  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => void load(shared ? { hub: true } : undefined), 1500)
    return () => clearInterval(timer)
  }, [running, load, shared])

  useEffect(() => {
    if (!dismissKey) return
    setDismissed(sessionStorage.getItem(dismissKey))
  }, [dismissKey])

  const batchDialog = batch && (
    <Suspense>
      <RunnerUpdateSheet
        initialRunners={runners}
        preferred={{ id: runnerId, channel: batch.channel }}
        onClose={() => {
          setBatch(undefined)
          void load()
        }}
      />
    </Suspense>
  )

  const visible =
    status?.supported && (submitting || running || ((failed || status.updateAvailable) && dismissed !== identity))

  const error = (shared ? hubError : currentError) ?? (failed ? errorLabel(job?.error) : null)

  async function confirm() {
    if (!confirming) return
    try {
      await start(shared, confirming)
      setConfirming((current) => (current === confirming ? null : current))
    } catch {
      // The store keeps the error; the strip renders it below.
    }
  }

  function dismiss() {
    if (!dismissKey) return
    sessionStorage.setItem(dismissKey, identity)
    setDismissed(identity)
  }

  function viewDetails() {
    if (onViewDetails) onViewDetails()
    else navigate('/settings?section=updates')
  }

  return (
    <>
      {visible && (
        <div role="status" className="shrink-0 border-b border-primary/20 bg-primary/10 px-3 py-1.5 text-[12px]">
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate font-medium text-foreground">
              {runnerName && `${runnerName} · `}
              {submitting
                ? '正在提交升级'
                : running
                  ? `正在升级：${phaseLabel(job?.phase)}`
                  : failed
                    ? job?.status === 'rolled_back'
                      ? '上次升级已回滚'
                      : '上次升级失败'
                    : status.preparation === 'ready'
                      ? `更新包已就绪 ${version}`
                      : `有新版本 ${version}${status.latestFromCache ? '（缓存）' : ''}`}
            </span>
            {running ? (
              <button type="button" onClick={viewDetails} className="tap shrink-0 rounded-lg px-2 py-1 text-primary">
                查看
              </button>
            ) : confirming || submitting ? null : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const selection = releaseSelection(latest)
                    if (!status.updateAvailable || !selection) viewDetails()
                    else if (!shared && canUpdateBatch) setBatch(selection)
                    else setConfirming(selection)
                  }}
                  className="tap shrink-0 rounded-lg bg-primary px-3 py-1 font-medium text-primary-foreground"
                >
                  {status.updateAvailable ? (failed ? '重试' : '升级') : '查看'}
                </button>
                <button
                  type="button"
                  onClick={dismiss}
                  aria-label="稍后升级"
                  className="tap shrink-0 px-1 text-muted-foreground"
                >
                  ×
                </button>
              </>
            )}
          </div>

          {confirming && !running && (
            <div className="mt-1.5 space-y-1.5">
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                将安装{channelLabel(confirming.channel)} {confirming.commit.slice(0, 12)}
                。升级会重启服务，正在执行的任务会中断；失败会自动回到原版本。
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void confirm()}
                  className="tap flex-1 rounded-lg bg-primary py-1.5 font-medium text-primary-foreground disabled:opacity-50"
                >
                  {submitting ? '正在提交升级…' : '确认升级'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirming(null)}
                  className="tap flex-1 rounded-lg border border-border py-1.5 text-muted-foreground disabled:opacity-50"
                >
                  {submitting ? '关闭' : '取消'}
                </button>
              </div>
            </div>
          )}

          {error && <p className="mt-1 truncate text-[11px] text-destructive">{error}</p>}
        </div>
      )}
      {batchDialog}
    </>
  )
}
