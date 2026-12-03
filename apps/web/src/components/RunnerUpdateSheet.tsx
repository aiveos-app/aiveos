import type { RunnerInfo, UpdateChannel, UpdateJob, UpdateStatus } from '@aiveos/protocol'
import { useCallback, useEffect, useRef, useState } from 'react'
import { getRunnerApi } from '../lib/api'
import { errorLabel, jobRunning, phaseLabel, releaseLabel, releaseSelection } from '../lib/system'
import Sheet from './Sheet'
import { Button } from './ui/button'

interface RunnerUpdate {
  runner: RunnerInfo
  status?: UpdateStatus
  error?: string
}

function available(row: RunnerUpdate) {
  const { runner, status, error } = row
  return !!(
    runner.online &&
    status?.supported &&
    !status.sharedInstall &&
    !jobRunning(status.job) &&
    !error &&
    status.updateAvailable &&
    releaseSelection(status.latest)
  )
}

function updateMessage(row: RunnerUpdate) {
  const { runner, status, error } = row
  if (error) return error
  if (!runner.online) return '离线'
  if (!status) return '无法读取更新状态'
  if (status.sharedInstall) return '随 Hub 更新'
  if (!status.supported) return '不支持在线更新'
  if (jobRunning(status.job)) return phaseLabel(status.job?.phase)
  if (status.job?.status === 'succeeded' && !status.updateAvailable) return '更新成功'
  if (status.job?.status === 'rolled_back' || status.job?.status === 'failed') {
    const result = status.job.status === 'rolled_back' ? '已回滚' : '更新失败'
    return status.job.error ? `${result} · ${errorLabel(status.job.error)}` : result
  }
  if (status.feedError) return errorLabel(status.feedError)
  if (!status.updateAvailable) return '已是最新'
  if (!releaseSelection(status.latest)) return '版本信息不完整'
  if (status.activeTasks === true) return '有任务进行中'
  if (status.activeTasks === false) return '空闲'
  return '任务状态未知'
}

export default function RunnerUpdateSheet({
  onClose,
  preferred,
}: {
  onClose: () => void
  preferred?: { id: string; channel: UpdateChannel }
}) {
  const [rows, setRows] = useState<RunnerUpdate[]>([])
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [confirmation, setConfirmation] = useState<'selected' | 'all'>()
  const [starting, setStarting] = useState(false)
  const [loading, setLoading] = useState(true)
  const [readError, setReadError] = useState<string>()
  const preferredId = preferred?.id
  const preferredChannel = preferred?.channel
  const startLock = useRef(false)

  useEffect(() => {
    if (!loading) return
    let active = true
    async function read() {
      try {
        const { data } = await getRunnerApi('').runners()
        if (!active) return
        const next = await Promise.all(
          data.map(async (runner): Promise<RunnerUpdate> => {
            if (!runner.online) return { runner }
            try {
              const status = await getRunnerApi(runner.id).systemUpdate(
                runner.id === preferredId ? preferredChannel : undefined,
              )
              return { runner, status }
            } catch (error) {
              return { runner, error: errorLabel(error) }
            }
          }),
        )
        if (!active) return
        setRows(next)
        setChecked(
          new Set(
            next.filter((row) => available(row) && row.status?.activeTasks === false).map(({ runner }) => runner.id),
          ),
        )
      } catch (error) {
        if (active) setReadError(errorLabel(error))
      } finally {
        if (active) setLoading(false)
      }
    }
    void read()
    return () => {
      active = false
    }
  }, [loading, preferredId, preferredChannel])

  const eligible = rows.filter(available)
  const selected = eligible.filter(({ runner }) => checked.has(runner.id))
  const targets = confirmation === 'all' ? eligible : selected
  const onStatus = useCallback((id: string, jobId: string, status: UpdateStatus) => {
    setRows((current) =>
      current.map((row) => (row.runner.id === id && row.status?.job?.id === jobId ? { ...row, status } : row)),
    )
  }, [])

  async function startUpdates() {
    if (!confirmation || targets.length === 0 || startLock.current) return
    startLock.current = true
    setStarting(true)
    setConfirmation(undefined)
    setChecked(new Set())
    try {
      await Promise.all(
        targets.map(async ({ runner, status }) => {
          const selection = releaseSelection(status?.latest)
          if (!status || !selection) return
          if (confirmation === 'selected' && status.activeTasks === false) selection.requireIdle = true
          try {
            const { job } = await getRunnerApi(runner.id).startSystemUpdate(selection)
            setRows((current) =>
              current.map((row) =>
                row.runner.id === runner.id ? { runner, status: { ...status, job, updateAvailable: false } } : row,
              ),
            )
          } catch (error) {
            setRows((current) =>
              current.map((row) => (row.runner.id === runner.id ? { ...row, error: errorLabel(error) } : row)),
            )
          }
        }),
      )
    } finally {
      startLock.current = false
      setStarting(false)
    }
  }

  return (
    <Sheet
      title={confirmation === 'all' ? '确认全部更新' : confirmation ? '确认更新所选 Runner' : '更新执行机'}
      onClose={confirmation ? () => setConfirmation(undefined) : onClose}
      closeLabel="关闭"
      dismissable={!starting}
      footer={
        confirmation ? (
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setConfirmation(undefined)}>
              返回
            </Button>
            <Button type="button" variant="destructive" onClick={() => void startUpdates()}>
              确认更新
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap justify-between gap-2">
            <Button
              type="button"
              variant="ghost"
              disabled={loading || starting}
              onClick={() => {
                setReadError(undefined)
                setLoading(true)
              }}
            >
              重新检查
            </Button>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={loading || starting || !!readError || !eligible.length}
                onClick={() => setConfirmation('all')}
              >
                全部更新
              </Button>
              <Button
                type="button"
                disabled={loading || starting || !!readError || !selected.length}
                onClick={() => setConfirmation('selected')}
              >
                更新所选 ({selected.length})
              </Button>
            </div>
          </div>
        )
      }
    >
      {confirmation ? (
        <div className="space-y-3 px-4 py-4">
          <p role="alert" className="rounded-lg bg-warning/10 px-3 py-2 text-sm text-warning">
            更新会重启所选 Runner，并打断正在执行的任务。等待审批或输入的任务也会中断。
          </p>
          <p className="text-sm text-muted-foreground">即将更新 {targets.length} 台 Runner</p>
          <ul className="divide-y divide-border text-sm">
            {targets.map(({ runner, status }) => (
              <li key={runner.id} className="break-words py-2">
                <span className="block font-medium">{runner.name}</span>
                {status?.latest && (
                  <span className="block text-xs text-muted-foreground">{releaseLabel(status.latest)}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <div className="px-4 py-2">
          {loading && (
            <p role="status" className="py-2 text-sm text-muted-foreground">
              正在检查执行机和可用版本…
            </p>
          )}
          {starting && (
            <p role="status" className="py-2 text-sm text-muted-foreground">
              正在提交更新…
            </p>
          )}
          {readError && (
            <p role="alert" className="py-2 text-sm text-destructive">
              {readError}
            </p>
          )}
          {!loading && !readError && rows.length === 0 && (
            <p className="py-2 text-sm text-muted-foreground">没有执行机。</p>
          )}
          <ul className="divide-y divide-border">
            {rows.map((row) => {
              const { runner, status, error } = row
              const running = status && jobRunning(status.job)
              const latest = status?.latest
              return (
                <li key={runner.id}>
                  <label className="flex min-h-12 items-center gap-3 py-2">
                    <input
                      type="checkbox"
                      aria-label={runner.name}
                      className="size-4 shrink-0 accent-primary"
                      disabled={loading || starting || !!readError || !available(row)}
                      checked={checked.has(runner.id) && available(row)}
                      onChange={(event) => {
                        const check = event.target.checked
                        setChecked((current) => {
                          const next = new Set(current)
                          if (check) next.add(runner.id)
                          else next.delete(runner.id)
                          return next
                        })
                      }}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{runner.name}</span>
                      {latest && status.updateAvailable && (
                        <span className="block break-words text-xs text-muted-foreground">{releaseLabel(latest)}</span>
                      )}
                    </span>
                    <span
                      className={`max-w-[45%] break-words text-right text-xs ${error || status?.job?.status === 'failed' || status?.job?.status === 'rolled_back' ? 'text-destructive' : status?.activeTasks ? 'text-warning' : 'text-muted-foreground'}`}
                    >
                      {updateMessage(row)}
                      {running && status.job && (
                        <RunnerUpdatePoll id={runner.id} job={status.job} onStatus={onStatus} />
                      )}
                    </span>
                  </label>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </Sheet>
  )
}

function RunnerUpdatePoll({
  id,
  job,
  onStatus,
}: {
  id: string
  job: UpdateJob
  onStatus: (id: string, jobId: string, status: UpdateStatus) => void
}) {
  const [reconnecting, setReconnecting] = useState(false)
  const jobId = job.id
  const channel = job.target.channel
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const status = await getRunnerApi(id).systemUpdate(channel)
        if (!active) return
        setReconnecting(false)
        if (status.job) {
          onStatus(id, jobId, status)
          if (!jobRunning(status.job)) return
        }
      } catch {
        if (active) setReconnecting(true)
      }
      if (active) timer = setTimeout(poll, 1500)
    }
    timer = setTimeout(poll, 1500)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [id, jobId, channel, onStatus])
  return reconnecting ? ' · 等待重连' : null
}
