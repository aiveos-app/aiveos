import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Config } from '../config.js'
import { FeedError, UpdateFeed } from './feed.js'
import { requestPath, readJob } from './job.js'
import { createUpdateService } from './updateService.js'

const dirs: string[] = []
const commit = 'ab'.repeat(6)
const target = { channel: 'latest' as const, commit, tag: 'latest' }

function fixture(hasActiveTasks?: () => boolean, buildVersion = '0.1.0', preparationSupported = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-update-service-'))
  dirs.push(dir)
  const managerPath = path.join(dir, 'manager', 'manager.mjs')
  fs.mkdirSync(path.dirname(managerPath), { recursive: true })
  fs.writeFileSync(managerPath, '')
  const config = {
    installDir: dir,
    releaseDir: dir,
    stateDir: dir,
    update: {
      enabled: true,
      source: 'https://github.com/example/aiveos',
      channel: 'stable',
      managerPath,
      ttlMs: 60_000,
    },
  } as Config
  const check = vi.fn<NonNullable<ConstructorParameters<typeof UpdateFeed>[1]>>(async (channel) => ({
    format: 2,
    channel,
    repository: 'example/aiveos',
    tag: channel === 'latest' ? 'latest' : 'v0.2.0',
    dirty: false,
    serverVersion: '0.2.0',
    webVersion: '0.2.0',
    commit,
    preparationSupported,
    artifacts: { app: { file: 'app.tar.gz', sha256: 'a'.repeat(64), bytes: 12 } },
  }))
  const feed = new UpdateFeed(config, check)
  const pm2 = vi.fn(async () => ({ code: 0, stdout: '', stderr: '' }))
  const service = createUpdateService(config, {
    buildVersion,
    deployment: {
      scope: 'runner',
      role: 'runner',
      manager: 'pm2',
      pm2Name: 'runner-demo',
      supported: true,
      sharedInstall: false,
      reason: null,
      manualCommand: null,
    },
    feed,
    runPm2: pm2,
    hasActiveTasks,
  })
  return { service, pm2, dir, managerPath, check, feed }
}

afterEach(() => {
  vi.useRealTimers()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('web upgrade manager integration', () => {
  it('links to the release page for both stable and rolling latest channels', async () => {
    const { service } = fixture()
    await expect(service.status(true, 'stable')).resolves.toMatchObject({
      latest: { tag: 'v0.2.0', detailsUrl: 'https://github.com/example/aiveos/releases/tag/v0.2.0' },
    })
    await expect(service.status(true, 'latest')).resolves.toMatchObject({
      latest: { ...target, detailsUrl: 'https://github.com/example/aiveos/releases/tag/latest' },
    })
  })

  it('prepares the installed channel without a browser and starts from the verified local release', async () => {
    vi.useFakeTimers()
    const { service, check, feed, pm2, dir } = fixture(undefined, '0.1.0', true)
    let finishPreparation!: () => void
    const prepare = vi.spyOn(feed, 'prepare').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishPreparation = resolve
        }),
    )
    const stop = service.startBackgroundChecks()
    await vi.advanceTimersByTimeAsync(15_000)
    stop()
    expect(check).toHaveBeenCalledExactlyOnceWith('stable')
    expect(prepare).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ channel: 'stable', commit }))
    await expect(service.status()).resolves.toMatchObject({
      preparation: 'preparing',
      updateAvailable: false,
      job: null,
    })
    await expect(service.start()).rejects.toMatchObject({ code: 'update_not_prepared' })
    expect(pm2).not.toHaveBeenCalled()
    expect(readJob(dir)).toBeNull()

    const base = 'b'.repeat(64)
    const manifest = await check.mock.results[0]?.value
    fs.writeFileSync(path.join(dir, 'active-release.json'), JSON.stringify({ appSha256: base }))
    fs.writeFileSync(
      path.join(dir, 'update-prepared-stable.json'),
      JSON.stringify({
        format: 1,
        source: 'https://github.com/example/aiveos',
        publicKey: '',
        base,
        runtime: `${process.platform}:${process.arch}:${process.versions.node}`,
        raw: Buffer.from(JSON.stringify(manifest)).toString('base64'),
      }),
    )
    finishPreparation()
    await vi.advanceTimersByTimeAsync(0)
    check.mockRejectedValue(new FeedError('feed_unreachable', 'offline'))
    await expect(service.status()).resolves.toMatchObject({ preparation: 'ready', updateAvailable: true })
    expect(check).toHaveBeenCalledTimes(1)
    await expect(service.status(true)).resolves.toMatchObject({
      preparation: 'ready',
      updateAvailable: true,
      feedError: null,
      latest: { detailsUrl: 'https://github.com/example/aiveos/releases/tag/v0.2.0' },
    })
    await expect(service.start({ channel: 'stable', commit, tag: 'v0.2.0' })).resolves.toMatchObject({
      target: { channel: 'stable', commit },
    })
    expect(check).toHaveBeenCalledTimes(2)
    expect(JSON.parse(fs.readFileSync(requestPath(dir), 'utf8'))).toMatchObject({ prepared: true })
  })

  it('backs off after memory pressure, including forced refreshes, without allowing a partial switch', async () => {
    vi.useFakeTimers()
    const { service, feed, pm2, dir } = fixture(undefined, '0.1.0', true)
    const prepare = vi
      .spyOn(feed, 'prepare')
      .mockRejectedValueOnce(new FeedError('update_memory_pressure', 'deferred'))
      .mockResolvedValue(undefined)
    await service.status()
    await vi.advanceTimersByTimeAsync(15 * 60_000 - 1)
    await expect(service.status(true)).resolves.toMatchObject({
      preparation: 'retrying',
      preparationError: 'update_prepare_failed',
      updateAvailable: false,
    })
    await expect(service.start()).rejects.toMatchObject({ code: 'update_not_prepared' })
    expect(prepare).toHaveBeenCalledTimes(1)
    expect(pm2).not.toHaveBeenCalled()
    expect(readJob(dir)).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    await expect(service.status()).resolves.toMatchObject({ preparation: 'preparing', updateAvailable: false })
    expect(prepare).toHaveBeenCalledTimes(2)
  })

  it('retries failed background preparation without overlapping attempts or offering an incomplete update', async () => {
    vi.useFakeTimers()
    const { service, feed } = fixture(undefined, '0.1.0', true)
    const prepare = vi
      .spyOn(feed, 'prepare')
      .mockRejectedValueOnce(new FeedError('update_prepare_failed', 'offline'))
      .mockResolvedValue(undefined)
    await service.status()
    await vi.advanceTimersByTimeAsync(0)
    await expect(service.status()).resolves.toMatchObject({ preparation: 'retrying', updateAvailable: false })
    expect(prepare).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(60_000)
    await expect(service.status()).resolves.toMatchObject({ preparation: 'preparing', updateAvailable: false })
    expect(prepare).toHaveBeenCalledTimes(2)
  })

  it('returns a newer cached release on timeout and caches a successful late response', async () => {
    vi.useFakeTimers()
    const { service, check } = fixture()
    const online = await service.status(true, 'latest')
    expect(online.latest).toMatchObject(target)

    const nextCommit = 'cd'.repeat(6)
    check.mockImplementationOnce(
      async () =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({
                format: 2,
                channel: 'latest',
                tag: 'latest',
                dirty: false,
                serverVersion: '0.3.0',
                webVersion: '0.2.0',
                commit: nextCommit,
                artifacts: { app: { file: 'app.tar.gz', sha256: 'a'.repeat(64), bytes: 12 } },
              }),
            9_000,
          ),
        ),
    )
    const slow = service.status(true, 'latest')
    await vi.advanceTimersByTimeAsync(8_000)
    await expect(slow).resolves.toMatchObject({
      latest: target,
      updateAvailable: true,
      latestFromCache: true,
      checking: true,
      feedError: 'feed_timeout',
    })
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(service.status(false, 'latest')).resolves.toMatchObject({
      latest: { commit: nextCommit },
      checking: false,
      feedError: null,
    })
    expect(check).toHaveBeenCalledTimes(2)
    check.mockRejectedValue(new FeedError('feed_unreachable', 'offline'))
    await expect(service.status(true, 'latest')).resolves.toMatchObject({
      latest: { commit: nextCommit, serverVersion: '0.3.0' },
      updateAvailable: true,
      latestFromCache: true,
      feedError: 'feed_unreachable',
    })
    await expect(service.start(target)).rejects.toMatchObject({ code: 'feed_unavailable' })
  })

  it('reports a late failure on the next poll and allows an explicit retry', async () => {
    vi.useFakeTimers()
    const { service, check } = fixture()
    check.mockImplementationOnce(
      () => new Promise((_, reject) => setTimeout(() => reject(new FeedError('feed_unreachable', 'offline')), 9_000)),
    )
    const slow = service.status(true, 'latest')
    await vi.advanceTimersByTimeAsync(8_000)
    await expect(slow).resolves.toMatchObject({ checking: true, latest: null })
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(service.status(false, 'latest')).resolves.toMatchObject({
      checking: false,
      latest: null,
      feedError: 'feed_unreachable',
    })
    expect(check).toHaveBeenCalledOnce()
    await expect(service.status(true, 'latest')).resolves.toMatchObject({
      checking: false,
      latest: target,
      feedError: null,
    })
    expect(check).toHaveBeenCalledTimes(2)
  })

  it.each(['0.2.0', '0.3.0'])('hides cached releases when the installed server is already %s', async (version) => {
    const { service, check, dir } = fixture(undefined, version)
    const web = path.join(dir, 'apps', 'web')
    fs.mkdirSync(web, { recursive: true })
    fs.writeFileSync(path.join(web, 'package.json'), JSON.stringify({ version: '0.2.0' }))
    await service.status(true, 'latest')
    check.mockRejectedValue(new FeedError('feed_unreachable', 'offline'))
    await expect(service.status(true, 'latest')).resolves.toMatchObject({
      latest: null,
      updateAvailable: false,
      feedError: 'feed_unreachable',
    })
  })

  it('previews a channel without modifying the installation and pins the confirmed release', async () => {
    const { service, pm2, dir, managerPath } = fixture()
    const status = await service.status(true, 'latest')
    expect(status).toMatchObject({
      channel: 'latest',
      current: { channel: 'stable' },
      latest: target,
      updateAvailable: true,
    })
    expect(fs.existsSync(path.join(dir, 'aiveos.env'))).toBe(false)
    const job = await service.start(target)
    expect(job.target).toMatchObject(target)
    expect(pm2).toHaveBeenLastCalledWith([
      'start',
      managerPath,
      '--name',
      'runner-demo-updater',
      '--no-autorestart',
      '--interpreter',
      process.execPath,
      '--',
      'update',
      `--target=${dir}`,
      `--request-file=${requestPath(dir)}`,
    ])
    const request = JSON.parse(fs.readFileSync(requestPath(dir), 'utf8'))
    expect(request).toMatchObject({ format: 2, id: job.id, channel: 'latest', role: 'runner', target })
    expect(readJob(dir)?.id).toBe(job.id)
  })

  it('rejects stale confirmation targets without launching a worker', async () => {
    const { service, pm2, dir } = fixture()
    await expect(service.start({ ...target, commit: 'cd'.repeat(6) })).rejects.toMatchObject({
      code: 'update_target_changed',
    })
    expect(pm2).not.toHaveBeenCalled()
    expect(readJob(dir)).toBeNull()
  })

  it('rechecks Runner activity when starting an idle-only update and accepts an explicit update of a busy Runner', async () => {
    let busy = false
    const { service, pm2, dir } = fixture(() => busy)
    await expect(service.status()).resolves.toMatchObject({ activeTasks: false })
    busy = true
    await expect(service.start({ ...target, requireIdle: true })).rejects.toMatchObject({ code: 'runner_busy' })
    expect(pm2).not.toHaveBeenCalled()
    expect(readJob(dir)).toBeNull()
    await expect(service.status()).resolves.toMatchObject({ activeTasks: true })
    await expect(service.start(target)).resolves.toMatchObject({ status: 'queued' })
  })

  it('does not corrupt an existing queued job when the upgrade button is clicked twice', async () => {
    const { service, pm2, dir } = fixture()
    const job = await service.start(target)
    await expect(service.start(target)).rejects.toMatchObject({ code: 'update_running' })
    expect(readJob(dir)).toMatchObject({ id: job.id, status: 'queued' })
    expect(fs.existsSync(requestPath(dir))).toBe(true)
    expect(pm2).toHaveBeenCalledTimes(2)
    const status = await service.status()
    expect(status).toMatchObject({ channel: 'latest', job: { id: job.id }, updateAvailable: false })
  })

  it('rejects web updates while the CLI manager holds the installation lock', async () => {
    const { service, pm2, dir } = fixture()
    fs.writeFileSync(path.join(dir, 'install.lock'), JSON.stringify({ pid: process.pid }))
    await expect(service.start(target)).rejects.toMatchObject({ code: 'update_running' })
    expect(pm2).not.toHaveBeenCalled()
    expect(readJob(dir)).toBeNull()
  })
})
