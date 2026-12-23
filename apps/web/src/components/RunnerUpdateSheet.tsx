import type { RunnerInfo, UpdateChannel, UpdateJob, UpdateStatus } from '@aiveos/protocol'
import { LoaderCircle, RefreshCw, TriangleAlert } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { getRunnerApi } from '../lib/api'
import {
  channelLabel,
  errorLabel,
  jobRunning,
  phaseLabel,
  preparationPending,
  releaseLabel,
  releaseSelection,
  runnerUpdateStore,
} from '../lib/system'
import Sheet from './Sheet'
import UpdateReleaseLink from './UpdateReleaseLink'
import { Button } from './ui/button'

interface RunnerUpdate {
  runner: RunnerInfo
  status?: UpdateStatus
  error?: string
  checking?: boolean
  submitting?: boolean
}

const CHECK_TIMEOUT_MS = 15_000

async function checkWithTimeout<T>(scope: AbortSignal, request: (signal: AbortSignal) => Promise<T>): Promise<T> {
  scope.throwIfAborted()
  const controller = new AbortController()
  const cancel = () => controller.abort(scope.reason)
  scope.addEventListener('abort', cancel, { once: true })
  const timeout = setTimeout(() => controller.abort(new Error('检查超时')), CHECK_TIMEOUT_MS)
  // A hosted request can still be establishing a peer connection when the deadline expires.
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true })
  })
  try {
    return await Promise.race([request(controller.signal), aborted])
  } finally {
    clearTimeout(timeout)
    scope.removeEventListener('abort', cancel)
  }
}

function available({ runner, status, error, checking, submitting }: RunnerUpdate) {
  return !!(
    runner.online &&
    !checking &&
    !submitting &&
    !error &&
    status?.supported &&
    !status.sharedInstall &&
    !jobRunning(status.job) &&
    status.updateAvailable &&
    releaseSelection(status.latest)
  )
}

function updateMessage({ runner, status, error, checking, submitting }: RunnerUpdate) {
  if (submitting) return '提交中'
  if (checking) return '检查中'
  if (error) return error
  if (status && jobRunning(status.job)) return phaseLabel(status.job?.phase)
  if (!runner.online) return '离线'
  if (!status) return '无法读取更新状态'
  if (status.sharedInstall) return '随 Hub 更新'
  if (!status.supported) return '不支持在线更新'
  if (status.job?.status === 'rolled_back' || status.job?.status === 'failed') {
    const result = status.job.status === 'rolled_back' ? '已回滚' : '更新失败'
    return status.job.error ? `${result} · ${errorLabel(status.job.error)}` : result
  }
  if (status.preparation === 'preparing') return '后台准备中'
  if (status.preparation === 'retrying') return errorLabel(status.preparationError ?? 'update_prepare_failed')
  if (status.feedError && !status.latestFromCache) return errorLabel(status.feedError)
  if (!status.updateAvailable) return status.job?.status === 'succeeded' ? '更新成功' : '已是最新'
  if (!releaseSelection(status.latest)) return '版本信息不完整'
  if (status.activeTasks === true) return '有任务进行中'
  if (status.activeTasks === false) return '空闲'
  if (status.preparation === 'ready') return '更新包已就绪'
  return '任务状态未知'
}

function initialRow(runner: RunnerInfo): RunnerUpdate {
  const { submitting, status } = runnerUpdateStore(runner.id).getState()
  if (submitting) return { runner, submitting: true }
  if (status && jobRunning(status.job)) return { runner, status }
  return { runner, checking: runner.online }
}

export default function RunnerUpdateSheet({
  initialRunners,
  onClose,
  preferred,
  includeDisabled = false,
}: {
  initialRunners: readonly RunnerInfo[]
  onClose: () => void
  preferred?: { id: string; channel: UpdateChannel }
  includeDisabled?: boolean
}) {
  const [runnersAtOpen] = useState(initialRunners)
  const [rows, setRows] = useState(() => runnersAtOpen.map(initialRow))
  const [checked, setChecked] = useState(() => new Map<string, boolean>())
  const [confirmation, setConfirmation] = useState<{ mode: 'selected' | 'all'; targets: RunnerUpdate[] }>()
  const [refreshing, setRefreshing] = useState(false)
  const [readError, setReadError] = useState<string>()
  const preferredId = preferred?.id
  const preferredChannel = preferred?.channel
  const startLock = useRef(false)
  const requestScope = useRef<AbortController>(null)

  const checkRunner = useCallback(
    async (runner: RunnerInfo, signal: AbortSignal, refresh = false) => {
      const store = runnerUpdateStore(runner.id)
      const { submitting } = store.getState()
      let result: RunnerUpdate
      try {
        if (submitting) await submitting
        if (signal.aborted) return
        const { status: cached, submissionError } = store.getState()
        if (cached && jobRunning(cached.job) && !refresh) {
          result = { runner, status: cached }
        } else if (!runner.online) {
          result = { runner, error: submissionError ?? undefined }
        } else {
          const channel = runner.id === preferredId ? preferredChannel : undefined
          const read = () =>
            checkWithTimeout(signal, (requestSignal) =>
              getRunnerApi(runner.id).systemUpdate(channel, requestSignal, includeDisabled),
            )
          let status = await read()
          while (status.checking) {
            await new Promise((resolve) => setTimeout(resolve, 1500))
            status = await read()
          }
          result = { runner, status, error: jobRunning(status.job) ? undefined : (submissionError ?? undefined) }
        }
      } catch (error) {
        result = { runner, error: errorLabel(error) }
      }
      if (!signal.aborted) setRows((current) => current.map((row) => (row.runner.id === runner.id ? result : row)))
    },
    [includeDisabled, preferredId, preferredChannel],
  )

  useEffect(() => {
    const controller = new AbortController()
    requestScope.current = controller
    for (const runner of runnersAtOpen) {
      if (runner.online || runnerUpdateStore(runner.id).getState().submitting)
        void checkRunner(runner, controller.signal)
    }
    return () => controller.abort()
  }, [runnersAtOpen, checkRunner])

  useEffect(() => {
    const preparing = rows.filter(
      ({ runner, status, submitting }) => runner.online && !submitting && preparationPending(status),
    )
    if (!preparing.length || refreshing) return
    const timer = setTimeout(() => {
      const signal = requestScope.current?.signal
      if (!signal) return
      for (const { runner } of preparing) void checkRunner(runner, signal)
    }, 5000)
    return () => clearTimeout(timer)
  }, [rows, refreshing, checkRunner])

  async function refresh() {
    const signal = requestScope.current?.signal
    if (!signal) return
    setRefreshing(true)
    setReadError(undefined)
    try {
      const { data: runners } = await checkWithTimeout(signal, (requestSignal) =>
        getRunnerApi('').runners(requestSignal),
      )
      if (signal.aborted) return
      const data = runners.filter((runner) => includeDisabled || runner.workbenchEnabled !== false)
      setRows(data.map(initialRow))
      for (const runner of data) {
        runnerUpdateStore(runner.id).setState({ submissionError: null })
        if (runner.online || runnerUpdateStore(runner.id).getState().submitting) void checkRunner(runner, signal, true)
      }
    } catch (error) {
      if (!signal.aborted) setReadError(errorLabel(error))
    } finally {
      if (!signal.aborted) setRefreshing(false)
    }
  }

  function retry(runner: RunnerInfo) {
    const signal = requestScope.current?.signal
    if (!signal) return
    runnerUpdateStore(runner.id).setState({ submissionError: null })
    setRows((current) => current.map((row) => (row.runner.id === runner.id ? initialRow(runner) : row)))
    void checkRunner(runner, signal, true)
  }

  function isChecked(row: RunnerUpdate) {
    return checked.get(row.runner.id) ?? row.status?.activeTasks === false
  }

  const checking = rows.filter((row) => row.checking).length
  const starting = rows.some((row) => row.submitting)
  const eligible = rows.filter(available)
  const selected = eligible.filter(isChecked)
  const onStatus = useCallback((id: string, jobId: string, status: UpdateStatus) => {
    const store = runnerUpdateStore(id)
    if (store.getState().status?.job?.id === jobId) store.setState({ status })
    setRows((current) =>
      current.map((row) => (row.runner.id === id && row.status?.job?.id === jobId ? { ...row, status } : row)),
    )
  }, [])

  async function startUpdates() {
    if (!confirmation || startLock.current) return
    const { mode, targets } = confirmation
    const targetIds = new Set(targets.map(({ runner }) => runner.id))
    startLock.current = true
    setConfirmation(undefined)
    setChecked((current) => {
      const next = new Map(current)
      for (const id of targetIds) next.set(id, false)
      return next
    })
    setRows((current) => current.map((row) => (targetIds.has(row.runner.id) ? { ...row, submitting: true } : row)))
    try {
      await Promise.all(
        targets.map(async ({ runner, status }) => {
          const selection = releaseSelection(status?.latest)
          if (!status || !selection) return
          if (mode === 'selected' && status.activeTasks === false) selection.requireIdle = true
          let result: RunnerUpdate
          const store = runnerUpdateStore(runner.id)
          try {
            await store.getState().start(selection, false, status)
            result = { runner, status: store.getState().status ?? status }
          } catch (error) {
            result = { runner, status, error: errorLabel(error) }
          }
          if (!requestScope.current?.signal.aborted) {
            setRows((current) => current.map((row) => (row.runner.id === runner.id ? result : row)))
          }
        }),
      )
    } finally {
      startLock.current = false
    }
  }

  return (
    <Sheet
      title={confirmation?.mode === 'all' ? '确认全部更新' : confirmation ? '确认更新所选 Runner' : '更新执行机'}
      onClose={confirmation ? () => setConfirmation(undefined) : onClose}
      closeLabel="关闭"
      footer={
        <div className="grid grid-cols-2 gap-2 sm:flex sm:justify-end">
          {confirmation ? (
            <>
              <Button
                type="button"
                variant="secondary"
                className="min-h-11 sm:min-h-9"
                onClick={() => setConfirmation(undefined)}
              >
                返回
              </Button>
              <Button type="button" className="min-h-11 sm:min-h-9" onClick={() => void startUpdates()}>
                确认更新
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="secondary"
                className="min-h-11 sm:min-h-9"
                disabled={refreshing || starting || checking > 0 || !eligible.length}
                onClick={() => setConfirmation({ mode: 'all', targets: eligible })}
              >
                全部更新
              </Button>
              <Button
                type="button"
                className="min-h-11 sm:min-h-9"
                disabled={refreshing || starting || !selected.length}
                onClick={() => setConfirmation({ mode: 'selected', targets: selected })}
              >
                更新所选 ({selected.length})
              </Button>
            </>
          )}
        </div>
      }
    >
      {confirmation ? (
        <div className="space-y-3 px-4 pt-2 pb-4">
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-warning/20 bg-warning/5 p-3 text-sm text-warning"
          >
            <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <p>更新会重启所选 Runner，并打断正在执行的任务。等待审批或输入的任务也会中断。</p>
          </div>
          <p className="text-xs text-muted-foreground">即将更新 {confirmation.targets.length} 台 Runner</p>
          <ul className="divide-y divide-border/70 rounded-lg border border-border bg-background/30 px-3 text-sm">
            {confirmation.targets.map(({ runner, status }) => (
              <li key={runner.id} className="break-words py-2.5">
                <span className="block font-medium">{runner.name}</span>
                {status?.latest && (
                  <>
                    <span className="block text-xs text-muted-foreground">{releaseLabel(status.latest)}</span>
                    <UpdateReleaseLink release={status.latest} className="mt-1" />
                  </>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <div className="px-4 pb-4">
          <div className="flex min-h-11 items-center justify-between gap-2">
            <p role="status" className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
              {refreshing || checking > 0 ? (
                <>
                  <LoaderCircle aria-hidden="true" className="size-3 shrink-0 motion-safe:animate-spin" />
                  {refreshing ? '正在刷新列表' : `正在检查 ${checking} 台`}
                </>
              ) : starting ? (
                '正在提交更新，可以关闭窗口'
              ) : (
                `${eligible.length} 台可更新`
              )}
            </p>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-11 gap-1.5 px-2 text-xs text-muted-foreground sm:min-h-8"
              disabled={refreshing || starting || checking > 0}
              onClick={() => void refresh()}
            >
              <RefreshCw aria-hidden="true" className="size-3.5" />
              重新检查
            </Button>
          </div>
          {readError && (
            <p role="alert" className="mb-2 text-xs text-destructive">
              {readError}
            </p>
          )}
          {rows.length === 0 && <p className="py-2 text-sm text-muted-foreground">没有执行机。</p>}
          {rows.length > 0 && (
            <ul className="overflow-hidden divide-y divide-border/70 rounded-lg border border-border bg-background/35">
              {rows.map((row) => {
                const { runner, status, error } = row
                const latest =
                  !row.submitting && (status?.updateAvailable || preparationPending(status)) ? status?.latest : null
                const failed =
                  error ||
                  status?.job?.status === 'failed' ||
                  status?.job?.status === 'rolled_back' ||
                  (status?.feedError && !status.latestFromCache)
                const color = failed
                  ? 'text-destructive'
                  : status?.activeTasks && status.updateAvailable
                    ? 'text-warning'
                    : 'text-muted-foreground'
                return (
                  <li key={runner.id} className="flex flex-wrap items-center">
                    <label className="flex min-h-12 min-w-0 flex-1 items-center gap-2.5 px-3 py-2">
                      <input
                        type="checkbox"
                        aria-label={runner.name}
                        className="size-4 shrink-0 accent-primary disabled:opacity-40"
                        disabled={refreshing || starting || !available(row)}
                        checked={available(row) && isChecked(row)}
                        onChange={(event) => {
                          const value = event.target.checked
                          setChecked((current) => new Map(current).set(runner.id, value))
                        }}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium" title={runner.name}>
                          {runner.name}
                        </span>
                        {latest && (
                          <span className="block break-words text-[11px] text-muted-foreground tabular-nums">
                            {channelLabel(latest.channel)} · {latest.serverVersion} / {latest.webVersion}
                            {status?.latestFromCache && ' · 缓存'}
                          </span>
                        )}
                      </span>
                      <span className={`max-w-[46%] break-words text-right text-xs ${color}`}>
                        {updateMessage(row)}
                        {status?.job && jobRunning(status.job) && (
                          <RunnerUpdatePoll
                            id={runner.id}
                            job={status.job}
                            management={includeDisabled}
                            onStatus={onStatus}
                          />
                        )}
                      </span>
                    </label>
                    {error && runner.online && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="mr-1 min-h-11 text-muted-foreground sm:min-h-8"
                        aria-label={`重试 ${runner.name}`}
                        disabled={refreshing || starting}
                        onClick={() => retry(runner)}
                      >
                        <RefreshCw aria-hidden="true" className="size-3.5" />
                      </Button>
                    )}
                    <UpdateReleaseLink release={latest} className="min-h-7 basis-full pb-2 pl-9" />
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}
    </Sheet>
  )
}

function RunnerUpdatePoll({
  id,
  job,
  management,
  onStatus,
}: {
  id: string
  job: UpdateJob
  management: boolean
  onStatus: (id: string, jobId: string, status: UpdateStatus) => void
}) {
  const [reconnecting, setReconnecting] = useState(false)
  const jobId = job.id
  const channel = job.target.channel
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const status = await checkWithTimeout(controller.signal, (signal) =>
          getRunnerApi(id).systemUpdate(channel, signal, management),
        )
        if (controller.signal.aborted) return
        setReconnecting(false)
        if (status.job) {
          onStatus(id, jobId, status)
          if (!jobRunning(status.job)) return
        }
      } catch {
        if (!controller.signal.aborted) setReconnecting(true)
      }
      if (!controller.signal.aborted) timer = setTimeout(poll, 1500)
    }
    timer = setTimeout(poll, 1500)
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [id, jobId, channel, management, onStatus])
  return reconnecting ? ' · 等待重连' : null
}
