import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UpdateChannel } from '@aiveos/protocol'
import type { Config } from '../config.js'
import { UpdateFeed } from './feed.js'

const directories: string[] = []

function config(overrides: Partial<Config['update']> = {}): Config {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-update-feed-'))
  directories.push(directory)
  return {
    installDir: directory,
    stateDir: directory,
    update: {
      enabled: true,
      source: 'https://github.com/example/aiveos',
      channel: 'stable',
      managerPath: fileURLToPath(import.meta.url),
      ttlMs: 60_000,
      ...overrides,
    },
  } as Config
}

afterEach(() => {
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true })
})

function manifest(channel: UpdateChannel = 'stable', overrides: Record<string, unknown> = {}) {
  return {
    format: 2,
    channel,
    tag: channel === 'latest' ? 'latest' : 'v0.1.32-0.1.58',
    serverVersion: '0.1.32',
    webVersion: '0.1.58',
    commit: 'ab'.repeat(6),
    dirty: false,
    artifacts: {
      app: { file: 'aiveos-app.tar.gz', sha256: 'a'.repeat(64), bytes: 1234 },
    },
    ...overrides,
  }
}

describe('UpdateFeed', () => {
  it('distinguishes a deferred prepare from a successful manager exit', async () => {
    const current = config()
    current.update.managerPath = path.join(current.installDir, 'manager.mjs')
    fs.writeFileSync(
      current.update.managerPath,
      "console.error('AiveOS manager: update_memory_pressure'); process.exitCode = 1",
    )
    const feed = new UpdateFeed(current, async () => manifest())
    const release = await feed.latest()
    await expect(feed.prepare(release.info)).rejects.toMatchObject({ code: 'update_memory_pressure' })
  })

  it('uses the manager to load the shared application for either channel', async () => {
    const check = vi.fn(async (channel: UpdateChannel) => manifest(channel))
    const feed = new UpdateFeed(config(), check)
    const release = await feed.latest()
    expect(release.info).toMatchObject({
      channel: 'stable',
      tag: 'v0.1.32-0.1.58',
      serverVersion: '0.1.32',
      artifact: { file: 'aiveos-app.tar.gz' },
    })
    await expect(feed.latest(true, 'latest')).resolves.toMatchObject({ info: { channel: 'latest', tag: 'latest' } })
    expect(check.mock.calls).toEqual([['stable'], ['latest']])
  })

  it('rejects dirty releases, invalid artifacts and incorrect channels', async () => {
    await expect(
      new UpdateFeed(config(), async () => manifest('stable', { dirty: true })).latest(),
    ).rejects.toMatchObject({ code: 'feed_dirty' })
    await expect(
      new UpdateFeed(config(), async () => manifest('stable', { artifacts: {} })).latest(),
    ).rejects.toMatchObject({ code: 'feed_invalid' })
    await expect(new UpdateFeed(config(), async () => manifest()).latest(true, 'latest')).rejects.toMatchObject({
      code: 'feed_invalid',
    })
  })

  it('caches and coalesces requests within each channel only', async () => {
    const check = vi.fn(async (channel: UpdateChannel) => manifest(channel))
    const feed = new UpdateFeed(config(), check)
    await Promise.all([feed.latest(), feed.latest()])
    await feed.latest()
    await feed.latest(false, 'latest')
    await feed.latest(true)
    expect(check.mock.calls).toEqual([['stable'], ['latest'], ['stable']])
  })

  it('retains the last validated release across a restart and isolates channels and update sources', async () => {
    const settings = config()
    const initial = new UpdateFeed(settings, async (channel) => manifest(channel))
    const saved = await initial.latest()
    const restarted = new UpdateFeed(settings, async (channel) => manifest(channel, { dirty: true }))

    await expect(restarted.latest(true)).rejects.toMatchObject({ code: 'feed_dirty' })
    expect(restarted.cached('stable')).toEqual(saved)
    expect(restarted.cached('latest')).toBeNull()
    fs.writeFileSync(path.join(settings.installDir, 'aiveos.env'), 'AIVEOS_UPDATE_SOURCE=https://mirror.example.test\n')
    expect(restarted.cached('stable')).toBeNull()
    expect(initial.cached('stable')).toBeNull()
  })

  it('requires the installed manager and configured source', async () => {
    const check = vi.fn(async () => manifest())
    for (const overrides of [{ enabled: false }, { source: undefined }, { managerPath: undefined }]) {
      const feed = new UpdateFeed(config(overrides), check)
      expect(feed.configured()).toBe(false)
      await expect(feed.latest()).rejects.toMatchObject({ code: 'update_not_configured' })
    }
    expect(check).not.toHaveBeenCalled()
  })
})
