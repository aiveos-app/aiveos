import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Config } from '../config.js'
import { UpdateFeed } from './feed.js'
import { requestPath, readJob } from './job.js'
import { createUpdateService } from './updateService.js'

const dirs: string[] = []
const commit = 'ab'.repeat(6)
const target = { channel: 'latest' as const, commit, tag: 'latest' }

function fixture(hasActiveTasks?: () => boolean) {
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
  const feed = new UpdateFeed(config, async (channel) => ({
    format: 2,
    channel,
    tag: channel === 'latest' ? 'latest' : 'v0.2.0',
    dirty: false,
    serverVersion: '0.2.0',
    webVersion: '0.2.0',
    commit,
    artifacts: { app: { file: 'app.tar.gz', sha256: 'a'.repeat(64), bytes: 12 } },
  }))
  const pm2 = vi.fn(async () => ({ code: 0, stdout: '', stderr: '' }))
  const service = createUpdateService(config, {
    buildVersion: '0.1.0',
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
  return { service, pm2, dir, managerPath }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('web upgrade manager integration', () => {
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
