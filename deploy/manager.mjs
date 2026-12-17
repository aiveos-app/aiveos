/** Independent installation and upgrade manager. Installed outside the application release tree. */
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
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
const isLocal = (value) => ['127.0.0.1', 'localhost', '[::1]'].includes(value.hostname)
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
  const url = new URL(value)
  if (
    (url.protocol !== 'https:' && !(HTTP_TEST && url.protocol === 'http:' && isLocal(url))) ||
    url.username ||
    url.password ||
    url.hash
  )
    fail('Invalid HTTPS release URL')
  return url
}

function sourceUrl(value) {
  const url = trustedUrl(value)
  if (url.search || !/^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/?$/.test(url.pathname))
    fail('Update source must be a repository URL')
  if (url.hostname !== 'github.com' && !(HTTP_TEST && isLocal(url))) fail('Unsupported update source')
  return url.href.replace(/\/+$/, '')
}

function channelManifest(source, channel) {
  if (!validChannel(channel)) fail('Invalid update channel')
  return `${source}/releases/${channel === 'stable' ? 'latest/download' : 'download/latest'}/manifest.json`
}

function verifyEntry(artifact, base) {
  if (
    !artifact ||
    typeof artifact.file !== 'string' ||
    !/^[A-Za-z0-9._-]+$/.test(artifact.file) ||
    !SHA.test(artifact.sha256) ||
    !Number.isSafeInteger(artifact.bytes) ||
    artifact.bytes <= 0 ||
    artifact.url !== `${base}/${encodeURIComponent(artifact.file)}`
  )
    fail('feed_invalid: invalid release artifact')
  trustedUrl(artifact.url)
}

async function request(url, timeout = 30000) {
  let current = trustedUrl(url)
  const signal = AbortSignal.timeout(timeout)
  for (let count = 0; count <= 5; count++) {
    const response = await new Promise((resolve, reject) => {
      const client = current.protocol === 'https:' ? https : http
      // npm and tar are blocking children. Avoid reusing a connection that
      // may have been closed by the server while the event loop was blocked.
      const req = client.get(current, { signal, headers: { Connection: 'close' } }, resolve)
      req.on('error', reject)
    })
    if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
      const location = response.headers.location
      response.destroy()
      if (!location) fail('Invalid download redirect')
      current = trustedUrl(new URL(location, current))
      continue
    }
    if (response.statusCode !== 200) {
      response.destroy()
      fail(`feed_unreachable: HTTP ${response.statusCode}`)
    }
    return response
  }
  fail('Too many download redirects')
}

// Use the same HTTPS transport as the shell installer. In particular, curl
// supports the proxy environment of containers running older Node 22 releases.
function curlDownload(url, destination, timeout) {
  let current = trustedUrl(url)
  const deadline = Date.now() + timeout
  for (let count = 0; count <= 5; count++) {
    const remaining = Math.ceil((deadline - Date.now()) / 1000)
    if (remaining <= 0) fail('feed_unreachable: download timed out')
    const result = run(
      'curl',
      [
        '--disable',
        '--silent',
        '--show-error',
        '--fail',
        '--proto',
        '=https',
        '--connect-timeout',
        '15',
        '--max-time',
        String(remaining),
        '--retry',
        '2',
        '--retry-max-time',
        String(remaining),
        '--output',
        destination,
        '--write-out',
        '%{http_code}\n%{redirect_url}',
        current.href,
      ],
      { capture: true, allowFailure: true },
    )
    const [statusText, location] = result.stdout.trim().split(/\r?\n/)
    const status = Number(statusText)
    if (result.status !== 0) {
      if (status >= 400) fail(`feed_unreachable: HTTP ${status}`)
      fail(`feed_unreachable: curl download failed (exit ${result.status})`)
    }
    if ([301, 302, 303, 307, 308].includes(status)) {
      if (!location) fail('Invalid download redirect')
      current = trustedUrl(new URL(location, current))
      fs.rmSync(destination, { force: true })
      continue
    }
    if (status !== 200) fail(`feed_unreachable: HTTP ${status}`)
    return
  }
  fail('Too many download redirects')
}

// Windows PowerShell uses the system proxy configuration. Node's HTTP client may
// be unable to reach a release network that PowerShell can access successfully.
function windowsDownload(url, destination, timeout) {
  trustedUrl(url)
  const script = `
$ErrorActionPreference = 'Stop'
$next = [uri]$env:AIVEOS_DOWNLOAD_URL
$timeout = [int]$env:AIVEOS_DOWNLOAD_TIMEOUT
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
for ($i = 0; $i -le 5; $i++) {
  if ($next.Scheme -ne 'https' -or $next.UserInfo -or $next.Fragment) { throw 'Invalid HTTPS redirect' }
  $request = [Net.WebRequest]::Create($next)
  $request.AllowAutoRedirect = $false
  $request.Timeout = $timeout
  $request.ReadWriteTimeout = $timeout
  $request.UserAgent = 'AiveOS manager'
  $response = $request.GetResponse()
  try {
    if ([int]$response.StatusCode -in @(301,302,303,307,308)) {
      if (!$response.Headers['Location']) { throw 'Invalid download redirect' }
      $next = [uri]::new($next, $response.Headers['Location'])
      continue
    }
    if ([int]$response.StatusCode -ne 200) { throw 'Download failed' }
    $output = [IO.File]::Open($env:AIVEOS_DOWNLOAD_FILE, [IO.FileMode]::CreateNew)
    try { $response.GetResponseStream().CopyTo($output) } finally { $output.Dispose() }
    exit 0
  } finally { $response.Dispose() }
}
throw 'Too many download redirects'
`
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    timeout,
    encoding: 'utf8',
    windowsHide: true,
    env: {
      ...process.env,
      AIVEOS_DOWNLOAD_URL: url,
      AIVEOS_DOWNLOAD_FILE: destination,
      AIVEOS_DOWNLOAD_TIMEOUT: String(timeout),
    },
  })
  if (result.error || result.status !== 0) fail('feed_unreachable: Windows system proxy download failed')
}

async function downloadUrl(url, destination, timeout = 30000) {
  const httpsDownload = trustedUrl(url).protocol === 'https:'
  if (!isWindows && httpsDownload && hasCommand('curl')) {
    curlDownload(url, destination, timeout)
    return
  }
  const useFallback = isWindows && httpsDownload
  try {
    const response = await request(url, useFallback ? Math.min(timeout, 15000) : timeout)
    await pipeline(response, fs.createWriteStream(destination, { flags: 'wx', mode: 0o600 }))
  } catch (error) {
    if (!useFallback || error.message.startsWith('feed_unreachable: HTTP')) throw error
    fs.rmSync(destination, { force: true })
    windowsDownload(url, destination, timeout)
  }
}

async function readDownload(url) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-manifest-'))
  try {
    const file = path.join(temp, 'manifest')
    try {
      await downloadUrl(url, file)
    } catch (error) {
      fail(`feed_unreachable: release metadata download failed (${error.message})`)
    }
    if (fs.statSync(file).size > 1024 * 1024) fail('feed_invalid: oversized manifest')
    return fs.readFileSync(file)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
}

async function readManifest(source, channel, pinned, publicKey) {
  const url = pinned || channelManifest(source, channel)
  trustedUrl(url)
  const expected = channelManifest(source, channel)
  if (
    url !== expected &&
    !(
      channel === 'stable' &&
      url.startsWith(`${source}/releases/download/v`) &&
      url.endsWith('/manifest.json') &&
      /^v[0-9.]+(?:-[w0-9.]+)?$/.test(url.split('/').at(-2))
    )
  )
    fail('Unexpected manifest URL')
  const raw = await readDownload(url)
  const signature = publicKey
    ? (await readDownload(url.replace(/manifest\.json$/, 'manifest.sig'))).toString('utf8')
    : ''
  const manifest = validateManifest(source, channel, publicKey, raw, signature)
  if (pinned && pinned !== expected && pinned !== `${source}/releases/download/${manifest.tag}/manifest.json`)
    fail('feed_invalid: release tag mismatch')
  return { manifest, raw: raw.toString('base64'), signature }
}

function validateManifest(source, channel, publicKey, raw, signature) {
  if (publicKey) {
    const key = crypto.createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' })
    if (key.asymmetricKeyType !== 'ed25519' || !crypto.verify(null, raw, key, Buffer.from(signature, 'base64')))
      fail('feed_invalid: signature mismatch')
  }
  const manifest = JSON.parse(raw.toString('utf8'))
  if (
    manifest?.format !== 2 ||
    manifest.channel !== channel ||
    manifest.dirty !== false ||
    manifest.repository !== new URL(source).pathname.slice(1) ||
    !COMMIT.test(manifest.commit) ||
    !VERSION.test(manifest.serverVersion) ||
    !VERSION.test(manifest.webVersion) ||
    !VERSION.test(manifest.nodeVersion) ||
    !SHA.test(manifest.dependencyFingerprint) ||
    !Number.isFinite(Date.parse(manifest.generatedAt)) ||
    (channel === 'latest' ? manifest.tag !== 'latest' : !/^v\d+\.\d+\.\d+(?:-w?\d+\.\d+\.\d+)?$/.test(manifest.tag))
  )
    fail('feed_invalid: invalid release manifest')
  const base = `${source}/releases/download/${manifest.tag}`
  verifyEntry(manifest.artifacts?.app, base)
  verifyEntry(manifest.artifacts?.manager, base)
  for (const native of Object.values(manifest.artifacts?.native ?? {})) verifyEntry(native, base)
  return manifest
}

async function download(artifact, dest) {
  await downloadUrl(artifact.url, dest, 10 * 60 * 1000)
  if (fs.statSync(dest).size !== artifact.bytes || sha256(dest) !== artifact.sha256) fail('update_checksum_mismatch')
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

async function prepareDependencies(target, app, manifest, temp, note, preparing) {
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
    runNpm(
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
    )
    if (canUsePrebuilt) {
      const archive = path.join(temp, native.file)
      await download(native, archive)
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

async function stageApp(target, manifest, temp, phase, note, mode = 'online') {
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
  await download(artifact, archive)
  phase('verifying')
  fs.mkdirSync(dir)
  const stage = dir
  try {
    phase('extracting')
    extract(archive, stage)
    validateApp(stage, manifest)
    phase('installing')
    const dependencies = await prepareDependencies(target, stage, manifest, temp, note, mode === 'prepare')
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

async function stageManager(target, manifest, temp, mode = 'online') {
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
    await download(artifact, archive)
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
  const { manifest, raw, signature } = await readManifest(source, channel, undefined, publicKey)
  if (manifest.artifacts.app.sha256 !== expected) fail('update_target_changed')
  const temp = fs.mkdtempSync(path.join(target, '.update-'))
  try {
    const dir = await stageApp(target, manifest, temp, () => {}, console.log, 'prepare')
    await stageManager(target, manifest, temp, 'prepare')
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

function preparePm2(target, env, mode = 'online') {
  const prefix = path.join(target, 'manager', 'tools')
  process.env.npm_config_prefix = prefix
  process.env.PM2_HOME = env.PM2_HOME
  const bin = path.join(prefix, ...(isWindows ? [] : ['lib']), 'node_modules', 'pm2', 'bin', 'pm2')
  if (!noStart && !fs.existsSync(bin)) {
    if (mode === 'prepared') fail('update_not_prepared')
    runNpm(['install', '-g', '--prefix', prefix, 'pm2@6', '--no-audit', '--no-fund'])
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
  const source = sourceUrl(env.AIVEOS_UPDATE_SOURCE ?? option('source') ?? 'https://github.com/aiveos-app/aiveos')
  if (installed && option('source') && source !== sourceUrl(option('source')))
    fail('Installed update source is different')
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
    const { manifest } = await readManifest(source, channel, undefined, pinnedKey)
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
    const manifest =
      mode === 'prepared'
        ? preparedManifest(
            preparedFile(stateDir, channel),
            source,
            channel,
            pinnedKey,
            readJson(path.join(target, 'active-release.json')),
          )
        : (await readManifest(source, channel, option('manifestUrl'), pinnedKey)).manifest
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
      preparePm2(target, env)
    }
    env.AIVEOS_UPDATE_CHANNEL = channel
    const proxyChanged = ensureLoopbackNoProxy(env)
    if (pinnedKey) env.AIVEOS_UPDATE_PUBLIC_KEY = pinnedKey
    const dir = await stageApp(target, manifest, temp, phase, note, mode)
    const managerSha = await stageManager(target, manifest, temp, mode)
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
