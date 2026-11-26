import { execFile } from 'node:child_process'
import fs from 'node:fs'
import { promisify } from 'node:util'
import type { UpdateChannel, UpdateReleaseInfo } from '@aiveos/protocol'
import type { Config } from '../config.js'

const execFileAsync = promisify(execFile)
const VERSION_RE = /^\d+\.\d+\.\d+$/
const COMMIT_RE = /^[a-f0-9]{12,40}$/
const SHA_RE = /^[a-f0-9]{64}$/
const FILE_RE = /^[A-Za-z0-9._-]+$/

export class FeedError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'FeedError'
  }
}

export interface FeedRelease {
  info: UpdateReleaseInfo
}

type ManagerCheck = (channel: UpdateChannel) => Promise<unknown>

async function managerCheck(config: Config, channel: UpdateChannel): Promise<unknown> {
  const script = config.update.managerPath
  if (!script) throw new FeedError('update_not_configured', 'upgrade manager is missing')
  try {
    const result = await execFileAsync(
      process.execPath,
      [script, 'check', `--target=${config.installDir}`, `--channel=${channel}`],
      { cwd: config.installDir, timeout: 100_000, windowsHide: true, maxBuffer: 256 * 1024 },
    )
    return JSON.parse(result.stdout)
  } catch (error) {
    const message = (error as Error).message
    if (/feed_dirty|dirty release|dirty manifest/i.test(message)) throw new FeedError('feed_dirty', 'dirty release')
    if (/signature|manifest|checksum/i.test(message)) throw new FeedError('feed_invalid', 'invalid release manifest')
    throw new FeedError('feed_unreachable', 'update manager could not check the release')
  }
}

/** The manager authenticates the manifest against the configured release source.
 * The server consumes only checked release metadata and never accepts a download
 * location from the browser. Cache entries are independent for each channel.
 */
export class UpdateFeed {
  #cache = new Map<UpdateChannel, { at: number; release: FeedRelease }>()
  #inflight = new Map<UpdateChannel, Promise<FeedRelease>>()
  readonly #check: ManagerCheck

  constructor(
    private readonly config: Config,
    check?: ManagerCheck,
  ) {
    this.#check = check ?? ((channel) => managerCheck(config, channel))
  }

  configured(): boolean {
    const { enabled, source, managerPath } = this.config.update
    return enabled && Boolean(source && managerPath && fs.existsSync(managerPath))
  }

  async latest(force = false, channel = this.config.update.channel): Promise<FeedRelease> {
    if (!this.configured()) throw new FeedError('update_not_configured', 'update feed is not configured')
    const cached = this.#cache.get(channel)
    if (!force && cached && Date.now() - cached.at < this.config.update.ttlMs) return cached.release
    const pending = this.#inflight.get(channel)
    if (pending) return pending
    const request = this.#check(channel)
      .then((raw) => {
        const release = parseRelease(raw, channel)
        this.#cache.set(channel, { at: Date.now(), release })
        return release
      })
      .finally(() => this.#inflight.delete(channel))
    this.#inflight.set(channel, request)
    return request
  }
}

function parseRelease(raw: unknown, channel: UpdateChannel): FeedRelease {
  const manifest = raw as {
    format?: unknown
    channel?: unknown
    tag?: unknown
    dirty?: unknown
    serverVersion?: unknown
    webVersion?: unknown
    commit?: unknown
    generatedAt?: unknown
    artifacts?: { app?: { file?: unknown; sha256?: unknown; bytes?: unknown } }
  } | null
  if (
    !manifest ||
    manifest.format !== 2 ||
    manifest.channel !== channel ||
    typeof manifest.tag !== 'string' ||
    !FILE_RE.test(manifest.tag) ||
    (channel === 'latest' ? manifest.tag !== 'latest' : manifest.tag === 'latest')
  ) {
    throw new FeedError('feed_invalid', 'unsupported release manifest')
  }
  if (manifest.dirty !== false) throw new FeedError('feed_dirty', 'the published release is marked dirty')
  if (
    typeof manifest.serverVersion !== 'string' ||
    !VERSION_RE.test(manifest.serverVersion) ||
    typeof manifest.webVersion !== 'string' ||
    !VERSION_RE.test(manifest.webVersion) ||
    typeof manifest.commit !== 'string' ||
    !COMMIT_RE.test(manifest.commit)
  ) {
    throw new FeedError('feed_invalid', 'invalid release version or commit')
  }
  const artifact = manifest.artifacts?.app
  if (
    !artifact ||
    typeof artifact.file !== 'string' ||
    !FILE_RE.test(artifact.file) ||
    typeof artifact.sha256 !== 'string' ||
    !SHA_RE.test(artifact.sha256) ||
    typeof artifact.bytes !== 'number' ||
    !Number.isSafeInteger(artifact.bytes) ||
    artifact.bytes <= 0
  ) {
    throw new FeedError('feed_invalid', 'invalid application artifact')
  }
  return {
    info: {
      channel,
      tag: manifest.tag,
      serverVersion: manifest.serverVersion,
      webVersion: manifest.webVersion,
      commit: manifest.commit,
      createdAt: typeof manifest.generatedAt === 'string' ? manifest.generatedAt : null,
      artifact: { file: artifact.file, sha256: artifact.sha256, bytes: artifact.bytes },
    },
  }
}
