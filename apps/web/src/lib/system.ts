import { useCallback } from 'react'
import { createStore, useStore } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import type {
  UpdateChannel,
  UpdateJob,
  UpdatePhase,
  UpdateReleaseInfo,
  UpdateSelection,
  UpdateStatus,
} from '@aiveos/protocol'
import { getRunnerApi } from './api'
import { scopeFromPath } from './runner'
import { useRunnerId } from './runnerScope'
import { registerLogoutCleanup } from './runtime'

const PHASE_LABELS: Record<UpdatePhase, string> = {
  queued: '准备中',
  downloading: '下载中',
  verifying: '校验中',
  extracting: '解压中',
  installing: '安装依赖（较慢）',
  building: '构建中',
  restarting: '正在重启',
  healthcheck: '健康检查',
  done: '完成',
  rolling_back: '回滚中',
  rolled_back: '已回滚',
  failed: '失败',
}

const ERROR_LABELS: Record<string, string> = {
  update_running: '已有升级正在进行',
  update_not_supported: '当前部署方式不支持一键升级',
  update_via_hub: '该执行机随 Hub 一起升级',
  update_not_available: '已经是最新版本',
  update_not_configured: '还没有配置更新源',
  update_invalid_channel: '请选择有效的发布渠道',
  update_invalid_target: '升级目标无效，请重新检查更新',
  update_target_changed: '发布版本已变化，请重新检查并确认升级',
  update_not_prepared: '更新包仍在准备，请稍后重试',
  update_prepare_failed: '后台准备更新失败，将自动重试',
  update_build_tools_missing: '准备更新需要本机编译工具，可通过命令行完成升级',
  feed_unavailable: '连接更新源失败，请检查网络',
  feed_unreachable: '连接更新源失败，请检查网络',
  feed_timeout: '连接更新源超时',
  feed_unauthorized: '更新源鉴权失败',
  feed_invalid: '更新包信息无效',
  feed_dirty: '发布包标记为 dirty，不能安装',
  update_dirty_release: '发布包无效，不能安装',
  update_start_failed: '启动升级失败',
  origin_not_allowed: '请求来源不被允许',
  runner_offline: 'Runner 已离线',
  runner_busy: 'Runner 正在处理任务，未开始更新',
  unknown_runner: 'Runner 已移除',
  update_not_started: '升级没有启动成功',
  update_lost: '升级进程中断',
  update_timeout: '升级超时',
  update_failed: '升级失败，已回到原版本',
  update_checksum_mismatch: '更新包校验失败',
  update_size_mismatch: '更新包大小不符',
  update_archive_unsafe_path: '更新包路径不安全',
  rollback_failed: '升级失败，且回滚未成功',
  no_previous_release: '升级失败，没有可回滚的版本',
}

export function phaseLabel(phase: UpdatePhase | undefined): string {
  return phase ? PHASE_LABELS[phase] : '准备中'
}

export function errorLabel(error: unknown): string {
  if (typeof error === 'string') return ERROR_LABELS[error] ?? error
  const code = (error as { code?: unknown })?.code
  if (typeof code === 'string' && ERROR_LABELS[code]) return ERROR_LABELS[code]
  return (error as Error)?.message || '升级失败'
}

export function jobRunning(job: UpdateJob | null | undefined): boolean {
  return job?.status === 'queued' || job?.status === 'running'
}

export function preparationPending(status: UpdateStatus | null | undefined): boolean {
  return status?.preparation === 'preparing' || status?.preparation === 'retrying'
}

export function channelLabel(channel: UpdateChannel): string {
  return channel === 'latest' ? '最新开发版' : '正式版'
}

export function releaseLabel(
  info: Pick<UpdateReleaseInfo, 'channel' | 'serverVersion' | 'webVersion' | 'commit'>,
): string {
  return `${channelLabel(info.channel)} ${info.serverVersion} / ${info.webVersion}${info.commit ? ` · ${info.commit.slice(0, 12)}` : ''}`
}

export function releaseSelection(info: UpdateReleaseInfo | null | undefined): UpdateSelection | null {
  return info?.commit ? { channel: info.channel, commit: info.commit, tag: info.tag } : null
}

interface UpdateQuery {
  force?: boolean
  channel?: UpdateChannel
}

interface UpdateLoadOptions extends UpdateQuery {
  reload?: boolean
}

interface UpdateState {
  status: UpdateStatus | null
  loading: boolean
  error: string | null
  submitting: Promise<void> | null
  submissionError: string | null
  load: (options?: UpdateLoadOptions) => Promise<void>
  start: (selection: UpdateSelection, reload?: boolean, initialStatus?: UpdateStatus) => Promise<void>
}

function createUpdateStore(scope: string, hub = false) {
  const api = getRunnerApi(scope)
  const read = hub ? api.hubSystemUpdate : api.systemUpdate
  const check = hub ? api.hubCheckSystemUpdate : api.checkSystemUpdate
  const initiate = hub ? api.hubStartSystemUpdate : api.startSystemUpdate
  let request = 0
  let activeChannel: UpdateChannel | undefined
  let pending = false

  return createStore<UpdateState>((set, get) => ({
    status: null,
    loading: false,
    error: null,
    submitting: null,
    submissionError: null,

    load: async ({ force = false, channel, reload = true } = {}) => {
      if (!force && !channel && pending) return
      const generation = ++request
      pending = true
      if (channel) activeChannel = channel
      const selected = activeChannel
      set({ loading: true, ...(force ? { submissionError: null } : {}) })
      try {
        const status = await (force ? check(selected) : read(selected))
        if (generation !== request) return
        const previous = get().status
        const upgraded =
          previous &&
          status.job?.status === 'succeeded' &&
          (previous.current.commit !== status.current.commit ||
            (previous.job?.id === status.job.id && jobRunning(previous.job)))
        if (status.current.channel === selected) activeChannel = undefined
        set({ status, error: null, loading: false, ...(jobRunning(status.job) ? { submissionError: null } : {}) })
        // A Runner-only update in the unified workspace leaves the Hub's web build intact.
        if (upgraded && (hub || (reload && scope === scopeFromPath(window.location.pathname)))) window.location.reload()
      } catch (error) {
        if (generation !== request) return
        set({ error: errorLabel(error), loading: false })
      } finally {
        if (generation === request) pending = false
      }
    },

    start: (selection, reload = true, initialStatus) => {
      const inFlight = get().submitting
      if (inFlight) return inFlight
      // Keep the POST alive when its confirmation window is dismissed.
      const submission = initiate(selection)
        .then(({ job }) => {
          request++
          // The service may restart before another status request finishes.
          // Keep the accepted job immediately so polling resumes after reconnect.
          const status = initialStatus ?? get().status
          const next = status ? { ...status, channel: selection.channel, job, updateAvailable: false } : null
          set({ status: next, error: null })
          if (!initialStatus) void get().load({ channel: selection.channel, reload })
          else pending = false
        })
        .catch((error) => {
          set({ submissionError: errorLabel(error) })
          throw error
        })
        .finally(() => set({ submitting: null, loading: pending }))
      set({ submitting: submission, submissionError: null })
      return submission
    },
  }))
}

const hubUpdateStore = createUpdateStore('', true)
const runnerUpdateStores = new Map<string, ReturnType<typeof createUpdateStore>>()

export function runnerUpdateStore(scope: string) {
  let store = runnerUpdateStores.get(scope)
  if (!store) {
    store = createUpdateStore(scope)
    runnerUpdateStores.set(scope, store)
  }
  return store
}

export function clearSystemStores() {
  hubUpdateStore.setState({
    status: null,
    loading: false,
    error: null,
    submitting: null,
    submissionError: null,
  })
  runnerUpdateStores.clear()
}

registerLogoutCleanup(clearSystemStores)

export function useSystemUpdateBadgeStore({ reloadRunner = true }: { reloadRunner?: boolean } = {}) {
  const scope = useRunnerId()
  const runnerStore = runnerUpdateStore(scope)
  const current = useStore(runnerStore, (state) => state.status)
  const currentSubmitting = useStore(runnerStore, (state) => Boolean(state.submitting))
  const hub = useStore(hubUpdateStore, (state) => state.status)
  const hubSubmitting = useStore(hubUpdateStore, (state) => Boolean(state.submitting))
  const load = useCallback(
    ({ hub = false, ...options }: UpdateQuery & { hub?: boolean } = {}) =>
      hub ? hubUpdateStore.getState().load(options) : runnerStore.getState().load({ ...options, reload: reloadRunner }),
    [runnerStore, reloadRunner],
  )
  return { current, hub, currentSubmitting, hubSubmitting, load }
}

export function useSystemStore({ reloadRunner = true }: { reloadRunner?: boolean } = {}) {
  const scope = useRunnerId()
  const runnerStore = runnerUpdateStore(scope)
  const runner = useStore(
    runnerStore,
    useShallow((state) => ({
      status: state.status,
      loading: state.loading,
      submitting: Boolean(state.submitting),
      error: state.submissionError ?? state.error,
      load: state.load,
      start: state.start,
    })),
  )
  const hub = useStore(
    hubUpdateStore,
    useShallow((state) => ({
      status: state.status,
      loading: state.loading,
      submitting: Boolean(state.submitting),
      error: state.submissionError ?? state.error,
      load: state.load,
      start: state.start,
    })),
  )
  const { load: loadRunner, start: startRunner } = runner
  const { load: loadHub, start: startHub } = hub
  const load = useCallback(
    ({ hub = false, ...options }: UpdateQuery & { hub?: boolean } = {}) =>
      hub ? loadHub(options) : loadRunner({ ...options, reload: reloadRunner }),
    [loadHub, loadRunner, reloadRunner],
  )
  const start = useCallback(
    (hub: boolean, selection: UpdateSelection) => (hub ? startHub(selection) : startRunner(selection, reloadRunner)),
    [startHub, startRunner, reloadRunner],
  )
  return {
    current: runner.status,
    hub: hub.status,
    currentLoading: runner.loading,
    hubLoading: hub.loading,
    currentSubmitting: runner.submitting,
    hubSubmitting: hub.submitting,
    currentError: runner.error,
    hubError: hub.error,
    load,
    start,
  }
}
