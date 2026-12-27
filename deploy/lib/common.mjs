/**
 * Shared helpers for the PM2 release installers.
 *
 * Deliberately dependency-free: these scripts run on a fresh target machine
 * before `npm ci`, so they may only use the Node standard library.
 */
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export {
  assertOrigin,
  checkPort,
  lanAddresses,
  portIsFree,
  publicOrigins,
  requestLoopback,
  waitForHub,
  waitForPortListening,
  waitForPortsFree,
} from './net.mjs'
export {
  ecosystemSource,
  globalNodeModules,
  npmCliPath,
  pm2Available,
  pm2BinPath,
  pm2Delete,
  pm2Describe,
  pm2Start,
  run,
  runNpm,
  runPm2,
} from './pm2.mjs'

export const isWindows = process.platform === 'win32'

export function log(message = '') {
  process.stdout.write(`${message}\n`)
}
export function step(message) {
  log(`\n==> ${message}`)
}
export function ok(message) {
  log(`    ${message}`)
}
export function warn(message) {
  log(`    ! ${message}`)
}
export function fail(message) {
  throw new Error(message)
}

/** `--name=value`, `--name value`, and bare flags. Repeated values become arrays. */
export function parseArgs(argv = process.argv.slice(2)) {
  const values = {}
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index]
    if (!token.startsWith('--')) fail(`unexpected argument: ${token}`)
    const eq = token.indexOf('=')
    const name = (eq === -1 ? token.slice(2) : token.slice(2, eq)).replace(/-([a-z])/g, (_, letter) =>
      letter.toUpperCase(),
    )
    let value = eq === -1 ? undefined : token.slice(eq + 1)
    if (value === undefined) {
      const next = argv[index + 1]
      if (next !== undefined && !next.startsWith('--')) {
        value = next
        index++
      } else {
        value = true
      }
    }
    if (Object.hasOwn(values, name))
      values[name] = Array.isArray(values[name]) ? [...values[name], value] : [values[name], value]
    else values[name] = value
  }
  return values
}

export function one(value) {
  return Array.isArray(value) ? value[value.length - 1] : value
}

export function many(value) {
  if (value === undefined) return []
  return Array.isArray(value) ? value : [value]
}

function supportsGnuCpp20(command) {
  return (
    spawnSync(command, ['-std=gnu++20', '-x', 'c++', '-fsyntax-only', '-'], {
      input: '#include <thread>\nint main() {}\n',
      timeout: 10000,
    }).status === 0
  )
}

export const linuxCppCandidates = ['g++-16', 'g++-15', 'g++-14', 'g++-13', 'g++-12', 'g++-11', 'g++-10', 'clang++']

export function linuxBuildCompiler(env = process.env, probe = supportsGnuCpp20) {
  if (env.CXX || probe('g++')) return {}
  for (const compiler of linuxCppCandidates) {
    if (probe(compiler)) return { CXX: compiler }
  }
  fail(
    'Building node-pty requires a compiler supporting -std=gnu++20. Install a newer g++ or clang++ and set CXX before retrying.',
  )
}

// Official Unix Node distributions already include the headers needed by node-gyp.
export function nativeBuildEnv({ platform = process.platform, execPath = process.execPath, env = process.env } = {}) {
  if (
    platform === 'win32' ||
    Object.keys(env).some((key) => /^npm_(config|package_config_node_gyp)_nodedir$/i.test(key))
  )
    return {}
  const prefix = path.dirname(path.dirname(execPath))
  const include = path.join(prefix, 'include', 'node')
  try {
    for (const file of ['node.h', 'v8.h', 'common.gypi', 'config.gypi']) {
      fs.accessSync(path.join(include, file), fs.constants.R_OK)
    }
    const header = fs.readFileSync(path.join(include, 'node_version.h'), 'utf8')
    const version = ['MAJOR', 'MINOR', 'PATCH'].map(
      (part) => header.match(new RegExp('^#\\s*define\\s+NODE_' + part + '_VERSION\\s+(\\d+)', 'm'))?.[1],
    )
    if (version.join('.') === process.versions.node) return { npm_package_config_node_gyp_nodedir: prefix }
  } catch {
    // Leave header resolution to node-gyp for runtime-only installations.
  }
  return {}
}

export function hasCommand(command) {
  if (isWindows) {
    const result = spawnSync('where.exe', [command], { encoding: 'utf8', windowsHide: true })
    return result.status === 0
  }
  const result = spawnSync('sh', ['-c', `command -v ${command}`], { encoding: 'utf8' })
  return result.status === 0
}

export function nodeMajor() {
  return Number(process.versions.node.split('.')[0])
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

export function writeAtomic(file, content, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temporary, content, { mode })
  fs.renameSync(temporary, file)
  if (!isWindows) fs.chmodSync(file, mode)
}

function unquote(value) {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try {
      return JSON.parse(value)
    } catch {
      return value.slice(1, -1)
    }
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1)
  return value
}

function quote(value) {
  const text = String(value)
  return /[\s#"'\\]/.test(text) ? `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"` : text
}

/** Minimal KEY=VALUE reader; the file is also valid for `node --env-file`. */
export function readEnvFile(file) {
  const values = {}
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch {
    return values
  }
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq === -1) continue
    values[trimmed.slice(0, eq).trim()] = unquote(trimmed.slice(eq + 1).trim())
  }
  return values
}

export function writeEnvFile(file, values, header = []) {
  const lines = [
    ...header.map((line) => `# ${line}`),
    ...Object.entries(values).map(([key, value]) => `${key}=${quote(value)}`),
  ]
  writeAtomic(file, `${lines.join('\n')}\n`)
}

export function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

/** Copy a directory tree with an exclusion predicate on absolute paths. */
export function copyTree(source, destination, exclude = () => false) {
  if (exclude(source)) return
  const stat = fs.statSync(source)
  if (stat.isDirectory()) {
    fs.mkdirSync(destination, { recursive: true })
    for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
      copyTree(path.join(source, entry.name), path.join(destination, entry.name), exclude)
    }
  } else if (stat.isFile()) {
    fs.mkdirSync(path.dirname(destination), { recursive: true })
    fs.copyFileSync(source, destination)
  }
}

/** The generated PIN lives only in state.json until an explicit PIN is configured. */
export function generatedPin(stateDir) {
  const state = readJson(path.join(stateDir, 'state.json'), {})
  return typeof state.generatedPin === 'string' ? state.generatedPin : undefined
}

export function ensureDir(dir, mode = 0o700) {
  fs.mkdirSync(dir, { recursive: true, mode })
  if (!isWindows) fs.chmodSync(dir, mode)
}

export function readRelease(root) {
  return readJson(path.join(root, 'RELEASE.json'), undefined)
}

export function sanitizeSegment(value) {
  return String(value).replace(/[^\w.-]+/g, '-')
}

export function releaseStamp(release, role) {
  return sanitizeSegment(
    [
      release.serverVersion,
      role === 'hub' && release.webVersion ? `w${release.webVersion}` : null,
      release.commit ?? 'unknown',
    ]
      .filter(Boolean)
      .join('-'),
  )
}

export function ecosystemCwd(source) {
  const match = source?.match(/\bcwd:\s*("(?:[^"\\]|\\.)*")/)
  if (!match) return null
  try {
    return path.resolve(JSON.parse(match[1]))
  } catch {
    return null
  }
}

export function writeActiveRelease(installDir, releaseDir, release, previous, noStart) {
  writeAtomic(
    path.join(installDir, 'active-release.json'),
    `${JSON.stringify(
      {
        active: releaseDir,
        previous: previous && path.resolve(previous) !== releaseDir ? previous : null,
        commit: release.commit ?? null,
        serverVersion: release.serverVersion ?? null,
        webVersion: release.webVersion ?? null,
        updatedAt: new Date().toISOString(),
        manager: noStart ? 'none' : 'pm2',
      },
      null,
      2,
    )}\n`,
  )
}
