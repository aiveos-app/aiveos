/**
 * Release manifest loading/verification, cross-mirror artifact downloading,
 * safe archive extraction, and application/request validation.
 *
 * Deliberately dependency-free: packaged with deploy/manager.mjs.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { ensureDir, fail, readJson, run, sha256 } from './common.mjs'
import {
  DEFAULT_HEDGE_DELAY_MS,
  DEFAULT_LOW_SPEED_TIME_MS,
  DEFAULT_MIN_SPEED_BYTES,
  downloadUrl,
  fetchBuffer,
  interleaveMirrors,
  mirrorAssetUrl,
  mirrorDirectManifestUrl,
  raceMirrors,
  rankMirrors,
  readMirrorHealth,
  recordMirrorFailure,
  recordMirrorSuccess,
  resolveGiteeStableTag,
  resolveMirrors,
  trustedUrl as parseTrustedUrl,
} from './mirrors.mjs'
import { dependencyFingerprint } from './release-format.mjs'

export const VERSION = /^\d+\.\d+\.\d+$/
export const SHA = /^[a-f0-9]{64}$/
export const COMMIT = /^[a-f0-9]{7,40}$/

const HEDGE_DELAY_MS = Number(process.env.AIVEOS_HEDGE_DELAY_MS ?? DEFAULT_HEDGE_DELAY_MS)
const MIN_SPEED_BYTES = Number(process.env.AIVEOS_DOWNLOAD_MIN_SPEED ?? DEFAULT_MIN_SPEED_BYTES)
const LOW_SPEED_TIME_MS = Number(process.env.AIVEOS_DOWNLOAD_LOW_SPEED_MS ?? DEFAULT_LOW_SPEED_TIME_MS)

export const validChannel = (channel) => channel === 'stable' || channel === 'latest'

export function channelManifest(source, channel) {
  if (!validChannel(channel)) fail('Invalid update channel')
  return `${source}/releases/${channel === 'stable' ? 'latest/download' : 'download/latest'}/manifest.json`
}

export function verifyEntry(artifact, bases, { allowHttpTest = false } = {}) {
  if (
    !artifact ||
    typeof artifact.file !== 'string' ||
    !/^[A-Za-z0-9._-]+$/.test(artifact.file) ||
    !SHA.test(artifact.sha256) ||
    !Number.isSafeInteger(artifact.bytes) ||
    artifact.bytes <= 0 ||
    !bases.some((base) => artifact.url === `${base}/${encodeURIComponent(artifact.file)}`)
  )
    fail('feed_invalid: invalid release artifact')
  parseTrustedUrl(artifact.url, { allowHttpTest })
}

export function extractPinnedTag(source, channel, pinned, { allowHttpTest = false } = {}) {
  if (!pinned) return null
  parseTrustedUrl(pinned, { allowHttpTest })
  const expected = channelManifest(source, channel)
  if (pinned === expected) return null
  if (
    channel === 'stable' &&
    pinned.startsWith(`${source}/releases/download/v`) &&
    pinned.endsWith('/manifest.json') &&
    /^v[0-9.]+(?:-[w0-9.]+)?$/.test(pinned.split('/').at(-2))
  ) {
    return pinned.split('/').at(-2)
  }
  fail('Unexpected manifest URL')
}

export function validateManifest(source, channel, publicKey, raw, signature, { allowHttpTest = false } = {}) {
  if (publicKey) {
    const key = crypto.createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' })
    if (key.asymmetricKeyType !== 'ed25519' || !crypto.verify(null, raw, key, Buffer.from(signature, 'base64')))
      fail('feed_invalid: signature mismatch')
  }
  const manifest = JSON.parse(raw.toString('utf8'))
  const sourceParsed = new URL(source)
  const expectedRepo = sourceParsed.pathname.replace(/^\/+|\/+$/g, '')
  if (
    manifest?.format !== 2 ||
    manifest.channel !== channel ||
    manifest.dirty !== false ||
    manifest.repository !== expectedRepo ||
    !COMMIT.test(manifest.commit) ||
    !VERSION.test(manifest.serverVersion) ||
    !VERSION.test(manifest.webVersion) ||
    !VERSION.test(manifest.nodeVersion) ||
    !SHA.test(manifest.dependencyFingerprint) ||
    !Number.isFinite(Date.parse(manifest.generatedAt)) ||
    (channel === 'latest' ? manifest.tag !== 'latest' : !/^v\d+\.\d+\.\d+(?:-w?\d+\.\d+\.\d+)?$/.test(manifest.tag))
  )
    fail('feed_invalid: invalid release manifest')
  if (manifest.mirrors !== undefined) {
    if (!Array.isArray(manifest.mirrors) || manifest.mirrors.some((entry) => typeof entry !== 'string'))
      fail('feed_invalid: invalid manifest mirrors')
    for (const entry of manifest.mirrors) parseTrustedUrl(entry, { allowHttpTest })
  }
  const bases = [`${source}/releases/download/${manifest.tag}`]
  if (sourceParsed.hostname === 'gitee.com') {
    bases.push(`https://github.com/${expectedRepo}/releases/download/${manifest.tag}`)
  }
  verifyEntry(manifest.artifacts?.app, bases, { allowHttpTest })
  verifyEntry(manifest.artifacts?.manager, bases, { allowHttpTest })
  for (const native of Object.values(manifest.artifacts?.native ?? {})) verifyEntry(native, bases, { allowHttpTest })
  return manifest
}

async function readManifestFromMirror(
  mirror,
  source,
  channel,
  pinnedTag,
  publicKey,
  signal,
  { allowHttpTest = false },
) {
  let manifestUrl
  if (pinnedTag) {
    manifestUrl = mirrorAssetUrl(mirror, pinnedTag, 'manifest.json')
  } else {
    const direct = mirrorDirectManifestUrl(mirror, channel)
    if (direct) {
      manifestUrl = direct
    } else if (mirror.type === 'gitee' && channel === 'stable') {
      const tag = await resolveGiteeStableTag(mirror, { signal, allowHttpTest })
      manifestUrl = mirrorAssetUrl(mirror, tag, 'manifest.json')
    } else {
      fail('Unsupported mirror channel resolution')
    }
  }
  const raw = await fetchBuffer(manifestUrl, {
    timeout: 25_000,
    connectTimeout: 10_000,
    signal,
    allowHttpTest,
  })
  const signature = publicKey
    ? (
        await fetchBuffer(manifestUrl.replace(/manifest\.json$/, 'manifest.sig'), {
          timeout: 25_000,
          connectTimeout: 10_000,
          signal,
          allowHttpTest,
        })
      ).toString('utf8')
    : ''
  const manifest = validateManifest(source, channel, publicKey, raw, signature, { allowHttpTest })
  if (pinnedTag && manifest.tag !== pinnedTag) fail('feed_invalid: release tag mismatch')
  return { manifest, raw: raw.toString('base64'), signature }
}

export async function readManifest(
  source,
  channel,
  pinned,
  publicKey,
  { configuredMirrors, stateDir, note, allowHttpTest = false } = {},
) {
  const pinnedTag = extractPinnedTag(source, channel, pinned, { allowHttpTest })
  const mirrors = resolveMirrors({ source, configuredMirrors, allowHttpTest })
  const ranked = rankMirrors(mirrors, readMirrorHealth(stateDir))
  const result = await raceMirrors(
    ranked,
    (mirror, signal) =>
      readManifestFromMirror(mirror, source, channel, pinnedTag, publicKey, signal, { allowHttpTest }),
    { hedgeDelayMs: Number.isFinite(HEDGE_DELAY_MS) && HEDGE_DELAY_MS >= 0 ? HEDGE_DELAY_MS : DEFAULT_HEDGE_DELAY_MS },
  )
  for (const failed of result.failures) {
    recordMirrorFailure(stateDir, failed.mirror.url, { reason: failed.error?.message })
  }
  recordMirrorSuccess(stateDir, result.mirror.url, { latencyMs: result.durationMs })
  if (ranked.length > 1 && result.mirror.url !== ranked[0].url && note) {
    note(`Loaded release metadata from mirror ${result.mirror.host}`)
  }
  const trustedManifestMirrors =
    (Boolean(publicKey) || allowHttpTest) && Array.isArray(result.value.manifest.mirrors)
      ? result.value.manifest.mirrors
      : []
  const allMirrors = resolveMirrors({
    source,
    configuredMirrors,
    manifestMirrors: trustedManifestMirrors,
    allowHttpTest,
  })
  return { ...result.value, winningMirror: result.mirror, mirrors: allMirrors }
}

export async function downloadArtifact(artifact, dest, downloadCtx = {}) {
  const { tag, mirrors = [], preferredUrl, stateDir, note, allowHttpTest = false } = downloadCtx
  if (!mirrors.length || !tag) {
    await downloadUrl(artifact.url, dest, { timeout: 10 * 60 * 1000, allowHttpTest })
    if (fs.statSync(dest).size !== artifact.bytes || sha256(dest) !== artifact.sha256) fail('update_checksum_mismatch')
    return null
  }
  const ranked = rankMirrors(mirrors, readMirrorHealth(stateDir), { preferredUrl })
  const attempts = interleaveMirrors(ranked, 2)
  const useSpeedGuard = ranked.length > 1 || (Number.isFinite(MIN_SPEED_BYTES) && MIN_SPEED_BYTES > 0)
  const minSpeedBytes = useSpeedGuard && Number.isFinite(MIN_SPEED_BYTES) ? MIN_SPEED_BYTES : 0
  const lowSpeedTimeMs = Number.isFinite(LOW_SPEED_TIME_MS) ? LOW_SPEED_TIME_MS : DEFAULT_LOW_SPEED_TIME_MS
  let lastError
  let sawChecksumMismatch = false
  for (let index = 0; index < attempts.length; index++) {
    const mirror = attempts[index]
    const url = mirrorAssetUrl(mirror, tag, artifact.file)
    fs.rmSync(dest, { force: true })
    const startedAt = Date.now()
    try {
      await downloadUrl(url, dest, {
        timeout: 10 * 60 * 1000,
        connectTimeout: ranked.length > 1 ? 10_000 : 15_000,
        minSpeedBytes: mirror.url.startsWith('http://') && !process.env.AIVEOS_DOWNLOAD_MIN_SPEED ? 0 : minSpeedBytes,
        lowSpeedTimeMs,
        retries: ranked.length === 1 ? 2 : 0,
        allowHttpTest,
      })
      if (fs.statSync(dest).size !== artifact.bytes || sha256(dest) !== artifact.sha256) {
        sawChecksumMismatch = true
        fail('update_checksum_mismatch')
      }
      const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000)
      recordMirrorSuccess(stateDir, mirror.url, { bytesPerSec: artifact.bytes / elapsedSec })
      if (index > 0 && note) note(`Downloaded ${artifact.file} from ${mirror.host}`)
      return mirror
    } catch (error) {
      fs.rmSync(dest, { force: true })
      lastError = error
      recordMirrorFailure(stateDir, mirror.url, { reason: error.message })
      const next = attempts[index + 1]
      if (next && note) {
        note(`Download of ${artifact.file} from ${mirror.host} failed (${error.message}); trying ${next.host}`)
      }
    }
  }
  if (sawChecksumMismatch) fail('update_checksum_mismatch')
  throw lastError ?? new Error('feed_unreachable: all release mirrors failed')
}

export function extractArchive(archive, target, { npmPackage = false } = {}) {
  const options = { capture: true, timeout: 120_000, unset: ['TAR_OPTIONS'] }
  const names = run('tar', ['-tzf', archive], options).stdout
  const listing = run('tar', ['-tvzf', archive], options).stdout
  for (const name of names.split(/\r?\n/).filter(Boolean)) {
    if (name.includes('\\') || name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.split('/').includes('..'))
      fail('update_archive_unsafe_path')
    if (
      npmPackage &&
      (!name.startsWith('package/') ||
        name
          .replace(/\/$/, '')
          .split('/')
          .some(
            (part) =>
              !/^[\w@+.-]+$/.test(part) || part.endsWith('.') || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part),
          ))
    )
      fail('update_archive_unsafe_path')
  }
  // Release packages contain regular files and directories only. Reject links and devices before extraction.
  if (
    listing
      .split(/\r?\n/)
      .filter(Boolean)
      .some((entry) => !['-', 'd'].includes(entry[0]))
  )
    fail('update_archive_unsafe_type')
  ensureDir(target)
  const flags = npmPackage ? ['--no-same-owner', '--no-same-permissions'] : []
  run('tar', ['-xzf', archive, ...flags, '-C', target], options)
}

export function sameCommit(left, right) {
  return (
    typeof left === 'string' &&
    typeof right === 'string' &&
    COMMIT.test(left) &&
    COMMIT.test(right) &&
    (left.startsWith(right) || right.startsWith(left))
  )
}

export function validateApp(root, manifest) {
  const release = readJson(path.join(root, 'RELEASE.json'))
  const built = readJson(path.join(root, 'apps/server/dist/version.json'))
  if (
    release?.format !== 2 ||
    release.dirty !== false ||
    release.commit !== manifest.commit ||
    release.serverVersion !== manifest.serverVersion ||
    release.webVersion !== manifest.webVersion ||
    !sameCommit(built?.commit, manifest.commit) ||
    built?.version !== manifest.serverVersion ||
    built.dirty === true ||
    dependencyFingerprint(root, manifest.nodeVersion) !== manifest.dependencyFingerprint
  )
    fail('update_release_version')
  for (const file of [
    'apps/server/dist/distributed/hub.js',
    'apps/server/dist/distributed/runner.js',
    'apps/web/dist/index.html',
  ])
    if (!fs.statSync(path.join(root, file)).isFile()) fail('update_release_incomplete')
}

export function checkRequest(request, manifest, env, target) {
  if (
    request.format !== 2 ||
    path.resolve(request.installDir) !== target ||
    request.role !== env.AIVEOS_ROLE ||
    request.channel !== manifest.channel
  )
    fail('Invalid update request')
  const requested = request.target
  for (const field of ['commit', 'serverVersion', 'webVersion', 'channel', 'tag'])
    if (requested[field] !== manifest[field]) fail('The selected release has changed. Check for updates again.')
  for (const field of ['file', 'sha256', 'bytes'])
    if (requested[field] !== manifest.artifacts.app[field]) fail('The selected release asset has changed. Check again.')
}
