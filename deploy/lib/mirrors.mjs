/**
 * Multi-mirror release resolution, hedged manifest racing, health tracking,
 * and npm registry fallback.
 *
 * Deliberately dependency-free: packaged with deploy/manager.mjs.
 */
import path from 'node:path'
import { fail, readJson, writeAtomic } from './common.mjs'
import {
  DEFAULT_LOW_SPEED_TIME_MS,
  downloadUrl,
  fetchBuffer,
  isHtmlContentType,
  isLocalHost,
  isLoginRedirect,
  trustedUrl,
} from './httpDownload.mjs'

export {
  DEFAULT_LOW_SPEED_TIME_MS,
  downloadUrl,
  fetchBuffer,
  isHtmlContentType,
  isLocalHost,
  isLoginRedirect,
  trustedUrl,
}

export const DEFAULT_GITHUB_SOURCE = 'https://github.com/aiveos-app/aiveos'
export const DEFAULT_GITEE_MIRROR = 'https://gitee.com/aiveos-app/aiveos'
export const DEFAULT_NPM_MIRROR = 'https://registry.npmmirror.com'
export const DEFAULT_HEDGE_DELAY_MS = 1500
export const DEFAULT_MIN_SPEED_BYTES = 20 * 1024
const FAILURE_COOLDOWN_MS = 5 * 60 * 1000
const HEALTH_FRESH_MS = 24 * 60 * 60 * 1000
const STABLE_TAG_RE = /^v\d+\.\d+\.\d+(?:-w?\d+\.\d+\.\d+)?$/
const REPO_PATH_RE = /^\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/?$/

export function sourceUrl(value, { allowHttpTest = false } = {}) {
  const url = trustedUrl(value, { allowHttpTest })
  if (url.search || !REPO_PATH_RE.test(url.pathname)) fail('Update source must be a repository URL')
  const supported = url.hostname === 'github.com' || url.hostname === 'gitee.com'
  if (!supported && !(allowHttpTest && isLocalHost(url))) fail('Unsupported update source')
  return url.href.replace(/\/+$/, '')
}

/**
 * Parse a mirror URL into a provider descriptor.
 *
 * Supported formats:
 * - https://github.com/<owner>/<repo>        -> github
 * - https://gitee.com/<owner>/<repo>         -> gitee
 * - gitee+https://... / gitee+http://...     -> gitee (useful for local tests or self-hosted Gitee)
 * - https://<oss-or-r2-host>/<optional-path> -> static (OSS / R2 / COS / CDN)
 */
export function parseMirrorDescriptor(raw, { allowHttpTest = false } = {}) {
  const trimmed = String(raw ?? '').trim()
  if (!trimmed) fail('Empty mirror URL')
  let forcedType = null
  let candidate = trimmed
  for (const prefix of ['github+', 'gitee+', 'static+']) {
    if (trimmed.toLowerCase().startsWith(prefix)) {
      forcedType = prefix.slice(0, -1)
      candidate = trimmed.slice(prefix.length)
      break
    }
  }
  const url = trustedUrl(candidate, { allowHttpTest })
  if (url.search) fail('Mirror URL must not contain query parameters')
  const normalized = url.href.replace(/\/+$/, '')
  const repoMatch = REPO_PATH_RE.exec(url.pathname)
  const type =
    forcedType ?? (url.hostname === 'gitee.com' ? 'gitee' : url.hostname === 'github.com' ? 'github' : 'static')
  if ((type === 'github' || type === 'gitee') && !repoMatch) {
    fail(`${type} mirror URL must point to a repository path`)
  }
  return {
    id: `${type}:${normalized}`,
    type,
    url: normalized,
    origin: url.origin,
    host: url.hostname,
    repo: repoMatch ? repoMatch[1] : null,
  }
}

export function parseMirrorList(value, { allowHttpTest = false } = {}) {
  if (value === undefined || value === null) return { disabled: false, mirrors: [] }
  const items = (Array.isArray(value) ? value : [value])
    .flatMap((entry) => String(entry).split(/[\s,]+/))
    .map((entry) => entry.trim())
    .filter(Boolean)
  if (!items.length) return { disabled: false, mirrors: [] }
  if (items.length === 1 && ['none', 'off', 'disabled'].includes(items[0].toLowerCase())) {
    return { disabled: true, mirrors: [] }
  }
  return {
    disabled: false,
    mirrors: items.map((entry) => parseMirrorDescriptor(entry, { allowHttpTest })),
  }
}

/** Default peer mirror for the official AiveOS repository. */
export function defaultMirrorsForSource(source) {
  const normalized = source.replace(/\/+$/, '')
  if (normalized === DEFAULT_GITHUB_SOURCE) return [DEFAULT_GITEE_MIRROR]
  if (normalized === DEFAULT_GITEE_MIRROR) return [DEFAULT_GITHUB_SOURCE]
  return []
}

export function resolveMirrors({ source, configuredMirrors, manifestMirrors = [], allowHttpTest = false } = {}) {
  const primary = parseMirrorDescriptor(source, { allowHttpTest })
  const parsed = parseMirrorList(configuredMirrors, { allowHttpTest })
  const list = [primary]
  const seen = new Set([primary.url])
  const append = (descriptor) => {
    if (!descriptor || seen.has(descriptor.url)) return
    seen.add(descriptor.url)
    list.push(descriptor)
  }
  if (!parsed.disabled) {
    // Explicit configured mirrors take precedence over defaults so operators can add OSS/R2 first.
    for (const mirror of parsed.mirrors) append(mirror)
    for (const fallback of defaultMirrorsForSource(primary.url)) {
      append(parseMirrorDescriptor(fallback, { allowHttpTest }))
    }
    for (const extra of manifestMirrors) {
      try {
        append(parseMirrorDescriptor(extra, { allowHttpTest }))
      } catch {
        // Ignore malformed optional manifest mirrors.
      }
    }
  }
  return list
}

export function mirrorAssetUrl(mirror, tag, file) {
  return `${mirror.url}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(file)}`
}

export function mirrorDirectManifestUrl(mirror, channel) {
  if (channel === 'latest') return `${mirror.url}/releases/download/latest/manifest.json`
  if (mirror.type === 'gitee') return null
  return `${mirror.url}/releases/latest/download/manifest.json`
}

function mirrorHealthPath(stateDir) {
  return stateDir ? path.join(stateDir, 'update-mirror-health.json') : null
}

export function readMirrorHealth(stateDir) {
  const file = mirrorHealthPath(stateDir)
  const raw = file ? readJson(file, null) : null
  if (raw?.format === 1 && raw.mirrors && typeof raw.mirrors === 'object') return raw
  return { format: 1, mirrors: {}, npm: {} }
}

function writeMirrorHealth(stateDir, health) {
  const file = mirrorHealthPath(stateDir)
  if (!file) return
  try {
    writeAtomic(file, `${JSON.stringify(health, null, 2)}\n`)
  } catch {
    // Health persistence is best effort and must never fail an update.
  }
}

export function recordMirrorSuccess(stateDir, mirrorUrl, { latencyMs, bytesPerSec, now = Date.now() } = {}) {
  const health = readMirrorHealth(stateDir)
  const prev = health.mirrors[mirrorUrl] ?? {}
  const prevSpeed = typeof prev.avgBytesPerSec === 'number' ? prev.avgBytesPerSec : undefined
  const nextSpeed =
    typeof bytesPerSec === 'number' && Number.isFinite(bytesPerSec) && bytesPerSec > 0
      ? prevSpeed
        ? Math.round(prevSpeed * 0.4 + bytesPerSec * 0.6)
        : Math.round(bytesPerSec)
      : prevSpeed
  health.mirrors[mirrorUrl] = {
    ...prev,
    lastSuccessAt: now,
    consecutiveFailures: 0,
    ...(typeof latencyMs === 'number' && Number.isFinite(latencyMs) ? { latencyMs: Math.round(latencyMs) } : {}),
    ...(nextSpeed ? { avgBytesPerSec: nextSpeed } : {}),
  }
  writeMirrorHealth(stateDir, health)
  return health
}

export function recordMirrorFailure(stateDir, mirrorUrl, { reason, now = Date.now() } = {}) {
  const health = readMirrorHealth(stateDir)
  const prev = health.mirrors[mirrorUrl] ?? {}
  health.mirrors[mirrorUrl] = {
    ...prev,
    lastFailureAt: now,
    consecutiveFailures: (prev.consecutiveFailures ?? 0) + 1,
    ...(reason ? { lastError: String(reason).slice(0, 200) } : {}),
  }
  writeMirrorHealth(stateDir, health)
  return health
}

export function recordNpmRegistrySuccess(stateDir, registry, { now = Date.now() } = {}) {
  const health = readMirrorHealth(stateDir)
  health.npm = { preferred: registry, updatedAt: now }
  writeMirrorHealth(stateDir, health)
  return health
}

export function rankMirrors(mirrors, health, { preferredUrl, now = Date.now() } = {}) {
  const records = health?.mirrors ?? {}
  const indexed = mirrors.map((mirror, index) => {
    const stat = records[mirror.url] ?? {}
    const failures = stat.consecutiveFailures ?? 0
    const coolingDown = failures > 0 && now - (stat.lastFailureAt ?? 0) < FAILURE_COOLDOWN_MS
    const freshSuccess = typeof stat.lastSuccessAt === 'number' && now - stat.lastSuccessAt < HEALTH_FRESH_MS
    return { mirror, index, stat, failures, coolingDown, freshSuccess }
  })
  indexed.sort((a, b) => {
    if (a.coolingDown !== b.coolingDown) return a.coolingDown ? 1 : -1
    if (a.coolingDown && b.coolingDown) {
      if (a.failures !== b.failures) return a.failures - b.failures
      return (a.stat.lastFailureAt ?? 0) - (b.stat.lastFailureAt ?? 0)
    }
    if (preferredUrl) {
      const aPreferred = a.mirror.url === preferredUrl
      const bPreferred = b.mirror.url === preferredUrl
      if (aPreferred !== bPreferred) return aPreferred ? -1 : 1
    }
    if (a.freshSuccess !== b.freshSuccess) return a.freshSuccess ? -1 : 1
    if (a.freshSuccess && b.freshSuccess) {
      const aSpeed = a.stat.avgBytesPerSec ?? 0
      const bSpeed = b.stat.avgBytesPerSec ?? 0
      if (aSpeed > 0 && bSpeed > 0 && Math.abs(aSpeed - bSpeed) / Math.max(aSpeed, bSpeed) > 0.25) {
        return bSpeed - aSpeed
      }
      const aLatency = a.stat.latencyMs ?? Infinity
      const bLatency = b.stat.latencyMs ?? Infinity
      if (Number.isFinite(aLatency) && Number.isFinite(bLatency) && Math.abs(aLatency - bLatency) > 250) {
        return aLatency - bLatency
      }
      if ((a.stat.lastSuccessAt ?? 0) !== (b.stat.lastSuccessAt ?? 0)) {
        return (b.stat.lastSuccessAt ?? 0) - (a.stat.lastSuccessAt ?? 0)
      }
    }
    return a.index - b.index
  })
  return indexed.map((item) => item.mirror)
}

/** Build an interleaved cross-mirror retry sequence: [A, B] -> [A, B, A, B]. */
export function interleaveMirrors(mirrors, rounds = 2) {
  if (!mirrors.length) return []
  const count = Math.max(1, rounds)
  const sequence = []
  for (let round = 0; round < count; round++) {
    for (const mirror of mirrors) sequence.push(mirror)
  }
  return sequence
}

/** Resolve the latest stable (non-prerelease) tag on a Gitee repository via OpenAPI v5. */
export async function resolveGiteeStableTag(mirror, { timeout = 15_000, signal, allowHttpTest = false, tempDir } = {}) {
  const apiUrl = `${mirror.origin}/api/v5/repos/${mirror.repo}/releases?per_page=20&direction=desc`
  const raw = await fetchBuffer(apiUrl, {
    timeout,
    connectTimeout: Math.min(timeout, 10_000),
    maxBytes: 2 * 1024 * 1024,
    signal,
    allowHttpTest,
    tempDir,
  })
  let releases
  try {
    releases = JSON.parse(raw.toString('utf8'))
  } catch {
    fail('feed_unreachable: invalid Gitee releases API response')
  }
  if (!Array.isArray(releases)) fail('feed_unreachable: unexpected Gitee releases API payload')
  const stable = releases
    .filter(
      (entry) =>
        entry && entry.prerelease !== true && typeof entry.tag_name === 'string' && STABLE_TAG_RE.test(entry.tag_name),
    )
    .sort((a, b) => (Date.parse(b.created_at ?? '') || 0) - (Date.parse(a.created_at ?? '') || 0))
  if (!stable.length) fail('feed_unreachable: no stable release found on Gitee mirror')
  return stable[0].tag_name
}

/**
 * Hedged racing across mirrors:
 * - Starts mirror[0] immediately.
 * - Starts mirror[i] after `hedgeDelayMs` (or immediately if an active mirror fails earlier).
 * - Resolves with the first mirror that passes `taskFn(mirror, signal)` and aborts all others.
 */
export async function raceMirrors(mirrors, taskFn, { hedgeDelayMs = DEFAULT_HEDGE_DELAY_MS } = {}) {
  if (!mirrors.length) fail('feed_unreachable: no update mirrors configured')
  return new Promise((resolve, reject) => {
    let settled = false
    let nextIndex = 0
    let activeCount = 0
    let timer = null
    const controllers = new Map()
    const failures = []

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      for (const controller of controllers.values()) {
        try {
          controller.abort()
        } catch {
          // Ignore abort errors.
        }
      }
      controllers.clear()
    }

    const scheduleNext = () => {
      if (settled || nextIndex >= mirrors.length || timer) return
      timer = setTimeout(() => {
        timer = null
        launchNext()
      }, hedgeDelayMs)
      timer.unref?.()
    }

    const launchNext = () => {
      if (settled || nextIndex >= mirrors.length) return
      const mirror = mirrors[nextIndex++]
      const controller = new AbortController()
      controllers.set(mirror.id, controller)
      activeCount++
      const startedAt = Date.now()
      if (nextIndex < mirrors.length) scheduleNext()

      Promise.resolve()
        .then(() => taskFn(mirror, controller.signal))
        .then((value) => {
          if (settled) return
          settled = true
          controllers.delete(mirror.id)
          cleanup()
          resolve({ value, mirror, durationMs: Date.now() - startedAt, failures })
        })
        .catch((error) => {
          controllers.delete(mirror.id)
          activeCount--
          if (settled) return
          failures.push({ mirror, error })
          if (nextIndex < mirrors.length) {
            if (timer) {
              clearTimeout(timer)
              timer = null
            }
            launchNext()
          } else if (activeCount === 0) {
            settled = true
            cleanup()
            const allInvalid =
              failures.length > 0 &&
              failures.every(({ error: err }) => String(err?.message ?? '').startsWith('feed_invalid'))
            const summary = failures.map(({ mirror: m, error: err }) => `${m.host}: ${err?.message ?? err}`).join('; ')
            reject(new Error(`${allInvalid ? 'feed_invalid' : 'feed_unreachable'}: ${summary}`))
          }
        })
    }

    launchNext()
  })
}

/**
 * Determine ordered npm registries for dependency installation with China mirror fallback.
 * Respects explicit user configuration (AIVEOS_NPM_REGISTRY / npm_config_registry).
 */
export function resolveNpmRegistries({ env = process.env, health } = {}) {
  const explicit = (env.AIVEOS_NPM_REGISTRY || env.npm_config_registry || '').trim()
  const mirrorRaw = (env.AIVEOS_NPM_MIRROR ?? DEFAULT_NPM_MIRROR).trim()
  const mirrorDisabled = ['none', 'off', 'disabled', ''].includes(mirrorRaw.toLowerCase())
  const mirror = mirrorDisabled ? null : mirrorRaw

  if (explicit) {
    return mirror && mirror !== explicit ? [explicit, mirror] : [explicit]
  }
  const primary = 'https://registry.npmjs.org'
  if (!mirror || mirror === primary) return [primary]
  const preferred = health?.npm?.preferred
  if (preferred === mirror && Date.now() - (health?.npm?.updatedAt ?? 0) < HEALTH_FRESH_MS) {
    return [mirror, primary]
  }
  return [primary, mirror]
}
