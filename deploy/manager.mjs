/** Independent installation and upgrade manager. Installed outside the application release tree. */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import {
  checkPort,
  ecosystemSource,
  ensureDir,
  fail,
  generatedPin,
  hasCommand,
  isWindows,
  linuxBuildCompiler,
  linuxCppCandidates,
  nativeBuildEnv,
  one,
  parseArgs,
  pm2Delete,
  pm2Describe,
  portIsFree,
  publicOrigins,
  readEnvFile,
  readJson,
  requestLoopback,
  run,
  runNpm,
  runPm2,
  sha256,
  waitForPortsFree,
  writeAtomic,
  writeEnvFile,
} from './lib/common.mjs'
import { isPidAlive, isTerminal, lockInstall, readJob, updateJob, writeJob } from './lib/job.mjs'
import {
  DEFAULT_GITHUB_SOURCE,
  DEFAULT_HEDGE_DELAY_MS,
  DEFAULT_LOW_SPEED_TIME_MS,
  DEFAULT_MIN_SPEED_BYTES,
  downloadUrl,
  fetchBuffer,
  interleaveMirrors,
  isLocalHost,
  mirrorAssetUrl,
  mirrorDirectManifestUrl,
  parseMirrorList,
  raceMirrors,
  rankMirrors,
  readMirrorHealth,
  recordMirrorFailure,
  recordMirrorSuccess,
  recordNpmRegistrySuccess,
  resolveGiteeStableTag,
  resolveMirrors,
  resolveNpmRegistries,
  sourceUrl as parseSourceUrl,
  trustedUrl as parseTrustedUrl,
} from './lib/mirrors.mjs'
import { dependencyFingerprint } from './lib/release-format.mjs'
import { registerPosixStartup } from './lib/startup-posix.mjs'
import { registerWindowsStartup } from './lib/startup-windows.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const command = process.argv[2]
const args = parseArgs(process.argv.slice(3))
const option = (name) => one(args[name])
const flag = (name) => option(name) === true || option(name) === 'true'
const noStart = flag('noStart')
const dataHome = isWindows ? process.env.LOCALAPPDATA : process.env.XDG_DATA_HOME
const defaultTarget = (role) => path.join(dataHome || path.join(os.homedir(), '.local', 'share'), 'aiveos', role)
const validChannel = (channel) => channel === 'stable' || channel === 'latest'
const json = (file, value) => writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`)
const HTTP_TEST = flag('allowHttpTest') || process.env.AIVEOS_UPDATE_ALLOW_HTTP_TEST === '1'
const isLocal = isLocalHost
const HEDGE_DELAY_MS = Number(process.env.AIVEOS_HEDGE_DELAY_MS ?? DEFAULT_HEDGE_DELAY_MS)
const MIN_SPEED_BYTES = Number(process.env.AIVEOS_DOWNLOAD_MIN_SPEED ?? DEFAULT_MIN_SPEED_BYTES)
const LOW_SPEED_TIME_MS = Number(process.env.AIVEOS_DOWNLOAD_LOW_SPEED_MS ?? DEFAULT_LOW_SPEED_TIME_MS)
const VERSION = /^\d+\.\d+\.\d+$/
const SHA = /^[a-f0-9]{64}$/
const COMMIT = /^[a-f0-9]{7,40}$/
const PORT_MIN = 24770
const PORT_MAX = 24999

const rolePorts = {
  hub: [
    ['PORT', 'port', 24770],
    ['AIVEOS_RUNNER_PORT', 'runnerPort', 24771],
    ['CODEX_PORT', 'codexPort', 24772],
    ['OPENCODE_PORT', 'opencodePort', 24773],
  ],
  runner: [
    ['AIVEOS_RUNNER_PORT', 'runnerPort', 24780],
    ['CODEX_PORT', 'codexPort', 24781],
    ['OPENCODE_PORT', 'opencodePort', 24782],
  ],
}

async function selectPorts(role) {
  if (role === 'runner' && option('port') !== undefined) fail('--port is for Hub installations. Use --runner-port.')
  const values = {}
  const used = new Set()
  const pending = []
  // Explicit settings take priority over every automatically selected port.
  for (const [key, argument, preferred] of rolePorts[role]) {
    const input = option(argument)
    if (input === undefined) {
      pending.push([key, preferred])
      continue
    }
    if (typeof input !== 'string' || !/^\d+$/.test(input)) {
      const flagName = argument.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)
      fail(`--${flagName} must be an integer port`)
    }
    const port = checkPort(Number(input), key)
    if (key !== 'PORT' && port === 3000) fail(`${key}: port 3000 is reserved for the Hub`)
    if (used.has(port)) fail('Service ports must be different')
    if (!(await portIsFree(port))) fail(`Port ${port} is already in use or unavailable`)
    used.add(port)
    values[key] = String(port)
  }
  const fallback = []
  for (const [key, preferred] of pending) {
    if (!used.has(preferred) && (await portIsFree(preferred))) {
      used.add(preferred)
      values[key] = String(preferred)
    } else fallback.push(key)
  }
  let candidate = PORT_MIN
  for (const key of fallback) {
    while (candidate <= PORT_MAX && (used.has(candidate) || !(await portIsFree(candidate)))) candidate++
    if (candidate > PORT_MAX) fail(`No free service port in ${PORT_MIN}–${PORT_MAX}`)
    values[key] = String(candidate)
    used.add(candidate++)
  }
  return values
}

function ensureLoopbackNoProxy(env) {
  const value = [
    ...new Set([
      ...[env.NO_PROXY, env.no_proxy, process.env.NO_PROXY, process.env.no_proxy].flatMap((entry) =>
        (entry ?? '')
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean),
      ),
      'localhost',
      '127.0.0.1',
      '::1',
      '[::1]',
    ]),
  ].join(',')
  const changed = env.NO_PROXY !== value || env.no_proxy !== value
  env.NO_PROXY = value
  env.no_proxy = value
  return changed
}

function trustedUrl(value) {
  return parseTrustedUrl(value, { allowHttpTest: HTTP_TEST })
}

function sourceUrl(value) {
  return parseSourceUrl(value, { allowHttpTest: HTTP_TEST })
}

function channelManifest(source, channel) {
  if (!validChannel(channel)) fail('Invalid update channel')
  return `${source}/releases/${channel === 'stable' ? 'latest/download' : 'download/latest'}/manifest.json`
}

function verifyEntry(artifact, bases) {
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
  trustedUrl(artifact.url)
}

function configuredMirrorsValue(env) {
  return env?.AIVEOS_UPDATE_MIRRORS ?? option('mirrors') ?? process.env.AIVEOS_UPDATE_MIRRORS
}

function extractPinnedTag(source, channel, pinned) {
  if (!pinned) return null
  trustedUrl(pinned)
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

async function readManifestFromMirror(mirror, source, channel, pinnedTag, publicKey, signal) {
  let manifestUrl
  if (pinnedTag) {
    manifestUrl = mirrorAssetUrl(mirror, pinnedTag, 'manifest.json')
  } else {
    const direct = mirrorDirectManifestUrl(mirror, channel)
    if (direct) {
      manifestUrl = direct
    } else if (mirror.type === 'gitee' && channel === 'stable') {
      const tag = await resolveGiteeStableTag(mirror, { signal, allowHttpTest: HTTP_TEST })
      manifestUrl = mirrorAssetUrl(mirror, tag, 'manifest.json')
    } else {
      fail('Unsupported mirror channel resolution')
    }
  }
  const raw = await fetchBuffer(manifestUrl, {
    timeout: 25_000,
    connectTimeout: 10_000,
    signal,
    allowHttpTest: HTTP_TEST,
  })
  const signature = publicKey
    ? (
        await fetchBuffer(manifestUrl.replace(/manifest\.json$/, 'manifest.sig'), {
          timeout: 25_000,
          connectTimeout: 10_000,
          signal,
          allowHttpTest: HTTP_TEST,
        })
      ).toString('utf8')
    : ''
  const manifest = validateManifest(source, channel, publicKey, raw, signature)
  if (pinnedTag && manifest.tag !== pinnedTag) fail('feed_invalid: release tag mismatch')
  return { manifest, raw: raw.toString('base64'), signature }
}

async function readManifest(source, channel, pinned, publicKey, { configuredMirrors, stateDir, note } = {}) {
  const pinnedTag = extractPinnedTag(source, channel, pinned)
  const mirrors = resolveMirrors({ source, configuredMirrors, allowHttpTest: HTTP_TEST })
  const ranked = rankMirrors(mirrors, readMirrorHealth(stateDir))
  const result = await raceMirrors(
    ranked,
    (mirror, signal) => readManifestFromMirror(mirror, source, channel, pinnedTag, publicKey, signal),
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
    (Boolean(publicKey) || HTTP_TEST) && Array.isArray(result.value.manifest.mirrors)
      ? result.value.manifest.mirrors
      : []
  const allMirrors = resolveMirrors({
    source,
    configuredMirrors,
    manifestMirrors: trustedManifestMirrors,
    allowHttpTest: HTTP_TEST,
  })
  return { ...result.value, winningMirror: result.mirror, mirrors: allMirrors }
}

function validateManifest(source, channel, publicKey, raw, signature) {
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
    for (const entry of manifest.mirrors) trustedUrl(entry)
  }
  const bases = [`${source}/releases/download/${manifest.tag}`]
  if (sourceParsed.hostname === 'gitee.com') {
    bases.push(`https://github.com/${expectedRepo}/releases/download/${manifest.tag}`)
  }
  verifyEntry(manifest.artifacts?.app, bases)
  verifyEntry(manifest.artifacts?.manager, bases)
  for (const native of Object.values(manifest.artifacts?.native ?? {})) verifyEntry(native, bases)
  return manifest
}

async function download(artifact, dest, downloadCtx = {}) {
  const { tag, mirrors = [], preferredUrl, stateDir, note } = downloadCtx
  if (!mirrors.length || !tag) {
    await downloadUrl(artifact.url, dest, { timeout: 10 * 60 * 1000, allowHttpTest: HTTP_TEST })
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
        allowHttpTest: HTTP_TEST,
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

function extract(archive, target) {
  const names = run('tar', ['-tzf', archive], { capture: true }).stdout
  const listing = run('tar', ['-tvzf', archive], { capture: true }).stdout
  for (const name of names.split(/\r?\n/).filter(Boolean)) {
    if (name.includes('\\') || name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.split('/').includes('..'))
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
  run('tar', ['-xzf', archive, '-C', target])
}

function sameCommit(left, right) {
  return (
    typeof left === 'string' &&
    typeof right === 'string' &&
    COMMIT.test(left) &&
    COMMIT.test(right) &&
    (left.startsWith(right) || right.startsWith(left))
  )
}

function validateApp(root, manifest) {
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

function ensureBuildTools(options, note, preparing) {
  if (process.platform !== 'linux') return
  const needsCpp20 = Number(process.versions.node.split('.')[0]) >= 24
  const hasCompiler = process.env.CXX || hasCommand('g++') || (needsCpp20 && linuxCppCandidates.some(hasCommand))
  if (!hasCommand('python3') || !hasCommand('make') || !hasCompiler) {
    if (preparing) fail('update_build_tools_missing')
    installBuildTools()
  }
  if (needsCpp20) {
    const { CXX } = linuxBuildCompiler()
    if (CXX) {
      note(`Building native dependencies with ${CXX}`)
      options.env.CXX = CXX
    }
  }
}

function installBuildTools() {
  const managers = [
    ['apt-get', ['install', '-y', 'build-essential', 'python3']],
    ['dnf', ['install', '-y', 'gcc-c++', 'make', 'python3']],
    ['yum', ['install', '-y', 'gcc-c++', 'make', 'python3']],
    ['apk', ['add', '--no-cache', 'build-base', 'python3']],
  ]
  const manager = managers.find(([name]) => hasCommand(name))
  const root = process.getuid?.() === 0
  if (!manager || (!root && !hasCommand('sudo'))) fail('Linux native build requires python3, make and g++')
  const exec = (argv) => (root ? run(manager[0], argv) : run('sudo', [manager[0], ...argv]))
  if (manager[0] === 'apt-get') exec(['update'])
  exec(manager[1])
}

const WORKSPACES = ['apps/server', 'apps/web', 'packages/protocol']
const PROTOCOL_SOURCE = 'packages/protocol/src'

function linkDirectory(source, link) {
  fs.mkdirSync(path.dirname(link), { recursive: true })
  fs.symlinkSync(source, link, isWindows ? 'junction' : 'dir')
}

function existingEntries(root, prefix) {
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && (entry.name === prefix || entry.name.startsWith(`${prefix}-`)))
    .map((entry) => path.join(root, entry.name))
}

function protocolRuntimeFingerprint(directory) {
  if (!fs.existsSync(directory)) return '[]'
  const modules = fs
    .readdirSync(directory, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.[cm]?js$/.test(entry.name))
    .map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name)))
    .sort()
  return JSON.stringify(modules.map((file) => [file, sha256(path.join(directory, file))]))
}

function probeDependencies(dir) {
  if (!fs.existsSync(path.join(dir, 'apps', 'server'))) return false
  // The installed workspace link must resolve to the runtime modules shipped with this release.
  if (
    protocolRuntimeFingerprint(path.join(dir, PROTOCOL_SOURCE)) !==
    protocolRuntimeFingerprint(path.join(dir, 'node_modules/@aiveos/protocol/src'))
  )
    return false
  return (
    run(
      process.execPath,
      [
        '-e',
        "require('node-pty'); require.resolve('@openai/codex/package.json'); require.resolve('toml-eslint-parser')",
      ],
      {
        cwd: path.join(dir, 'apps', 'server'),
        capture: true,
        allowFailure: true,
      },
    ).status === 0
  )
}

const NPM_ENV = {
  unset: ['NODE_ENV', 'npm_config_production', 'npm_config_omit', 'npm_config_build_from_source', 'npm_config_prefix'],
}

function runNpmWithMirrorFallback(npmArgs, options = {}, { stateDir, env = {}, note } = {}) {
  const mergedEnv = { ...process.env, ...env }
  const registries = resolveNpmRegistries({ env: mergedEnv, health: readMirrorHealth(stateDir) })
  let lastError
  for (let index = 0; index < registries.length; index++) {
    const registry = registries[index]
    const isDefaultRegistry =
      registry === 'https://registry.npmjs.org' &&
      index === 0 &&
      !mergedEnv.AIVEOS_NPM_REGISTRY &&
      !mergedEnv.npm_config_registry
    const attemptArgs = isDefaultRegistry ? npmArgs : [...npmArgs, `--registry=${registry}`]
    const attemptOptions = isDefaultRegistry
      ? options
      : { ...options, env: { ...options.env, npm_config_registry: registry } }
    try {
      const result = runNpm(attemptArgs, attemptOptions)
      if (registries.length > 1) recordNpmRegistrySuccess(stateDir, registry)
      if (index > 0 && note) note(`npm succeeded via fallback registry ${registry}`)
      return result
    } catch (error) {
      lastError = error
      const next = registries[index + 1]
      if (next && note) {
        note(`npm ${npmArgs[0]} failed with ${registry} (${error.message}); retrying via ${next}`)
      }
    }
  }
  throw lastError
}

async function prepareDependencies(target, app, manifest, temp, note, preparing, downloadCtx = {}) {
  const fingerprint = crypto
    .createHash('sha256')
    .update([manifest.dependencyFingerprint, process.versions.node, process.platform, process.arch].join(':'))
    .digest('hex')
  const cacheRoot = path.join(target, 'dependencies')
  ensureDir(cacheRoot)
  const entries = existingEntries(cacheRoot, fingerprint)
  // Published dependency fingerprints cover package manifests. Workspace modules can change between builds.
  const protocol = path.join(app, PROTOCOL_SOURCE)
  const runtimeFingerprint = protocolRuntimeFingerprint(protocol)
  for (const entry of entries) {
    if (
      readJson(path.join(entry, 'ready.json'))?.fingerprint === fingerprint &&
      protocolRuntimeFingerprint(path.join(entry, PROTOCOL_SOURCE)) === runtimeFingerprint &&
      probeDependencies(entry)
    )
      return entry
  }
  // Damaged caches may be referenced by an active or previous release. Build a fresh copy.
  const cache = path.join(cacheRoot, entries.length ? `${fingerprint}-${crypto.randomUUID()}` : fingerprint)
  // npm writes absolute workspace junctions on Windows and native binaries may
  // prevent directory renames. An unpublished directory remains invisible to
  // releases until its ready marker has been written.
  fs.mkdirSync(cache)
  const stage = cache
  try {
    for (const rel of [
      'package.json',
      'package-lock.json',
      'apps/server/package.json',
      'apps/web/package.json',
      'packages/protocol/package.json',
    ]) {
      const destination = path.join(stage, rel)
      fs.mkdirSync(path.dirname(destination), { recursive: true })
      fs.copyFileSync(path.join(app, rel), destination)
    }
    if (fs.existsSync(protocol)) fs.cpSync(protocol, path.join(stage, PROTOCOL_SOURCE), { recursive: true })
    const native = manifest.artifacts.native?.[`${process.platform}-${process.arch}`]
    const lock = readJson(path.join(stage, 'package-lock.json'))
    const canUsePrebuilt =
      native?.nodeAbi === process.versions.modules &&
      native.nodePtyVersion === lock?.packages?.['node_modules/node-pty']?.version
    const options = { cwd: stage, ...NPM_ENV, env: nativeBuildEnv() }
    if (!canUsePrebuilt) ensureBuildTools(options, note, preparing)
    note('Installing locked runtime dependencies from npm')
    runNpmWithMirrorFallback(
      [
        'ci',
        '--omit=dev',
        '--include=optional',
        '--workspace=@aiveos/server',
        '--include-workspace-root',
        '--no-audit',
        '--no-fund',
        ...(canUsePrebuilt ? ['--ignore-scripts'] : []),
      ],
      options,
      { stateDir: downloadCtx.stateDir, env: downloadCtx.env, note },
    )
    if (canUsePrebuilt) {
      const archive = path.join(temp, native.file)
      await download(native, archive, downloadCtx)
      extract(archive, stage)
      runNpm(['rebuild', '@opencode/cli'], options)
      if (!probeDependencies(stage)) {
        note('Building node-pty locally for this Node.js or Linux distribution')
        ensureBuildTools(options, note, preparing)
        runNpm(['rebuild', 'node-pty'], options)
      }
    }
    if (!probeDependencies(stage)) fail('Runtime dependency validation failed')
    json(path.join(cache, 'ready.json'), { fingerprint, ...(preparing ? { preparedOnly: true } : {}) })
    return cache
  } catch (error) {
    fs.rmSync(cache, { recursive: true, force: true })
    throw error
  }
}

async function stageApp(target, manifest, temp, phase, note, mode = 'online', downloadCtx = {}) {
  const artifact = manifest.artifacts.app
  const releaseRoot = path.join(target, 'releases')
  ensureDir(releaseRoot)
  const entries = existingEntries(releaseRoot, artifact.sha256)
  for (const entry of entries) {
    if (readJson(path.join(entry, '.ready.json'))?.sha256 === artifact.sha256 && probeDependencies(entry)) {
      try {
        validateApp(entry, manifest)
        return entry
      } catch {
        // A modified release must be downloaded again without disturbing a running process.
      }
    }
  }
  if (mode === 'prepared') fail('update_not_prepared')
  const dir = path.join(releaseRoot, entries.length ? `${artifact.sha256}-${crypto.randomUUID()}` : artifact.sha256)
  const archive = path.join(temp, artifact.file)
  phase('downloading')
  const usedMirror = await download(artifact, archive, downloadCtx)
  const nextCtx = usedMirror ? { ...downloadCtx, preferredUrl: usedMirror.url } : downloadCtx
  phase('verifying')
  fs.mkdirSync(dir)
  const stage = dir
  try {
    phase('extracting')
    extract(archive, stage)
    validateApp(stage, manifest)
    phase('installing')
    const dependencies = await prepareDependencies(target, stage, manifest, temp, note, mode === 'prepare', nextCtx)
    for (const workspace of ['', ...WORKSPACES]) {
      const modules = path.join(workspace, 'node_modules')
      const source = path.join(dependencies, modules)
      if (fs.existsSync(source)) linkDirectory(source, path.join(stage, modules))
    }
    if (!probeDependencies(stage)) fail('Prepared application dependencies are invalid')
    json(path.join(stage, '.ready.json'), {
      sha256: artifact.sha256,
      dependencies,
      ...(mode === 'prepare' ? { preparedOnly: true } : {}),
    })
    return dir
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true })
    throw error
  }
}

// A stable entry point can launch a newer manager version without replacing files
// used by the current worker. Keep the manager's modules outside releases/.
const LAUNCHER = `import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
const dir = path.dirname(fileURLToPath(import.meta.url))
const current = JSON.parse(fs.readFileSync(path.join(dir, 'current.json'),'utf8'))
if (!/^[a-f0-9]{64}$/.test(current.sha256)) throw new Error('Invalid manager pointer')
const version = current.directory ?? current.sha256
if (version !== current.sha256 && !new RegExp('^'+current.sha256+'-[a-f0-9-]{36}$').test(version)) throw new Error('Invalid manager directory')
await import(pathToFileURL(path.join(dir,'versions',version,'manager.mjs')).href)
`

async function stageManager(target, manifest, temp, mode = 'online', downloadCtx = {}) {
  const artifact = manifest.artifacts.manager
  const root = path.join(target, 'manager')
  const versions = path.join(root, 'versions')
  ensureDir(versions)
  const entries = existingEntries(versions, artifact.sha256)
  let dir = entries.find(
    (entry) =>
      run(process.execPath, [path.join(entry, 'manager.mjs'), '--version'], { capture: true, allowFailure: true })
        .status === 0,
  )
  if (!dir) {
    if (mode === 'prepared') fail('update_not_prepared')
    dir = path.join(versions, entries.length ? `${artifact.sha256}-${crypto.randomUUID()}` : artifact.sha256)
    const archive = path.join(temp, artifact.file)
    await download(artifact, archive, downloadCtx)
    const stage = fs.mkdtempSync(path.join(versions, '.staging-'))
    try {
      extract(archive, stage)
      run(process.execPath, [path.join(stage, 'manager.mjs'), '--version'], { capture: true })
      fs.renameSync(stage, dir)
    } finally {
      fs.rmSync(stage, { recursive: true, force: true })
    }
  }
  if (mode !== 'prepare' && !fs.existsSync(path.join(root, 'manager.mjs')))
    writeAtomic(path.join(root, 'manager.mjs'), LAUNCHER)
  return { sha256: artifact.sha256, directory: path.basename(dir) }
}

function preparedFile(stateDir, channel) {
  if (!validChannel(channel)) fail('Invalid update channel')
  return path.join(stateDir, `update-prepared-${channel}.json`)
}

function preparedManifest(file, source, channel, publicKey, active) {
  try {
    const saved = readJson(file)
    if (
      saved?.format === 1 &&
      saved.source === source &&
      saved.publicKey === publicKey &&
      SHA.test(active?.appSha256) &&
      saved.base === active.appSha256 &&
      saved.runtime === `${process.platform}:${process.arch}:${process.versions.node}`
    ) {
      return validateManifest(source, channel, publicKey, Buffer.from(saved.raw, 'base64'), saved.signature)
    }
  } catch {
    // A damaged or superseded cache must be prepared again before use.
  }
  fs.rmSync(file, { force: true })
  fail('update_not_prepared')
}

function prunePrepared(target, stateDir) {
  const active = readJson(path.join(target, 'active-release.json'))
  const releaseRoot = path.join(target, 'releases')
  const dependencyRoot = path.join(target, 'dependencies')
  const protectedApps = new Set([active?.active, active?.previous])
  for (const channel of ['stable', 'latest']) {
    const name = readJson(preparedFile(stateDir, channel))?.directory
    if (typeof name === 'string') protectedApps.add(path.join(releaseRoot, name))
  }
  const cacheDirectories = (root) =>
    fs
      .readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^[a-f0-9]{64}(?:-[a-f0-9-]{36})?$/.test(entry.name))
      .map((entry) => path.join(root, entry.name))
  const referenced = new Set()
  let unknownDependencies = false
  for (const dir of cacheDirectories(releaseRoot)) {
    const marker = readJson(path.join(dir, '.ready.json'))
    if (marker?.preparedOnly === true && !protectedApps.has(dir)) fs.rmSync(dir, { recursive: true, force: true })
    else if (marker?.dependencies) referenced.add(marker.dependencies)
    else if (protectedApps.has(dir)) unknownDependencies = true
  }
  if (!unknownDependencies && fs.existsSync(dependencyRoot)) {
    for (const dir of cacheDirectories(dependencyRoot)) {
      if (!referenced.has(dir) && readJson(path.join(dir, 'ready.json'))?.preparedOnly === true)
        fs.rmSync(dir, { recursive: true, force: true })
    }
  }
}

async function prepareUpdate(target, env, source, channel, publicKey) {
  const envFile = path.join(target, 'aiveos.env')
  const stateDir = env.AIVEOS_STATE_DIR
  const expected = option('sha256')
  if (!stateDir || typeof expected !== 'string' || !SHA.test(expected)) fail('Invalid preparation target')
  const file = preparedFile(stateDir, channel)
  lockInstall(target)
  const job = readJob(path.join(stateDir, 'update-job.json'))
  if (
    JSON.stringify(readEnvFile(envFile)) !== JSON.stringify(env) ||
    fs.existsSync(path.join(target, 'transaction.json')) ||
    (job && !isTerminal(job.status) && (isPidAlive(job.workerPid) || Date.now() - job.startedAt < 120_000))
  )
    fail('update_running')
  const active = readJson(path.join(target, 'active-release.json'))
  if (!SHA.test(active?.appSha256)) fail('Active release metadata is missing')
  if (active.channel === channel && active.appSha256 === expected) return
  preparePm2(target, env, 'prepared')
  const { manifest, raw, signature, winningMirror, mirrors } = await readManifest(
    source,
    channel,
    undefined,
    publicKey,
    {
      configuredMirrors: configuredMirrorsValue(env),
      stateDir,
      note: console.log,
    },
  )
  if (manifest.artifacts.app.sha256 !== expected) fail('update_target_changed')
  const downloadCtx = {
    tag: manifest.tag,
    mirrors,
    preferredUrl: winningMirror?.url,
    stateDir,
    note: console.log,
    env,
  }
  const temp = fs.mkdtempSync(path.join(target, '.update-'))
  try {
    const dir = await stageApp(target, manifest, temp, () => {}, console.log, 'prepare', downloadCtx)
    await stageManager(target, manifest, temp, 'prepare', downloadCtx)
    json(file, {
      format: 1,
      source,
      publicKey,
      base: active.appSha256,
      runtime: `${process.platform}:${process.arch}:${process.versions.node}`,
      raw,
      signature,
      directory: path.basename(dir),
    })
    // Reclamation is best effort when antivirus or another reader holds a file.
    try {
      prunePrepared(target, stateDir)
    } catch (error) {
      console.error(`Could not remove superseded prepared updates: ${error.message}`)
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
}

async function question(prompt, secret = false) {
  if (flag('nonInteractive') || !process.stdin.isTTY)
    fail('Interactive input is unavailable. Supply command-line options.')
  const output = secret
    ? new Writable({
        write(_chunk, _encoding, done) {
          done()
        },
      })
    : process.stdout
  if (secret) process.stdout.write(prompt)
  try {
    return await new Promise((resolve, reject) => {
      const reader = readline.createInterface({ input: process.stdin, output, terminal: true, historySize: 0 })
      let answered = false
      reader.on('SIGINT', () => reader.close())
      reader.on('close', () => {
        if (!answered) reject(new Error('Installation cancelled'))
      })
      reader.question(secret ? '' : prompt, (answer) => {
        answered = true
        reader.close()
        resolve(answer.trim())
      })
    })
  } finally {
    if (secret) process.stdout.write('\n')
  }
}

async function initialEnv(target, role, source, channel) {
  if (role === 'hub' && process.getuid?.() === 0 && !flag('allowRoot'))
    fail('Install as a normal user, or pass --allow-root')
  const data = path.join(target, 'data')
  const stateDir = path.join(data, role === 'hub' ? 'hub' : 'state')
  const env = {
    AIVEOS_ROLE: role,
    AIVEOS_INSTALL_DIR: target,
    AIVEOS_PM2_NAME: String(
      option('pm2Name') ?? (role === 'hub' ? 'aiveos' : option('hostedUrl') ? 'aiveos-hosted-runner' : 'aiveos-runner'),
    ),
    AIVEOS_STATE_DIR: stateDir,
    AIVEOS_TERMINAL: flag('noTerminal') ? 'off' : 'on',
    AIVEOS_LOG: 'info',
    AIVEOS_MANAGER: path.join(target, 'manager', 'manager.mjs'),
    AIVEOS_UPDATE_SOURCE: source,
    ...(option('mirrors') || process.env.AIVEOS_UPDATE_MIRRORS
      ? { AIVEOS_UPDATE_MIRRORS: String(option('mirrors') ?? process.env.AIVEOS_UPDATE_MIRRORS) }
      : {}),
    ...(process.env.AIVEOS_NPM_REGISTRY ? { AIVEOS_NPM_REGISTRY: process.env.AIVEOS_NPM_REGISTRY } : {}),
    ...(process.env.AIVEOS_NPM_MIRROR ? { AIVEOS_NPM_MIRROR: process.env.AIVEOS_NPM_MIRROR } : {}),
    AIVEOS_UPDATE_CHANNEL: channel,
    AIVEOS_UPDATE: 'on',
    ...(HTTP_TEST ? { AIVEOS_UPDATE_ALLOW_HTTP_TEST: '1' } : {}),
    NODE_USE_ENV_PROXY: '1',
    PM2_HOME: isWindows ? process.env.PM2_HOME || path.join(os.homedir(), '.pm2') : path.join(target, 'manager', 'pm2'),
  }
  const workspace = option('workspace')
  if (workspace !== undefined) {
    const directory = path.resolve(String(workspace))
    if (!fs.statSync(directory).isDirectory()) fail('Invalid workspace')
    env.AIVEOS_WORKDIR = directory
  }
  if (!/^[A-Za-z0-9_-]+$/.test(env.AIVEOS_PM2_NAME)) fail('Invalid PM2 name')
  Object.assign(env, await selectPorts(role))
  if (role === 'hub') {
    const tls = flag('tls')
    Object.assign(env, {
      AIVEOS_HOST: '0.0.0.0',
      AIVEOS_DEFAULT_RUNNER: 'on',
      AIVEOS_DEFAULT_RUNNER_ID: 'local',
      AIVEOS_DEFAULT_RUNNER_STATE_DIR: path.join(data, 'default-runner'),
      AIVEOS_RUNNERS_FILE: path.join(data, 'runners', 'runners.json'),
      AIVEOS_HUB_TLS: tls ? 'on' : 'off',
      AIVEOS_SECURE_COOKIE: tls ? '1' : '0',
    })
    const pin = option('pinFile')
      ? fs.readFileSync(path.resolve(String(option('pinFile'))), 'utf8').trim()
      : option('pin')
    if (pin) env.AIVEOS_PIN = String(pin)
    if (tls) {
      const certDir = path.join(data, 'certs')
      env.AIVEOS_HUB_TLS_CERT_FILE = path.join(certDir, 'hub-cert.pem')
      env.AIVEOS_HUB_TLS_KEY_FILE = path.join(certDir, 'hub-key.pem')
      env.AIVEOS_HUB_CA_FILE = path.join(certDir, 'ca.pem')
      const files = [env.AIVEOS_HUB_TLS_CERT_FILE, env.AIVEOS_HUB_TLS_KEY_FILE, env.AIVEOS_HUB_CA_FILE]
      if (!files.every((file) => fs.existsSync(file))) {
        const hosts = [args.publicHost ?? []].flat().map((host) => `--san=${host}`)
        run(process.execPath, [path.join(HERE, 'scripts', 'generate-hub-certs.mjs'), `--out=${certDir}`, ...hosts])
      }
    }
    if (option('publicOrigin')) env.AIVEOS_PUBLIC_ORIGIN = String(option('publicOrigin'))
    else if (tls) env.AIVEOS_PUBLIC_ORIGIN = publicOrigins(Number(env.PORT), [], 'https').join(',')
  } else if (option('hostedUrl')) {
    const endpoint = new URL(String(option('hostedUrl')))
    if (
      (endpoint.protocol !== 'https:' && !(HTTP_TEST && isLocal(endpoint) && endpoint.protocol === 'http:')) ||
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash ||
      endpoint.pathname !== '/'
    )
      fail('Invalid hosted Runner address')
    if (!option('runnerTokenFile')) fail('Hosted pairing requires --runner-token-file')
    const credential = fs.readFileSync(path.resolve(String(option('runnerTokenFile'))), 'utf8').trim()
    const pair = /^([a-f0-9-]{36}):([a-f0-9]{64})$/.exec(credential)
    if (!pair) fail('Invalid hosted Runner pairing code')
    ensureDir(data)
    const pairingFile = path.join(data, 'hosted-runner.json')
    const prior = readJson(pairingFile)
    const secret =
      prior?.endpoint === endpoint.origin && prior.runnerId === pair[1] && SHA.test(prior.secret)
        ? prior.secret
        : crypto.randomBytes(32).toString('hex')
    json(pairingFile, { endpoint: endpoint.origin, runnerId: pair[1], secret })
    const response = await fetch(new URL('/api/hosted/pair', endpoint), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: pair[1], code: pair[2], secret }),
      signal: AbortSignal.timeout(15_000),
      redirect: 'error',
    })
    if (!response.ok) fail('Hosted Runner pairing failed. Check the pairing code and try again.')
    env.AIVEOS_HOSTED_PAIRING_FILE = pairingFile
    env.AIVEOS_RUNNER_ID = pair[1]
  } else {
    const address = String(option('hubUrl') ?? (await question('Hub address: ')))
    const url = new URL(address.includes('://') ? address : `ws://${address}`)
    if (url.protocol === 'http:') url.protocol = 'ws:'
    if (url.protocol === 'https:') url.protocol = 'wss:'
    if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password) fail('Invalid Hub address')
    const credential = option('runnerTokenFile')
      ? fs.readFileSync(path.resolve(String(option('runnerTokenFile'))), 'utf8').trim()
      : await question('Connection token (ID:token or token): ', true)
    const pair = /^([A-Za-z0-9_-]{1,64}):([^\r\n]+)$/.exec(credential)
    const token = pair?.[2] ?? credential
    const id = String(option('runnerId') ?? pair?.[1] ?? (await question('Runner ID: ')))
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || (pair && pair[1] !== id) || token.length < 32 || /\s/.test(token))
      fail('Invalid Runner connection credential')
    env.AIVEOS_HUB_URL = `${url.protocol}//${url.host}`
    env.AIVEOS_RUNNER_ID = id
    env.AIVEOS_RUNNER_TOKEN = token
    let ca = option('hubCa')
    if (!ca && !flag('nonInteractive') && url.protocol === 'wss:' && process.stdin.isTTY)
      ca = await question('Private CA certificate path (Enter for public CA): ')
    if (ca) {
      const cert = path.join(data, 'hub-ca.pem')
      ensureDir(data)
      fs.copyFileSync(path.resolve(String(ca)), cert)
      env.AIVEOS_HUB_CA_FILE = cert
    }
  }
  ensureDir(stateDir)
  return env
}

function servicePorts(env) {
  return [
    ...(env.AIVEOS_ROLE === 'hub' ? [Number(env.PORT)] : []),
    Number(env.AIVEOS_RUNNER_PORT),
    Number(env.CODEX_PORT),
    Number(env.OPENCODE_PORT),
  ]
}

function requireInstallationAccount(target, env) {
  const uid = process.getuid?.()
  if (uid === undefined) return
  // Updates atomically replace aiveos.env. The data directory retains the
  // installation's owner even if a previous attempt rewrote that file.
  const state =
    env.AIVEOS_STATE_DIR && path.isAbsolute(env.AIVEOS_STATE_DIR)
      ? fs.statSync(env.AIVEOS_STATE_DIR, { throwIfNoEntry: false })
      : undefined
  const owner =
    state?.uid ??
    fs.statSync(path.join(target, 'data'), { throwIfNoEntry: false })?.uid ??
    fs.statSync(path.join(target, 'aiveos.env'), { throwIfNoEntry: false })?.uid
  if (owner !== undefined && owner !== uid) {
    fail(`Run this command as the original AiveOS installation account (UID ${owner}).`)
  }
}

function preparePm2(target, env, mode = 'online', note = console.log) {
  const prefix = path.join(target, 'manager', 'tools')
  process.env.npm_config_prefix = prefix
  process.env.PM2_HOME = env.PM2_HOME
  const bin = path.join(prefix, ...(isWindows ? [] : ['lib']), 'node_modules', 'pm2', 'bin', 'pm2')
  if (!noStart && !fs.existsSync(bin)) {
    if (mode === 'prepared') fail('update_not_prepared')
    runNpmWithMirrorFallback(
      ['install', '-g', '--prefix', prefix, 'pm2@6', '--no-audit', '--no-fund'],
      {},
      {
        stateDir: env.AIVEOS_STATE_DIR,
        env,
        note,
      },
    )
  }
  env.AIVEOS_PM2_BIN = bin
  env.npm_config_prefix = prefix
  if (!noStart && !fs.existsSync(bin)) fail('PM2 installation failed')
  if (!noStart) {
    const existing = pm2Describe(env.AIVEOS_PM2_NAME, pm2Options(target, env))
    const owner = existing?.pm2_env?.AIVEOS_INSTALL_DIR ?? existing?.pm2_env?.env?.AIVEOS_INSTALL_DIR
    if (existing && (!owner || path.relative(target, owner))) fail('PM2 app name belongs to another installation')
  }
}

async function getHealth(env) {
  const hub = env.AIVEOS_ROLE === 'hub'
  const tls = hub && env.AIVEOS_HUB_TLS === 'on'
  const port = Number(hub ? env.PORT : env.AIVEOS_RUNNER_PORT)
  const url = `${tls ? 'https' : 'http'}://127.0.0.1:${port}${hub ? '/api/hub' : '/api/manager-health'}`
  const response = await requestLoopback(url, tls ? env.AIVEOS_HUB_CA_FILE : undefined, 3000)
  return { status: response.status, result: response.status === 200 ? JSON.parse(response.body) : null }
}

function pm2Options(target, env) {
  return { cwd: target, bin: env.AIVEOS_PM2_BIN, env: { PM2_HOME: env.PM2_HOME } }
}

function startService(target, env, dir, options = pm2Options(target, env)) {
  runPm2(['start', path.join(target, 'ecosystem.config.cjs'), '--update-env'], options)
  const app = pm2Describe(env.AIVEOS_PM2_NAME, options)
  if (!app || path.relative(dir, app.pm2_env?.pm_cwd ?? '') !== '')
    fail('PM2 did not start the expected application release')
}

async function healthy(env, release, timeout = 60000) {
  const deadline = Date.now() + timeout
  let connected = 0
  let lastProbe = 'No health response'
  while (Date.now() < deadline) {
    try {
      const { status, result } = await getHealth(env)
      const ok =
        env.AIVEOS_ROLE === 'hub'
          ? result?.mode === 'hub' && result.defaultRunnerOnline === true
          : result?.ok === true && result.runnerConnected === true
      const versionMatches =
        result?.build?.version === release.serverVersion && sameCommit(result?.build?.commit, release.commit)
      if (ok && versionMatches) {
        // Observe two consecutive successful health checks before committing the transaction.
        if (++connected >= 2) return
      } else {
        connected = 0
        lastProbe =
          status !== 200
            ? `HTTP ${status}`
            : !versionMatches
              ? 'unexpected build version or commit'
              : 'Runner is not connected'
      }
    } catch (error) {
      connected = 0
      lastProbe =
        typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code)
          ? error.code
          : 'invalid or missing health response'
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  fail(
    `Updated service did not become healthy with the expected commit (${lastProbe}). Logs: ${path.join(env.AIVEOS_INSTALL_DIR, 'data', 'logs', 'stderr.log')}`,
  )
}

function ecosystem(target, dir, env) {
  const logs = path.join(target, 'data', 'logs')
  ensureDir(logs)
  return ecosystemSource({
    name: env.AIVEOS_PM2_NAME,
    cwd: dir,
    script: `apps/server/dist/distributed/${env.AIVEOS_ROLE}.js`,
    envFile: path.join(target, 'aiveos.env'),
    outFile: path.join(logs, 'stdout.log'),
    errorFile: path.join(logs, 'stderr.log'),
  })
}

const readText = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null)
const restoreFile = (file, data) => (data === null ? fs.rmSync(file, { force: true }) : writeAtomic(file, data))

async function switchRelease(target, dir, env, manifest, managerVersion, phase) {
  const name = env.AIVEOS_PM2_NAME
  const pm2 = pm2Options(target, env)
  const appMarker = path.join(dir, '.ready.json')
  const marker = readJson(appMarker)
  if (marker?.preparedOnly === true) {
    delete marker.preparedOnly
    json(appMarker, marker)
  }
  const files = ['aiveos.env', 'ecosystem.config.cjs', 'active-release.json', 'manager/current.json']
  const old = Object.fromEntries(files.map((file) => [file, readText(path.join(target, file))]))
  const previous = old['active-release.json'] ? JSON.parse(old['active-release.json']) : null
  const journal = path.join(target, 'transaction.json')
  json(journal, { old, previous })
  try {
    phase('restarting')
    if (!noStart && previous) pm2Delete(name, pm2)
    if (!noStart) await waitForPortsFree(servicePorts(env))
    writeEnvFile(path.join(target, 'aiveos.env'), env)
    const file = path.join(target, 'ecosystem.config.cjs')
    writeAtomic(file, ecosystem(target, dir, env))
    if (!noStart) {
      startService(target, env, dir)
      phase('healthcheck')
      await healthy(env, manifest)
    }
    json(path.join(target, 'active-release.json'), {
      active: dir,
      previous: previous?.active === dir ? previous.previous : (previous?.active ?? null),
      commit: manifest.commit,
      serverVersion: manifest.serverVersion,
      webVersion: manifest.webVersion,
      channel: manifest.channel,
      tag: manifest.tag,
      generatedAt: manifest.generatedAt,
      appSha256: manifest.artifacts.app.sha256,
      manager: noStart ? 'none' : 'pm2',
      updatedAt: Date.now(),
    })
    json(path.join(target, 'manager', 'current.json'), managerVersion)
    if (!noStart) runPm2(['save'], pm2)
    fs.rmSync(journal, { force: true })
    phase('done', 'succeeded')
  } catch (error) {
    phase('rolling_back')
    try {
      if (!noStart) pm2Delete(name, pm2)
      for (const file of files) restoreFile(path.join(target, file), old[file])
      if (!noStart && previous && old['ecosystem.config.cjs']) {
        await waitForPortsFree(servicePorts(env))
        const previousEnv = readEnvFile(path.join(target, 'aiveos.env'))
        startService(target, previousEnv, previous.active)
        await healthy(previousEnv, previous)
        runPm2(['save'], pm2Options(target, previousEnv))
      }
      fs.rmSync(journal, { force: true })
      phase(previous ? 'rolled_back' : 'failed', previous ? 'rolled_back' : 'failed', error.message)
    } catch (rollbackError) {
      phase('failed', 'failed', 'rollback_failed')
      throw new Error(`Upgrade and rollback failed: ${error.message}; ${rollbackError.message}`)
    }
    throw error
  }
}

async function recover(target, env, restart = !noStart) {
  const file = path.join(target, 'transaction.json')
  const journal = readJson(file)
  if (!journal) return
  // The transaction's final marker was never removed. Restore the last committed release.
  if (restart && env?.AIVEOS_PM2_NAME) pm2Delete(env.AIVEOS_PM2_NAME, pm2Options(target, env))
  for (const name of ['aiveos.env', 'ecosystem.config.cjs', 'active-release.json', 'manager/current.json'])
    restoreFile(path.join(target, name), journal.old[name])
  if (restart && journal.previous && journal.old['ecosystem.config.cjs']) {
    const previousEnv = readEnvFile(path.join(target, 'aiveos.env'))
    await waitForPortsFree(servicePorts(previousEnv))
    startService(target, previousEnv, journal.previous.active)
    await healthy(previousEnv, journal.previous)
    runPm2(['save'], pm2Options(target, previousEnv))
  }
  fs.rmSync(file, { force: true })
}

async function registerStartup(target, env, managerVersion, note) {
  if (noStart) return
  try {
    const versionDir = path.join(target, 'manager', 'versions', managerVersion.directory)
    const platformModule = isWindows ? 'startup-windows.mjs' : 'startup-posix.mjs'
    // Older release managers lack the startup command. Retain the last launcher
    // when downgrading, so it can still start the downgraded application.
    if (!fs.existsSync(path.join(versionDir, 'lib', platformModule))) return
    const launcher = `const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const target = path.dirname(__dirname)
const logs = path.join(target, 'data', 'logs')
fs.mkdirSync(logs, { recursive: true, mode: 0o700 })
const log = fs.openSync(path.join(logs, 'startup.log'), 'w', 0o600)
try {
  process.env.PATH = ${JSON.stringify(process.env.PATH || '')}
  const args = [path.join(__dirname, 'versions', ${JSON.stringify(managerVersion.directory)}, 'manager.mjs'), 'startup', '--target=' + target]
  const result = spawnSync(process.execPath, args, { cwd: target, stdio: ['ignore', log, log], windowsHide: true })
  if (result.error) fs.writeSync(log, result.error.message + '\\n')
  process.exitCode = result.status ?? 1
} finally {
  fs.closeSync(log)
}
`
    writeAtomic(path.join(target, 'manager', 'startup.cjs'), launcher)
    const register = isWindows ? registerWindowsStartup : registerPosixStartup
    const startup = await register({
      target,
      name: env.AIVEOS_PM2_NAME,
      node: process.execPath,
      uid: process.getuid?.(),
    })
    if (startup.mode === 'boot') note('Automatic start registered for system boot.')
    else if (startup.mode === 'login') note('Automatic start registered for user sign-in.')
    else note('Automatic start could not be registered.')
    if (startup.detail) note(startup.detail)
  } catch (error) {
    note(`Automatic start could not be registered (${error.message}).`)
  }
}

async function startInstalledService(target) {
  if (typeof option('target') !== 'string' || !fs.existsSync(target))
    fail('--target must identify an existing installation')
  const envFile = path.join(target, 'aiveos.env')
  requireInstallationAccount(target, readEnvFile(envFile))
  lockInstall(target)
  await recover(target, undefined, false)
  const env = readEnvFile(envFile)
  const release = readJson(path.join(target, 'active-release.json'))
  if (release?.manager === 'none') return
  if (
    release?.manager !== 'pm2' ||
    !env.AIVEOS_INSTALL_DIR ||
    path.relative(target, env.AIVEOS_INSTALL_DIR) ||
    !env.AIVEOS_PM2_NAME ||
    !env.PM2_HOME ||
    !env.AIVEOS_PM2_BIN ||
    !fs.existsSync(env.AIVEOS_PM2_BIN) ||
    typeof release.active !== 'string'
  )
    fail('The installed PM2 configuration is incomplete')
  const options = { ...pm2Options(target, env), strict: true }
  const existing = pm2Describe(env.AIVEOS_PM2_NAME, options)
  const owner = existing?.pm2_env?.AIVEOS_INSTALL_DIR ?? existing?.pm2_env?.env?.AIVEOS_INSTALL_DIR
  if (existing && (!owner || path.relative(target, owner))) fail('PM2 app name belongs to another installation')
  if (existing) {
    if (path.relative(release.active, existing.pm2_env.pm_cwd ?? '')) {
      pm2Delete(env.AIVEOS_PM2_NAME, options)
    } else if (existing.pm2_env.status === 'online') {
      console.log('AiveOS is already running.')
      return
    }
  }
  startService(target, env, release.active, options)
}

function checkRequest(request, manifest, env, target) {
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

async function main() {
  if (command === '--version') {
    console.log('AiveOS manager format 2')
    return
  }
  if (command === 'startup') return startInstalledService(path.resolve(String(option('target') ?? '')))
  if (!['install', 'update', 'check', 'prepare'].includes(command))
    fail('Usage: manager.mjs install|update|check|prepare [options]')
  const role = String(option('role') ?? '')
  if (command === 'install' && !['hub', 'runner'].includes(role)) fail('--role=hub|runner is required')
  if (command !== 'install' && !option('target')) fail('--target is required')
  if (option('hostedUrl') && role !== 'runner') fail('--hosted-url is for Runner installations')
  const target = path.resolve(String(option('target') ?? defaultTarget(option('hostedUrl') ? 'runner-hosted' : role)))
  const envFile = path.join(target, 'aiveos.env')
  let env = readEnvFile(envFile)
  let installed = Boolean(env.AIVEOS_ROLE)
  if (installed && option('hostedUrl')) {
    const pairing = env.AIVEOS_HOSTED_PAIRING_FILE && readJson(env.AIVEOS_HOSTED_PAIRING_FILE)
    if (!pairing || pairing.endpoint !== new URL(String(option('hostedUrl'))).origin)
      fail('Existing installation belongs to another connection mode or hosted site')
  }
  if (command !== 'install' && !installed) fail('Update installation not found')
  if (installed && command === 'install' && env.AIVEOS_ROLE !== role) fail('Existing installation has a different role')
  if (installed && !env.AIVEOS_MANAGER) fail('Installation was not created by this manager')
  const source = sourceUrl(env.AIVEOS_UPDATE_SOURCE ?? option('source') ?? DEFAULT_GITHUB_SOURCE)
  if (installed && option('source') && source !== sourceUrl(option('source')))
    fail('Installed update source is different')
  const configuredMirrors = configuredMirrorsValue(env)
  if (configuredMirrors) parseMirrorList(configuredMirrors, { allowHttpTest: HTTP_TEST })
  const publicKey = String(env.AIVEOS_UPDATE_PUBLIC_KEY ?? '')
  const suppliedKey = String(option('publicKey') ?? '')
  if (installed && suppliedKey && suppliedKey !== publicKey)
    fail('Installed update signing key cannot be changed by an upgrade')
  const pinnedKey = installed ? publicKey : suppliedKey
  const requestFile = option('requestFile')
  const request = requestFile ? readJson(path.resolve(String(requestFile))) : null
  if (requestFile && !request) {
    if (process.env.pm_id !== undefined || process.env.NODE_APP_INSTANCE !== undefined) return
    fail('Update request not found')
  }
  let channel = String(request?.channel ?? option('channel') ?? env.AIVEOS_UPDATE_CHANNEL ?? 'stable')
  if (command === 'check') {
    const { manifest } = await readManifest(source, channel, undefined, pinnedKey, {
      configuredMirrors,
      stateDir: env.AIVEOS_STATE_DIR,
    })
    console.log(JSON.stringify({ ...manifest, preparationSupported: true }))
    return
  }
  if (installed) requireInstallationAccount(target, env)
  if (command === 'prepare') return prepareUpdate(target, env, source, channel, pinnedKey)
  if (
    !installed &&
    fs.existsSync(target) &&
    fs.readdirSync(target).length &&
    !fs.existsSync(path.join(target, '.installing'))
  )
    fail('Installation directory is not empty. Choose a dedicated directory.')
  ensureDir(target)
  const stateDir = installed ? env.AIVEOS_STATE_DIR : undefined
  const jobFile = stateDir ? path.join(stateDir, 'update-job.json') : null
  const logFile = stateDir ? path.join(stateDir, 'update-job.log') : null
  const mode = request?.prepared === true ? 'prepared' : 'online'
  let jobId = null
  if (
    request &&
    (!stateDir ||
      path.resolve(String(requestFile)) !== path.join(stateDir, 'update-request.json') ||
      path.resolve(request.jobFile) !== jobFile ||
      path.resolve(request.logFile) !== logFile ||
      readJob(jobFile)?.id !== request.id)
  )
    fail('Invalid update job')
  const phase = (value, status = 'running', error = null) => {
    if (jobId) updateJob(jobFile, jobId, { status, phase: value, workerPid: process.pid, error })
  }
  const note = (text) => {
    console.log(text)
    if (jobId) fs.appendFileSync(logFile, `${text}\n`)
  }
  let temp
  try {
    lockInstall(target)
    const lockedEnv = readEnvFile(envFile)
    if (
      Boolean(lockedEnv.AIVEOS_ROLE) !== installed ||
      (installed && JSON.stringify(lockedEnv) !== JSON.stringify(env))
    )
      fail('The installation changed while waiting for its lock. Retry the command.')
    if (request) {
      if (readJob(jobFile)?.id !== request.id) fail('Update job changed before it began')
      jobId = request.id
      fs.rmSync(path.resolve(String(requestFile)), { force: true })
      fs.writeFileSync(logFile, '', { mode: 0o600 })
      phase(mode === 'prepared' ? 'verifying' : 'downloading')
    } else if (installed) {
      const previousJob = readJob(jobFile)
      if (previousJob && !isTerminal(previousJob.status)) {
        const alive = isPidAlive(previousJob.workerPid)
        const queued = !previousJob.workerPid && Date.now() - previousJob.startedAt < 120000
        if (alive || queued) fail('An update job is already in progress')
      }
    }
    if (installed) {
      preparePm2(target, env, mode)
      await recover(target, env)
      env = readEnvFile(envFile)
      if (!env.AIVEOS_ROLE) {
        if (command !== 'install' || request) fail('Installation recovery requires rerunning the installer')
        installed = false
      }
    } else if (fs.existsSync(path.join(target, 'transaction.json'))) {
      await recover(target, env)
    }
    channel = String(request?.channel ?? option('channel') ?? env.AIVEOS_UPDATE_CHANNEL ?? 'stable')
    if (!installed) fs.writeFileSync(path.join(target, '.installing'), '', { mode: 0o600 })
    const loaded =
      mode === 'prepared'
        ? {
            manifest: preparedManifest(
              preparedFile(stateDir, channel),
              source,
              channel,
              pinnedKey,
              readJson(path.join(target, 'active-release.json')),
            ),
            mirrors: resolveMirrors({
              source,
              configuredMirrors: configuredMirrorsValue(env),
              allowHttpTest: HTTP_TEST,
            }),
            winningMirror: null,
          }
        : await readManifest(source, channel, option('manifestUrl'), pinnedKey, {
            configuredMirrors: configuredMirrorsValue(env),
            stateDir,
            note,
          })
    const { manifest } = loaded
    if (request) checkRequest(request, manifest, env, target)
    if (installed && !request && !flag('yes')) {
      if (flag('nonInteractive')) fail('An installation already exists. Use --target for a new installation.')
      const current = readJson(path.join(target, 'active-release.json'))
      console.log(`Installed: ${current?.serverVersion ?? 'unknown'} (${current?.commit ?? 'unknown'})`)
      console.log(`Release: ${manifest.serverVersion} (${manifest.commit})`)
      if (!/^y(es)?$/i.test(await question('Upgrade this installation? [y/N] '))) {
        console.log('Installation kept as is.')
        return
      }
    }
    temp = fs.mkdtempSync(path.join(target, '.update-'))
    if (installed) {
      if (!request) {
        const current = readJson(path.join(target, 'active-release.json'))
        if (!current) fail('Active release metadata is missing')
        jobId = crypto.randomUUID()
        const now = Date.now()
        const { serverVersion, webVersion, commit, tag } = manifest
        const { file, sha256, bytes } = manifest.artifacts.app
        writeJob(jobFile, {
          format: 1,
          id: jobId,
          role: env.AIVEOS_ROLE,
          scope: env.AIVEOS_ROLE,
          status: 'running',
          phase: 'downloading',
          target: { serverVersion, webVersion, commit, tag, channel, file, sha256, bytes },
          current: {
            serverVersion: current.serverVersion,
            webVersion: current.webVersion,
            commit: current.commit,
            dirty: false,
            channel: current.channel,
          },
          workerPid: process.pid,
          startedAt: now,
          updatedAt: now,
          finishedAt: null,
          error: null,
        })
        fs.writeFileSync(logFile, '', { mode: 0o600 })
      }
    } else {
      env = await initialEnv(target, role, source, channel)
      preparePm2(target, env, 'online', note)
    }
    env.AIVEOS_UPDATE_CHANNEL = channel
    const proxyChanged = ensureLoopbackNoProxy(env)
    if (pinnedKey) env.AIVEOS_UPDATE_PUBLIC_KEY = pinnedKey
    const downloadCtx = {
      tag: manifest.tag,
      mirrors: loaded.mirrors,
      preferredUrl: loaded.winningMirror?.url,
      stateDir: env.AIVEOS_STATE_DIR,
      note,
      env,
    }
    const dir = await stageApp(target, manifest, temp, phase, note, mode, downloadCtx)
    const managerSha = await stageManager(target, manifest, temp, mode, downloadCtx)
    const current = readJson(path.join(target, 'active-release.json'))
    const managerVersion = readJson(path.join(target, 'manager', 'current.json'))
    let alreadyActive =
      current?.active === dir &&
      current.channel === channel &&
      managerVersion?.sha256 === managerSha.sha256 &&
      managerVersion?.directory === managerSha.directory &&
      !proxyChanged
    if (alreadyActive && !noStart) {
      try {
        await healthy(env, manifest, 3000)
      } catch {
        alreadyActive = false
      }
    }
    if (alreadyActive) phase('done', 'succeeded')
    else await switchRelease(target, dir, env, manifest, managerSha, phase)
    fs.rmSync(path.join(target, '.installing'), { force: true })
    await registerStartup(target, env, managerSha, note)
    if (!noStart && env.AIVEOS_ROLE === 'hub') {
      console.log(`Open: ${env.AIVEOS_HUB_TLS === 'on' ? 'https' : 'http'}://localhost:${env.PORT}`)
      const pin = generatedPin(env.AIVEOS_STATE_DIR)
      if (pin) console.log(`PIN: ${pin}`)
    }
    console.log(`Installed ${manifest.serverVersion} (${manifest.commit}) [${channel}]`)
  } catch (error) {
    if (jobId && mode === 'prepared' && error.message === 'update_not_prepared')
      fs.rmSync(preparedFile(stateDir, channel), { force: true })
    if (jobId && !isTerminal(readJob(jobFile)?.status)) phase('failed', 'failed', error.message)
    if (!jobId && request) {
      const queued = readJob(jobFile)
      if (queued?.id === request.id && queued.status === 'queued') {
        updateJob(jobFile, request.id, { status: 'failed', phase: 'failed', error: error.message })
        if (readJson(path.resolve(String(requestFile)))?.id === request.id)
          fs.rmSync(path.resolve(String(requestFile)), { force: true })
      }
    }
    note(error.message)
    throw error
  } finally {
    if (temp) fs.rmSync(temp, { recursive: true, force: true })
    // PM2 leaves this no-autorestart worker stopped. The next web update
    // removes it, and a consumed request is harmless after PM2 resurrect.
  }
}

try {
  await main()
} catch (error) {
  console.error(`AiveOS manager: ${error.message}`)
  process.exitCode = 1
}
