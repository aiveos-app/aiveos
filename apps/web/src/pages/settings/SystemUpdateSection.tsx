import type { RunnerInfo, UpdateChannel, UpdateReleaseInfo, UpdateSelection, UpdateStatus } from '@aiveos/protocol'
import { ArrowUpCircle, LoaderCircle, RefreshCw } from 'lucide-react'
import { lazy, Suspense, useEffect, useState } from 'react'
import CopyButton from '../../components/CopyButton'
import { InfoRow } from '../../components/InfoRow'
import Sheet from '../../components/Sheet'
import UpdateReleaseLink from '../../components/UpdateReleaseLink'
import { Button } from '../../components/ui/button'
import { Hint } from '../../components/ui/tooltip'
import { formatDateTime } from '../../lib/format'
import { useRunnerId } from '../../lib/runnerScope'
import { workbenchRuntime } from '../../lib/runtime'
import {
  channelLabel,
  errorLabel,
  jobRunning,
  phaseLabel,
  preparationPending,
  releaseLabel,
  releaseSelection,
  useSystemStore,
} from '../../lib/system'
import { Detail, Section } from './common'

const RunnerUpdateSheet = lazy(() => import('../../components/RunnerUpdateSheet'))

const UPDATE_REASONS: Record<string, string> = {
  docker: 'Docker · 宿主机更新',
  windows_service: 'Windows 服务 · 更新脚本',
  development_mode: '开发模式',
  standalone: '不支持一键升级',
  update_disabled: '更新已关闭',
  update_via_hub: '随 Hub 升级',
  manager_missing: '升级管理器未安装',
}

export function SystemUpdateSection({
  active,
  showCurrent,
  runnerName,
  runners,
  unified = false,
}: {
  active: boolean
  showCurrent: boolean
  runnerName?: string
  runners: readonly RunnerInfo[]
  unified?: boolean
}) {
  const runnerId = useRunnerId()
  const inRunner = Boolean(runnerId)
  const canUpdateRunners = runners.some((runner) => !showCurrent || runner.id !== runnerId)
  const {
    current,
    hub,
    currentLoading,
    hubLoading,
    currentSubmitting,
    hubSubmitting,
    currentError,
    hubError,
    load,
    start,
  } = useSystemStore({ reloadRunner: !unified && !canUpdateRunners })
  const [confirming, setConfirming] = useState<{
    which: 'current' | 'hub'
    selection: UpdateSelection
    release: UpdateReleaseInfo
  } | null>(null)
  const [batch, setBatch] = useState<{ channel?: UpdateChannel }>()
  const submitting = confirming?.which === 'hub' ? hubSubmitting : currentSubmitting
  const showHubUpdate = (inRunner || !showCurrent) && workbenchRuntime().hubUpdates !== false
  const currentLabel = inRunner ? `Runner · ${runnerName || runnerId}` : 'AiveOS 灵舵'
  const runnerRunning = showCurrent && jobRunning(current?.job)
  const hubRunning = showHubUpdate && jobRunning(hub?.job)
  const pollRunner = runnerRunning || (active && showCurrent && (current?.checking || preparationPending(current)))
  const pollHub = hubRunning || (active && showHubUpdate && (hub?.checking || preparationPending(hub)))
  const pollInterval = runnerRunning || hubRunning || current?.checking || hub?.checking ? 1500 : 5000

  useEffect(() => {
    if (!active) return
    if (showCurrent) void load()
    if (showHubUpdate) void load({ hub: true })
  }, [active, load, showCurrent, showHubUpdate])

  useEffect(() => {
    if (!pollRunner && !pollHub) return
    const timer = setInterval(() => {
      if (pollRunner) void load()
      if (pollHub) void load({ hub: true })
    }, pollInterval)
    return () => clearInterval(timer)
  }, [pollRunner, pollHub, pollInterval, load])

  async function confirm() {
    if (!confirming) return
    try {
      await start(confirming.which === 'hub', confirming.selection)
      setConfirming((current) => (current === confirming ? null : current))
    } catch {
      // The row renders the store's error.
    }
  }

  const showVersionRows = showCurrent || showHubUpdate
  const runnerUpdateAction = canUpdateRunners && (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-haspopup="dialog"
      className={`tap gap-1.5 text-xs text-muted-foreground hover:text-foreground ${
        showVersionRows ? 'px-2' : 'min-h-11 w-full justify-start rounded-none px-4'
      }`}
      onClick={() => setBatch({ channel: showCurrent ? current?.channel : undefined })}
    >
      <ArrowUpCircle aria-hidden="true" className="size-4" strokeWidth={1.7} />
      {runners.length > 1 ? '批量更新' : '更新执行机'}
    </Button>
  )

  return (
    <>
      <Section section="updates" action={showVersionRows ? runnerUpdateAction : undefined}>
        {!showVersionRows && runnerUpdateAction}
        {showCurrent && (
          <UpdateRow
            status={current}
            label={currentLabel}
            error={currentError}
            loading={currentLoading}
            submitting={currentSubmitting}
            onRetry={() => void load({ force: true })}
            onCheck={() => void load({ force: true })}
            onChannel={(channel) => void load({ force: true, channel })}
            onUpgrade={(selection, release) => {
              if (canUpdateRunners) setBatch({ channel: selection.channel })
              else setConfirming({ which: 'current', selection, release })
            }}
          />
        )}
        {showHubUpdate && (
          <UpdateRow
            status={hub}
            label="Hub"
            error={hubError}
            loading={hubLoading}
            submitting={hubSubmitting}
            onRetry={() => void load({ hub: true, force: true })}
            onCheck={() => void load({ hub: true, force: true })}
            onChannel={(channel) => void load({ hub: true, force: true, channel })}
            onUpgrade={(selection, release) => setConfirming({ which: 'hub', selection, release })}
          />
        )}
      </Section>

      {batch && (
        <Suspense fallback={null}>
          <RunnerUpdateSheet
            initialRunners={runners}
            includeDisabled
            preferred={batch.channel ? { id: runnerId, channel: batch.channel } : undefined}
            onClose={() => {
              setBatch(undefined)
              if (showCurrent) void load()
            }}
          />
        </Suspense>
      )}
      {confirming && (
        <Sheet
          title={`升级 ${confirming.which === 'hub' ? 'Hub' : currentLabel}`}
          onClose={() => setConfirming(null)}
          closeLabel={submitting ? '关闭' : '取消'}
        >
          <div className="space-y-4 px-4 pt-2 pb-4">
            <p className="text-[13px] text-foreground/85">
              将安装{channelLabel(confirming.selection.channel)} {confirming.selection.commit.slice(0, 12)}。
              服务会重启，正在执行的任务会中断；失败会自动回到原版本。
            </p>
            <UpdateReleaseLink release={confirming.release} />
            <Button
              type="button"
              disabled={submitting}
              onClick={() => void confirm()}
              className="tap h-auto w-full py-3.5 text-[15px]"
            >
              {submitting ? '正在提交升级…' : '确认升级'}
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setConfirming(null)}
              className="tap h-auto w-full py-3.5 text-[15px]"
            >
              {submitting ? '关闭' : '取消'}
            </Button>
          </div>
        </Sheet>
      )}
    </>
  )
}

function UpdateRow({
  status,
  label,
  error,
  loading,
  submitting,
  onRetry,
  onCheck,
  onChannel,
  onUpgrade,
}: {
  status: UpdateStatus | null
  label: string
  error: string | null
  loading: boolean
  submitting: boolean
  onRetry: () => void
  onCheck: () => void
  onChannel: (channel: UpdateChannel) => void
  onUpgrade: (selection: UpdateSelection, release: UpdateReleaseInfo) => void
}) {
  const retry = error && (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className="min-h-10 px-2 text-primary"
      aria-label={`重试读取 ${label} 更新状态`}
      onClick={onRetry}
      disabled={loading}
    >
      {loading ? '重试中…' : '重试'}
    </Button>
  )
  if (!status) {
    return (
      <InfoRow
        label={label}
        value={error ? <span className="text-destructive">无法读取更新状态</span> : '加载中…'}
        action={retry}
      >
        {error ? <Detail label="错误信息">{error}</Detail> : <p>正在读取更新状态…</p>}
      </InfoRow>
    )
  }
  const job = status.job
  const running = jobRunning(job)
  const checking = (loading || status.checking) && !running
  const failed = job?.status === 'failed' || job?.status === 'rolled_back'
  const currentVersion = `${status.current.serverVersion} / ${status.current.webVersion ?? '—'}${status.current.commit ? ` · ${status.current.commit.slice(0, 12)}` : ''}`
  const release = status.latest
  const latest = release ? releaseLabel(release) : null
  const published = release?.createdAt ? formatDateTime(Date.parse(release.createdAt)) : ''
  const selection = releaseSelection(release)
  const errors = new Set<string>()
  if (status.feedError && !status.checking && status.feedError !== 'update_not_configured') {
    errors.add(errorLabel(status.feedError))
  }
  if (error) errors.add(error)
  if (failed && job?.error) errors.add(errorLabel(job.error))
  if (status.preparationError) errors.add(errorLabel(status.preparationError))

  let line: string
  if (submitting) line = '正在提交升级'
  else if (error) line = running ? '暂时无法读取升级进度' : '更新操作失败'
  else if (status.sharedInstall) line = '跟随 Hub 更新'
  else if (!status.supported) line = UPDATE_REASONS[status.reason ?? ''] ?? '不支持一键升级'
  else if (running) line = phaseLabel(job?.phase)
  else if (checking) line = '正在检查更新'
  else if (failed) line = job?.status === 'rolled_back' ? '已回滚' : '升级失败'
  else if (status.preparation === 'preparing') line = '正在后台准备更新'
  else if (status.preparation === 'retrying') line = '等待重试'
  else if (status.preparation === 'ready') line = '更新包已就绪'
  else if (status.latestFromCache && status.updateAvailable && latest) line = '可更新 · 缓存'
  else if (status.feedError === 'update_not_configured') line = '未配置更新源'
  else if (status.feedError) line = '无法检查更新'
  else if (status.updateAvailable && latest) line = '可更新'
  else line = '已是最新'

  return (
    <div>
      <InfoRow
        label={label}
        value={
          <span
            className={
              failed || error || (errors.size && !status.latestFromCache)
                ? 'text-destructive'
                : status.updateAvailable
                  ? 'text-primary'
                  : ''
            }
          >
            {line}
          </span>
        }
        action={
          retry ||
          (status.supported &&
            !status.sharedInstall &&
            (running || submitting || checking ? (
              <LoaderCircle
                aria-label={submitting ? '正在提交升级' : checking ? '正在检查更新' : '升级中'}
                className="size-4 shrink-0 animate-spin text-muted-foreground"
              />
            ) : status.updateAvailable && selection && release ? (
              <Hint content={`升级到 ${latest}`}>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  className="tap size-11 text-primary"
                  disabled={loading}
                  onClick={() => onUpgrade(selection, release)}
                  aria-label="升级"
                >
                  <ArrowUpCircle className="size-4" />
                </Button>
              </Hint>
            ) : status.feedError === 'update_not_configured' ? null : (
              <Hint content="检查更新">
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  className="tap size-11"
                  disabled={loading}
                  onClick={onCheck}
                  aria-label="检查更新"
                >
                  <RefreshCw className="size-4" />
                </Button>
              </Hint>
            )))
        }
      >
        <Detail label="当前版本">{currentVersion}</Detail>
        <Detail label="当前渠道">{channelLabel(status.current.channel)}</Detail>
        {status.supported && !status.sharedInstall && (
          <div className="flex items-center justify-between gap-3">
            <label className="text-[12px] text-muted-foreground" htmlFor={`update-channel-${label}`}>
              发布渠道
            </label>
            <select
              id={`update-channel-${label}`}
              className="max-w-[60%] rounded-lg border border-border bg-background px-2 py-1.5 text-[12px] text-foreground"
              disabled={loading || running || submitting}
              value={status.channel}
              onChange={(event) => onChannel(event.target.value as UpdateChannel)}
            >
              <option value="stable">正式版</option>
              <option value="latest">最新开发版</option>
            </select>
          </div>
        )}
        <Detail label="更新状态">{line}</Detail>
        {latest && (
          <Detail label={status.latestFromCache ? '缓存版本' : '可用版本'}>
            {latest}
            {published && (
              <div className="mt-1 text-xs text-muted-foreground tabular-nums">
                发布时间 <time dateTime={release?.createdAt ?? undefined}>{published}</time>
              </div>
            )}
          </Detail>
        )}
        {status.feedError === 'update_not_configured' && <p>请在执行机配置更新源。</p>}
        {errors.size > 0 && (
          <Detail label="错误信息">
            <ul className="space-y-1 text-xs text-destructive">
              {[...errors].map((message) => (
                <li key={message} className="whitespace-pre-wrap">
                  {message}
                </li>
              ))}
            </ul>
          </Detail>
        )}
        {status.logTail && (failed || running) && (
          <Detail label="升级日志">
            <pre className="max-h-40 overflow-auto rounded-lg bg-secondary px-3 py-2 text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
              {status.logTail}
            </pre>
          </Detail>
        )}
        {(!status.supported || status.preparationError === 'update_build_tools_missing') &&
          !status.sharedInstall &&
          status.manualCommand && (
            <div className="flex items-start gap-2 rounded-xl bg-secondary p-3">
              <code className="min-w-0 flex-1 break-all text-xs">{status.manualCommand}</code>
              <CopyButton getText={() => status.manualCommand ?? ''} label="复制更新命令" />
            </div>
          )}
      </InfoRow>
      {(status.updateAvailable || preparationPending(status)) && (
        <UpdateReleaseLink release={release} className="mx-4 mb-2 min-h-7" />
      )}
    </div>
  )
}
