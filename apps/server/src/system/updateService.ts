import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type {
  UpdateChannel,
  UpdateCurrentInfo,
  UpdateJob,
  UpdateReleaseInfo,
  UpdateSelection,
  UpdateStatus,
  UpdateTargetInfo,
} from '@aiveos/protocol'
import { build } from '../buildInfo.js'
import type { Config } from '../config.js'
import { FeedError, UpdateFeed, type FeedRelease } from './feed.js'
import { deploymentInfo, readEnvFile, type DeploymentInfo } from './manager.js'
import {
  installLocked,
  isTerminal,
  jobPath,
  logPath,
  newJob,
  patchJob,
  readJob,
  readLogTail,
  reconcileJob,
  requestPath,
  writeJob,
} from './job.js'
import { runPm2 } from './pm2.js'
import { cachedUpdateAvailable, readWebVersion, updateAvailable } from './version.js'

const STATUS_FEED_TIMEOUT_MS = 8_000

async function previewRelease(feed: UpdateFeed, force: boolean, channel: UpdateChannel): Promise<FeedRelease | null> {
  let timeout: ReturnType<typeof setTimeout> | undefined
  // Give the response a shorter deadline than the shared manager check, which
  // can still finish and refresh the cache for the next status request.
  try {
    return await Promise.race([
      feed.latest(force, channel),
      new Promise<null>((resolve) => {
        timeout = setTimeout(() => resolve(null), STATUS_FEED_TIMEOUT_MS)
      }),
    ])
  } finally {
    clearTimeout(timeout)
  }
}

export class UpdateError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(code)
    this.name = 'UpdateError'
  }
}

export interface UpdateService {
  status(force?: boolean, channel?: UpdateChannel): Promise<UpdateStatus>
  start(selection?: UpdateSelection): Promise<UpdateJob>
}

export interface UpdateServiceOptions {
  buildVersion?: string
  deployment?: DeploymentInfo
  feed?: UpdateFeed
  runPm2?: typeof runPm2
  hasActiveTasks?: () => boolean
}

export function createUpdateService(config: Config, options: UpdateServiceOptions = {}): UpdateService {
  const buildVersion = options.buildVersion ?? build.version
  const deployment = options.deployment ?? deploymentInfo(config, build)
  const feed = options.feed ?? new UpdateFeed(config)
  const pm2 = options.runPm2 ?? runPm2
  let starting = false

  const installedChannel = (): UpdateChannel => {
    const channel = readEnvFile(path.join(config.installDir, 'aiveos.env')).AIVEOS_UPDATE_CHANNEL
    return channel === 'stable' || channel === 'latest' ? channel : config.update.channel
  }

  const currentInfo = (): UpdateCurrentInfo => ({
    serverVersion: buildVersion,
    webVersion: readWebVersion(config.releaseDir),
    commit: build.commit,
    dirty: build.dirty,
    channel: installedChannel(),
  })

  const updaterName = (): string | null => (deployment.pm2Name ? `${deployment.pm2Name}-updater` : null)

  function getJob(): UpdateJob | null {
    return reconcileJob(readJob(config.stateDir))
  }

  async function status(force = false, selectedChannel?: UpdateChannel): Promise<UpdateStatus> {
    const job = getJob()
    const current = currentInfo()
    const channel = selectedChannel ?? (!job || isTerminal(job.status) ? current.channel : job.target.channel)
    let latest: UpdateReleaseInfo | null = null
    let feedError: string | null = null
    let latestFromCache = false
    let available = false
    let checking = false

    // Polling an active job must not wait for another network request.
    if (deployment.supported && (!job || isTerminal(job.status))) {
      if (!feed.configured()) {
        feedError = 'update_not_configured'
      } else {
        try {
          const result = await previewRelease(feed, force, channel)
          if (result) {
            latest = result.info
            available = updateAvailable(current, latest)
          } else {
            checking = true
            // Older Web builds read feedError to avoid treating a pending check as up to date.
            feedError = 'feed_timeout'
          }
        } catch (error) {
          feedError = error instanceof FeedError ? error.code : 'feed_unreachable'
        }
        if (feedError) {
          const cached = feed.cached(channel)?.info
          if (cached && cachedUpdateAvailable(current, cached)) {
            latest = cached
            latestFromCache = true
            available = true
          }
        }
      }
    }

    return {
      scope: deployment.scope,
      role: deployment.role,
      sharedInstall: deployment.sharedInstall,
      supported: deployment.supported,
      manager: deployment.manager,
      reason: deployment.reason,
      manualCommand: deployment.manualCommand,
      current,
      channel,
      latest,
      ...(latestFromCache ? { latestFromCache: true } : {}),
      updateAvailable: available,
      checking,
      feedError,
      job,
      logTail: readLogTail(config.stateDir),
      activeTasks: options.hasActiveTasks?.(),
    }
  }

  async function start(selection?: UpdateSelection): Promise<UpdateJob> {
    if (starting) throw new UpdateError('update_running', 409)
    starting = true
    let createdJobId: string | undefined
    try {
      if (!deployment.supported) {
        throw new UpdateError(deployment.reason === 'update_via_hub' ? 'update_via_hub' : 'update_not_supported', 409)
      }
      const previous = getJob()
      if (previous && !isTerminal(previous.status)) throw new UpdateError('update_running', 409)
      if (!feed.configured()) throw new UpdateError('update_not_configured', 503)
      const current = currentInfo()
      const channel = selection?.channel ?? current.channel

      let release: FeedRelease
      try {
        release = await feed.latest(true, channel)
      } catch (error) {
        const code = error instanceof FeedError ? error.code : 'feed_unreachable'
        if (code === 'feed_dirty') throw new UpdateError('update_dirty_release', 409)
        throw new UpdateError('feed_unavailable', 503)
      }
      if (selection && (selection.commit !== release.info.commit || selection.tag !== release.info.tag)) {
        throw new UpdateError('update_target_changed', 409)
      }
      if (!updateAvailable(current, release.info)) throw new UpdateError('update_not_available', 409)

      const name = updaterName()
      const script = config.update.managerPath
      if (!name || !script || !fs.existsSync(script)) throw new UpdateError('update_not_supported', 409)

      // A CLI update may have acquired the installation during the feed check.
      const active = getJob()
      if (installLocked(config.installDir) || (active && !isTerminal(active.status))) {
        throw new UpdateError('update_running', 409)
      }
      if (selection?.requireIdle && options.hasActiveTasks?.() !== false) {
        throw new UpdateError('runner_busy', 409)
      }

      const id = crypto.randomUUID()
      const target: UpdateTargetInfo = {
        serverVersion: release.info.serverVersion,
        webVersion: release.info.webVersion,
        commit: release.info.commit,
        channel,
        tag: release.info.tag,
        file: release.info.artifact.file,
        sha256: release.info.artifact.sha256,
        bytes: release.info.artifact.bytes,
      }
      const job = newJob({ id, scope: deployment.scope, role: deployment.role, target, current })
      // Record the job before launching the manager so the UI can track it.
      writeJob(config.stateDir, job)
      createdJobId = id

      const requestFile = requestPath(config.stateDir)
      writeJsonAtomic(requestFile, {
        format: 2,
        id,
        channel,
        installDir: config.installDir,
        stateDir: config.stateDir,
        jobFile: jobPath(config.stateDir),
        logFile: logPath(config.stateDir),
        role: deployment.role,
        pm2Name: deployment.pm2Name,
        updaterName: name,
        target,
        current,
      })

      await pm2(['delete', name]).catch(() => undefined)
      const result = await pm2([
        'start',
        script,
        '--name',
        name,
        '--no-autorestart',
        '--interpreter',
        process.execPath,
        '--',
        'update',
        `--target=${config.installDir}`,
        `--request-file=${requestFile}`,
      ])
      if (result.code !== 0) throw new UpdateError('update_start_failed', 500)
      return job
    } catch (error) {
      // A rejected request, including a duplicate click, has no right to
      // change a job belonging to another request.
      if (createdJobId) {
        const job = readJob(config.stateDir)
        if (job?.id === createdJobId && job.status === 'queued') {
          try {
            fs.rmSync(requestPath(config.stateDir), { force: true })
          } catch {
            // The manager might already have consumed it.
          }
          patchJob(config.stateDir, createdJobId, {
            status: 'failed',
            phase: 'failed',
            error: error instanceof UpdateError ? error.code : 'update_start_failed',
          })
        }
      }
      throw error
    } finally {
      starting = false
    }
  }

  return { status, start }
}

function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  fs.renameSync(temporary, file)
  if (process.platform !== 'win32') fs.chmodSync(file, 0o600)
}
