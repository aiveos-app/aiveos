/**
 * Dependency cache management, npm registry fallback, and staging for application and manager releases.
 *
 * Deliberately dependency-free: packaged with deploy/manager.mjs.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { installCliPackages } from './cliArchive.mjs'
import { cliPackages, smallerLock, verifyBinary, verifyCliPackages } from './cliPackages.mjs'
import {
  ensureDir,
  fail,
  hasCommand,
  isWindows,
  linuxBuildCompiler,
  linuxCppCandidates,
  nativeBuildEnv,
  readJson,
  run,
  sha256,
  writeAtomic,
} from './common.mjs'
import { downloadArtifact, extractArchive, validateApp } from './manifest.mjs'
import { installNpm, runNpmWithMirrorFallback } from './npmInstall.mjs'
import { MEMORY_DEFERRED, MiB, memoryPlan, memorySnapshot } from './updateMemory.mjs'

const WORKSPACES = ['apps/server', 'apps/web', 'packages/protocol']
const PROTOCOL_SOURCE = 'packages/protocol/src'
const json = (file, value) => writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`)

const NPM_ENV = {
  unset: ['NODE_ENV', 'npm_config_production', 'npm_config_omit', 'npm_config_build_from_source', 'npm_config_prefix'],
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

function probeDependencies(dir, lock = readJson(path.join(dir, 'package-lock.json'))) {
  try {
    verifyCliPackages(dir, lock)
  } catch {
    return false
  }
  return probeRuntime(dir)
}

function probeRuntime(dir) {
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

export async function prepareDependencies(target, app, manifest, temp, note, preparing, downloadCtx = {}) {
  const fingerprint = crypto
    .createHash('sha256')
    .update([manifest.dependencyFingerprint, process.versions.node, process.platform, process.arch].join(':'))
    .digest('hex')
  const cacheRoot = path.join(target, 'dependencies')
  ensureDir(cacheRoot)
  const entries = existingEntries(cacheRoot, fingerprint)
  const lock = readJson(path.join(app, 'package-lock.json'))
  // Published dependency fingerprints cover package manifests. Workspace modules can change between builds.
  const protocol = path.join(app, PROTOCOL_SOURCE)
  const runtimeFingerprint = protocolRuntimeFingerprint(protocol)
  for (const entry of entries) {
    if (
      readJson(path.join(entry, 'ready.json'))?.fingerprint === fingerprint &&
      protocolRuntimeFingerprint(path.join(entry, PROTOCOL_SOURCE)) === runtimeFingerprint &&
      probeDependencies(entry, lock)
    )
      return entry
  }
  const snapshot = memorySnapshot()
  const plan = memoryPlan(snapshot)
  note(`Dependency cache miss: ${plan.mode} (${Math.floor(snapshot.available / MiB)} MiB available)`)
  if (plan.mode === 'defer') fail(MEMORY_DEFERRED)
  const packages = cliPackages(lock)
  const split = plan.mode === 'serial' && packages.length > 0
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
    const canUsePrebuilt =
      native?.nodeAbi === process.versions.modules &&
      native.nodePtyVersion === lock?.packages?.['node_modules/node-pty']?.version
    const options = { cwd: stage, ...NPM_ENV, env: nativeBuildEnv(), plan, note }
    const stageLock = path.join(stage, 'package-lock.json')
    if (split) json(stageLock, smallerLock(lock, packages))
    if (!canUsePrebuilt) ensureBuildTools(options, note, preparing)
    note('Installing locked runtime dependencies from npm')
    await runNpmWithMirrorFallback(
      [
        'ci',
        '--omit=dev',
        '--include=optional',
        '--workspace=@aiveos/server',
        '--include-workspace-root',
        '--no-audit',
        '--no-fund',
        ...(canUsePrebuilt || split ? ['--ignore-scripts'] : []),
      ],
      options,
      { stateDir: downloadCtx.stateDir, env: downloadCtx.env, note },
    )
    if (split) {
      fs.copyFileSync(path.join(app, 'package-lock.json'), stageLock)
      fs.rmSync(path.join(stage, 'node_modules/.package-lock.json'), { force: true })
      await installCliPackages(stage, packages, { ...downloadCtx, note })
    }
    if (canUsePrebuilt) {
      // Prevent a launcher postinstall from fetching an unverified replacement
      // for an optional package silently omitted by npm.
      if (!split) for (const item of packages) verifyBinary(path.join(stage, item.key), item)
      const archive = path.join(temp, native.file)
      await downloadArtifact(native, archive, downloadCtx)
      extractArchive(archive, stage)
    }
    if (canUsePrebuilt || split) {
      await installNpm(['rebuild', '@opencode/cli', ...(canUsePrebuilt ? [] : ['node-pty'])], options)
    }
    verifyCliPackages(stage, lock, packages)
    if (canUsePrebuilt && !probeRuntime(stage)) {
      note('Building node-pty locally for this Node.js or Linux distribution')
      ensureBuildTools(options, note, preparing)
      await installNpm(['rebuild', 'node-pty'], options)
    }
    if (!probeRuntime(stage)) fail('Runtime dependency validation failed')
    json(path.join(cache, 'ready.json'), { fingerprint, ...(preparing ? { preparedOnly: true } : {}) })
    return cache
  } catch (error) {
    fs.rmSync(cache, { recursive: true, force: true })
    throw error
  }
}

export async function stageApp(target, manifest, temp, phase, note, mode = 'online', downloadCtx = {}) {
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
  const usedMirror = await downloadArtifact(artifact, archive, downloadCtx)
  const nextCtx = usedMirror ? { ...downloadCtx, preferredUrl: usedMirror.url } : downloadCtx
  phase('verifying')
  fs.mkdirSync(dir)
  const stage = dir
  try {
    phase('extracting')
    extractArchive(archive, stage)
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

export async function stageManager(target, manifest, temp, mode = 'online', downloadCtx = {}) {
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
    await downloadArtifact(artifact, archive, downloadCtx)
    const stage = fs.mkdtempSync(path.join(versions, '.staging-'))
    try {
      extractArchive(archive, stage)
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
