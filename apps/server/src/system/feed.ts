import { execFile, type ExecFileException } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import type { UpdateChannel, UpdateReleaseInfo } from '@aiveos/protocol'
import type { Config } from '../config.js'
import { readEnvFile } from './manager.js'

const execFileAsync = promisify(execFile)
const VERSION_RE = /^\d+\.\d+\.\d+$/
const COMMIT_RE = /^[a-f0-9]{12,40}$/
const SHA_RE = /^[a-f0-9]{64}$/
const FILE_RE = /^[A-Za-z0-9._-]+$/
const REPOSITORY_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
const ERROR_TTL_MS = 15_000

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
  preparationSupported: boolean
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
  #cache = new Map<UpdateChannel, { at: number; source: string; release: FeedRelease }>()
  #errors = new Map<UpdateChannel, { at: number; source: string; error: unknown }>()
  #inflight = new Map<string, Promise<FeedRelease>>()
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
    const source = this.#sourceKey()
    const cached = this.#cache.get(channel)
    const failure = this.#errors.get(channel)
    const requestKey = `${source}:${channel}`
    const pending = this.#inflight.get(requestKey)
    if (pending) return pending
    if (!force && cached?.source === source && Date.now() - cached.at < this.config.update.ttlMs) return cached.release
    if (!force && failure?.source === source && Date.now() - failure.at < ERROR_TTL_MS) throw failure.error
    const request = this.#check(channel)
      .then((raw) => {
        const release = parseRelease(raw, channel)
        if (this.#sourceKey() !== source) throw new FeedError('feed_unreachable', 'update source changed during check')
        this.#cache.set(channel, { at: Date.now(), source, release })
        this.#errors.delete(channel)
        this.#persist(channel, source, raw)
        return release
      })
      .catch((error) => {
        if (cached && cached.source === source) cached.at = -Infinity
        // The next poll should see the result of this check before starting another one.
        if (this.#sourceKey() === source) this.#errors.set(channel, { at: Date.now(), source, error })
        throw error
      })
      .finally(() => this.#inflight.delete(requestKey))
    this.#inflight.set(requestKey, request)
    return request
  }

  cached(channel: UpdateChannel): FeedRelease | null {
    const source = this.#sourceKey()
    const cached = this.#cache.get(channel)
    if (cached?.source === source) return cached.release
    try {
      const saved = JSON.parse(fs.readFileSync(this.#cacheFile(channel), 'utf8'))
      return saved?.source === source ? parseRelease(saved.manifest, channel) : null
    } catch {
      return null
    }
  }

  prepared(channel: UpdateChannel): FeedRelease | null {
    const env = readEnvFile(path.join(this.config.installDir, 'aiveos.env'))
    const source = (env.AIVEOS_UPDATE_SOURCE ?? this.config.update.source)?.replace(/\/+$/, '')
    try {
      const saved = JSON.parse(
        fs.readFileSync(path.join(this.config.stateDir, `update-prepared-${channel}.json`), 'utf8'),
      )
      const active = JSON.parse(fs.readFileSync(path.join(this.config.installDir, 'active-release.json'), 'utf8'))
      if (
        saved?.format !== 1 ||
        saved.source !== source ||
        saved.publicKey !== (env.AIVEOS_UPDATE_PUBLIC_KEY ?? '') ||
        !SHA_RE.test(active?.appSha256) ||
        saved.base !== active.appSha256 ||
        saved.runtime !== `${process.platform}:${process.arch}:${process.versions.node}` ||
        typeof saved.raw !== 'string'
      ) {
        return null
      }
      // The manager authenticates this manifest again before applying it.
      const raw = JSON.parse(Buffer.from(saved.raw, 'base64').toString('utf8'))
      return parseRelease({ ...raw, preparationSupported: true }, channel)
    } catch {
      return null
    }
  }

  async prepare(release: UpdateReleaseInfo): Promise<void> {
    const script = this.config.update.managerPath
    if (!script) throw new FeedError('update_not_configured', 'upgrade manager is missing')
    try {
      const worker = execFileAsync(
        process.execPath,
        [
          script,
          'prepare',
          `--target=${this.config.installDir}`,
          `--channel=${release.channel}`,
          `--sha256=${release.artifact.sha256}`,
        ],
        { cwd: this.config.installDir, timeout: 45 * 60_000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
      )
      worker.child.stdin?.end()
      await worker
    } catch (error) {
      const info = error as ExecFileException
      if (
        info.signal === 'SIGKILL' ||
        info.code === 137 ||
        info.code === 'ENOMEM' ||
        /update_memory_pressure|out of memory|ENOMEM/i.test(info.message)
      )
        throw new FeedError('update_memory_pressure', 'insufficient memory to prepare the release')
      const code = /update_build_tools_missing/.test(info.message)
        ? 'update_build_tools_missing'
        : 'update_prepare_failed'
      throw new FeedError(code, 'the update manager could not prepare the release')
    }
  }

  #sourceKey(): string {
    const env = readEnvFile(path.join(this.config.installDir, 'aiveos.env'))
    return createHash('sha256')
      .update(
        JSON.stringify([
          env.AIVEOS_UPDATE_SOURCE ?? this.config.update.source,
          env.AIVEOS_UPDATE_MIRRORS ?? '',
          env.AIVEOS_UPDATE_PUBLIC_KEY,
        ]),
      )
      .digest('hex')
  }

  #cacheFile(channel: UpdateChannel): string {
    return path.join(this.config.stateDir, `update-release-${channel}.json`)
  }

  #persist(channel: UpdateChannel, source: string, manifest: unknown): void {
    const file = this.#cacheFile(channel)
    const temporary = `${file}.${randomUUID()}.tmp`
    try {
      fs.mkdirSync(this.config.stateDir, { recursive: true })
      fs.writeFileSync(temporary, JSON.stringify({ source, manifest }), { flag: 'wx', mode: 0o600 })
      fs.renameSync(temporary, file)
    } catch {
      // Cache write failures should not discard a successful online result.
      try {
        fs.rmSync(temporary, { force: true })
      } catch {
        // The state directory may be read-only.
      }
    }
  }
}

function parseRelease(raw: unknown, channel: UpdateChannel): FeedRelease {
  const manifest = raw as {
    format?: unknown
    channel?: unknown
    repository?: unknown
    tag?: unknown
    dirty?: unknown
    serverVersion?: unknown
    webVersion?: unknown
    commit?: unknown
    generatedAt?: unknown
    preparationSupported?: unknown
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
  const { repository } = manifest
  const detailsPath = `releases/tag/${manifest.tag}`
  const detailsUrl =
    typeof repository === 'string' &&
    REPOSITORY_RE.test(repository) &&
    !repository.split('/').some((segment) => segment === '.' || segment === '..')
      ? `https://github.com/${repository}/${detailsPath}`
      : undefined
  return {
    preparationSupported: manifest.preparationSupported === true,
    info: {
      channel,
      tag: manifest.tag,
      serverVersion: manifest.serverVersion,
      webVersion: manifest.webVersion,
      commit: manifest.commit,
      createdAt: typeof manifest.generatedAt === 'string' ? manifest.generatedAt : null,
      ...(detailsUrl && { detailsUrl }),
      artifact: { file: artifact.file, sha256: artifact.sha256, bytes: artifact.bytes },
    },
  }
}
