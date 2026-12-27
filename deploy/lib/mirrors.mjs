/**
 * Multi-mirror release resolution, hedged manifest racing, interleaved
 * cross-mirror downloads with low-speed circuit breaking, and npm fallback.
 *
 * Deliberately dependency-free: packaged with deploy/manager.mjs.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fail, hasCommand, isWindows, readJson, writeAtomic } from './common.mjs'

export const DEFAULT_GITHUB_SOURCE = 'https://github.com/aiveos-app/aiveos'
export const DEFAULT_GITEE_MIRROR = 'https://gitee.com/aiveos-app/aiveos'
export const DEFAULT_NPM_MIRROR = 'https://registry.npmmirror.com'
export const DEFAULT_HEDGE_DELAY_MS = 1500
export const DEFAULT_MIN_SPEED_BYTES = 20 * 1024
export const DEFAULT_LOW_SPEED_TIME_MS = 15_000
const FAILURE_COOLDOWN_MS = 5 * 60 * 1000
const HEALTH_FRESH_MS = 24 * 60 * 60 * 1000
const STABLE_TAG_RE = /^v\d+\.\d+\.\d+(?:-w?\d+\.\d+\.\d+)?$/
const REPO_PATH_RE = /^\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/?$/

export const isLocalHost = (url) => ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)

export function trustedUrl(value, { allowHttpTest = false } = {}) {
  const url = new URL(value)
  if (
    (url.protocol !== 'https:' && !(allowHttpTest && url.protocol === 'http:' && isLocalHost(url))) ||
    url.username ||
    url.password ||
    url.hash
  ) {
    fail('Invalid HTTPS release URL')
  }
  return url
}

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

export function isHtmlContentType(contentType) {
  return /^\s*(?:text\/html|application\/xhtml\+xml)\b/i.test(String(contentType ?? ''))
}

export function isLoginRedirect(url) {
  return /(?:^|\/)(?:login|signin|sign_in)(?:\/|$)/i.test(url.pathname)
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

function combineSignals(timeoutMs, externalSignal) {
  const timeout = AbortSignal.timeout(timeoutMs)
  return externalSignal ? AbortSignal.any([timeout, externalSignal]) : timeout
}

async function nodeRequest(url, { timeout = 30_000, connectTimeout = 15_000, signal, allowHttpTest = false } = {}) {
  let current = trustedUrl(url, { allowHttpTest })
  const combined = combineSignals(timeout, signal)
  for (let count = 0; count <= 5; count++) {
    const response = await new Promise((resolve, reject) => {
      const client = current.protocol === 'https:' ? https : http
      const req = client.get(
        current,
        {
          signal: combined,
          timeout: Math.min(timeout, connectTimeout),
          headers: { Connection: 'close', 'User-Agent': 'AiveOS-Manager/2' },
        },
        resolve,
      )
      req.on('timeout', () => req.destroy(new Error('feed_unreachable: connection timed out')))
      req.on('error', reject)
    })
    if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
      const location = response.headers.location
      response.destroy()
      if (!location) fail('Invalid download redirect')
      const next = trustedUrl(new URL(location, current), { allowHttpTest })
      if (isLoginRedirect(next)) fail('feed_unreachable: mirror redirected to login page')
      current = next
      continue
    }
    if (response.statusCode !== 200) {
      response.destroy()
      fail(`feed_unreachable: HTTP ${response.statusCode}`)
    }
    if (isHtmlContentType(response.headers['content-type'])) {
      response.destroy()
      fail('feed_unreachable: mirror returned HTML instead of release asset')
    }
    return response
  }
  fail('Too many download redirects')
}

async function pipeWithSpeedGuard(response, destination, { minSpeedBytes = 0, lowSpeedTimeMs = 15_000, signal } = {}) {
  let windowBytes = 0
  let lowSpeedMs = 0
  const tickMs = 2000
  const watch =
    minSpeedBytes > 0 && lowSpeedTimeMs > 0
      ? setInterval(() => {
          const bps = windowBytes / (tickMs / 1000)
          windowBytes = 0
          if (bps < minSpeedBytes) {
            lowSpeedMs += tickMs
            if (lowSpeedMs >= lowSpeedTimeMs) {
              response.destroy(new Error('feed_unreachable: slow download'))
            }
          } else {
            lowSpeedMs = 0
          }
        }, tickMs)
      : null
  watch?.unref?.()
  const onAbort = () => response.destroy(new Error('feed_unreachable: download aborted'))
  signal?.addEventListener('abort', onAbort, { once: true })
  response.on('data', (chunk) => {
    windowBytes += chunk.length
  })
  try {
    await pipeline(response, fs.createWriteStream(destination, { flags: 'wx', mode: 0o600 }))
  } finally {
    if (watch) clearInterval(watch)
    signal?.removeEventListener('abort', onAbort)
  }
}

function runAsyncCommand(command, args, { timeout, signal, env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: env ?? process.env,
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const done = (fn, value) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      fn(value)
    }
    const onAbort = () => {
      try {
        child.kill()
      } catch {
        // Ignore kill races.
      }
      done(reject, new Error('feed_unreachable: download aborted'))
    }
    const timer =
      timeout > 0
        ? setTimeout(() => {
            try {
              child.kill()
            } catch {
              // Ignore kill races.
            }
            done(reject, new Error('feed_unreachable: download timed out'))
          }, timeout)
        : null
    timer?.unref?.()
    if (signal?.aborted) return onAbort()
    signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('error', (error) => done(reject, error))
    child.on('close', (status) => done(resolve, { status, stdout, stderr }))
  })
}

async function curlDownload(
  url,
  destination,
  {
    timeout = 30_000,
    connectTimeout = 10_000,
    minSpeedBytes = 0,
    lowSpeedTimeMs = 15_000,
    retries = 0,
    signal,
    allowHttpTest = false,
  } = {},
) {
  let current = trustedUrl(url, { allowHttpTest })
  const deadline = Date.now() + timeout
  for (let count = 0; count <= 5; count++) {
    const remaining = Math.ceil((deadline - Date.now()) / 1000)
    if (remaining <= 0) fail('feed_unreachable: download timed out')
    const curlArgs = [
      '--disable',
      '--silent',
      '--show-error',
      '--fail',
      '--proto',
      '=https',
      '--connect-timeout',
      String(Math.max(1, Math.ceil(connectTimeout / 1000))),
      '--max-time',
      String(remaining),
      ...(retries > 0 ? ['--retry', String(retries), '--retry-max-time', String(remaining)] : []),
      ...(minSpeedBytes > 0 && lowSpeedTimeMs > 0
        ? [
            '--speed-limit',
            String(minSpeedBytes),
            '--speed-time',
            String(Math.max(1, Math.ceil(lowSpeedTimeMs / 1000))),
          ]
        : []),
      '--user-agent',
      'AiveOS-Manager/2',
      '--output',
      destination,
      '--write-out',
      '%{http_code}\n%{redirect_url}\n%{content_type}',
      current.href,
    ]
    const result = await runAsyncCommand('curl', curlArgs, { timeout: remaining * 1000 + 2000, signal })
    const [statusText, location, contentType] = result.stdout.trim().split(/\r?\n/)
    const status = Number(statusText)
    if (result.status !== 0) {
      fs.rmSync(destination, { force: true })
      if (status >= 400) fail(`feed_unreachable: HTTP ${status}`)
      fail(`feed_unreachable: curl download failed (exit ${result.status})`)
    }
    if ([301, 302, 303, 307, 308].includes(status)) {
      fs.rmSync(destination, { force: true })
      if (!location) fail('Invalid download redirect')
      const next = trustedUrl(new URL(location, current), { allowHttpTest })
      if (isLoginRedirect(next)) fail('feed_unreachable: mirror redirected to login page')
      current = next
      continue
    }
    if (status !== 200) {
      fs.rmSync(destination, { force: true })
      fail(`feed_unreachable: HTTP ${status}`)
    }
    if (isHtmlContentType(contentType)) {
      fs.rmSync(destination, { force: true })
      fail('feed_unreachable: mirror returned HTML instead of release asset')
    }
    return
  }
  fail('Too many download redirects')
}

async function windowsDownload(
  url,
  destination,
  { timeout = 30_000, connectTimeout = 15_000, signal, allowHttpTest = false } = {},
) {
  trustedUrl(url, { allowHttpTest })
  const script = `
$ErrorActionPreference = 'Stop'
$next = [uri]$env:AIVEOS_DOWNLOAD_URL
$connectTimeout = [int]$env:AIVEOS_CONNECT_TIMEOUT
$readTimeout = [int]$env:AIVEOS_READ_TIMEOUT
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
for ($i = 0; $i -le 5; $i++) {
  if ($next.Scheme -ne 'https' -or $next.UserInfo -or $next.Fragment) { throw 'Invalid HTTPS redirect' }
  if ($next.AbsolutePath -match '(^|/)(login|signin|sign_in)(/|$)') { throw 'Mirror redirected to login page' }
  $request = [Net.WebRequest]::Create($next)
  $request.AllowAutoRedirect = $false
  $request.Timeout = $connectTimeout
  $request.ReadWriteTimeout = $readTimeout
  $request.UserAgent = 'AiveOS-Manager/2'
  $response = $request.GetResponse()
  try {
    if ([int]$response.StatusCode -in @(301,302,303,307,308)) {
      if (!$response.Headers['Location']) { throw 'Invalid download redirect' }
      $next = [uri]::new($next, $response.Headers['Location'])
      continue
    }
    if ([int]$response.StatusCode -ne 200) { throw 'Download failed' }
    if ($response.ContentType -match '^\\s*(text/html|application/xhtml\\+xml)\\b') { throw 'Mirror returned HTML' }
    $output = [IO.File]::Open($env:AIVEOS_DOWNLOAD_FILE, [IO.FileMode]::CreateNew)
    try { $response.GetResponseStream().CopyTo($output) } finally { $output.Dispose() }
    exit 0
  } finally { $response.Dispose() }
}
throw 'Too many download redirects'
`
  const result = await runAsyncCommand('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    timeout,
    signal,
    env: {
      ...process.env,
      AIVEOS_DOWNLOAD_URL: url,
      AIVEOS_DOWNLOAD_FILE: destination,
      AIVEOS_CONNECT_TIMEOUT: String(Math.min(timeout, connectTimeout)),
      AIVEOS_READ_TIMEOUT: String(Math.min(timeout, 30_000)),
    },
  })
  if (result.status !== 0) {
    fs.rmSync(destination, { force: true })
    fail('feed_unreachable: Windows system proxy download failed')
  }
}

export async function downloadUrl(
  url,
  destination,
  {
    timeout = 30_000,
    connectTimeout = 10_000,
    minSpeedBytes = 0,
    lowSpeedTimeMs = DEFAULT_LOW_SPEED_TIME_MS,
    retries = 0,
    signal,
    allowHttpTest = false,
  } = {},
) {
  const httpsDownload = trustedUrl(url, { allowHttpTest }).protocol === 'https:'
  if (!isWindows && httpsDownload && hasCommand('curl')) {
    await curlDownload(url, destination, {
      timeout,
      connectTimeout,
      minSpeedBytes,
      lowSpeedTimeMs,
      retries,
      signal,
      allowHttpTest,
    })
    return
  }
  const useFallback = isWindows && httpsDownload
  try {
    const response = await nodeRequest(url, {
      timeout: useFallback ? Math.min(timeout, 15_000) : timeout,
      connectTimeout,
      signal,
      allowHttpTest,
    })
    await pipeWithSpeedGuard(response, destination, { minSpeedBytes, lowSpeedTimeMs, signal })
  } catch (error) {
    fs.rmSync(destination, { force: true })
    if (signal?.aborted) throw error
    if (!useFallback || error.message.startsWith('feed_unreachable: HTTP')) throw error
    await windowsDownload(url, destination, { timeout, connectTimeout, signal, allowHttpTest })
  }
}

export async function fetchBuffer(url, options = {}) {
  const { timeout = 20_000, connectTimeout = 10_000, maxBytes = 1024 * 1024, signal, allowHttpTest = false } = options
  const temp = fs.mkdtempSync(path.join(options.tempDir ?? os.tmpdir(), 'aiveos-fetch-'))
  try {
    const file = path.join(temp, 'payload')
    try {
      await downloadUrl(url, file, { timeout, connectTimeout, signal, allowHttpTest })
    } catch (error) {
      fail(`feed_unreachable: download failed (${error.message})`)
    }
    if (fs.statSync(file).size > maxBytes) fail('feed_invalid: oversized metadata payload')
    return fs.readFileSync(file)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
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
