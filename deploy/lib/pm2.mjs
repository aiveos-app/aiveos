/**
 * Process execution, npm CLI resolution, and PM2 lifecycle helpers.
 *
 * Deliberately dependency-free: Node standard library only.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { reapWindowsDescendants, windowsDescendants } from './windows-process.mjs'

const isWindows = process.platform === 'win32'

function fail(message) {
  throw new Error(message)
}

function quoteShellArg(arg) {
  const text = String(arg)
  if (isWindows) return /[\s&|<>^"]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
  return /[^\w@%+=:,./-]/.test(text) ? `'${text.replace(/'/g, `'\\''`)}'` : text
}

/**
 * Everything goes through a shell. `spawnSync('npm.cmd', …)` fails with EINVAL
 * on Windows and bare `pm2` is a .cmd shim, so the shell is the portable entry.
 */
export function childEnv(options) {
  const env = { ...process.env }
  for (const key of options.unset ?? []) delete env[key]
  return { ...env, ...options.env }
}

function spawnOptions(options) {
  return {
    cwd: options.cwd,
    env: childEnv(options),
    timeout: options.timeout,
    stdio: options.capture ? 'pipe' : 'inherit',
    encoding: 'utf8',
    windowsHide: true,
  }
}

function finish(command, args, result, options) {
  const output = { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
  if (result.error) throw new Error(`${command} failed to start: ${result.error.message}`)
  if (options.allowFailure) return output
  if (result.status !== 0) {
    const error = new Error(`${command} ${args.join(' ')} exited with ${result.signal ?? result.status}`)
    throw Object.assign(error, { signal: result.signal, status: result.status })
  }
  return output
}

/** Direct spawn: executable paths (node.exe, git, openssl, tar) need no shell. */
export function run(command, args, options = {}) {
  const result = spawnSync(command, args.map(String), spawnOptions(options))
  return finish(command, args, result, options)
}

/**
 * Fallback for .cmd shims when the JS entry could not be resolved. `cmd.exe
 * /s /c` with verbatim arguments is the only form that does not re-quote the
 * whole command line (which turns `"C:\Program Files\nodejs\node.exe"` into a
 * literal and fails with "not recognized as an internal or external command").
 */
function runShellLine(command, args, options = {}) {
  const line = [command, ...args].map(quoteShellArg).join(' ')
  const result = isWindows
    ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', line], {
        ...spawnOptions(options),
        windowsVerbatimArguments: true,
      })
    : spawnSync('sh', ['-c', line], spawnOptions(options))
  return finish(command, args, result, options)
}

/**
 * `npm` may be a .cmd shim, and on Windows it is not always on PATH for the
 * account that runs a service. Prefer the npm-cli.js that shipped with the
 * Node binary we are already executing.
 */
export function npmCliPath() {
  const candidates = [
    process.env.npm_execpath,
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    '/usr/lib/node_modules/npm/bin/npm-cli.js',
    '/usr/local/lib/node_modules/npm/bin/npm-cli.js',
    '/usr/share/nodejs/npm/bin/npm-cli.js',
  ]
  for (const candidate of candidates) {
    if (candidate && candidate.endsWith('npm-cli.js') && fs.existsSync(candidate)) return candidate
  }
  return null
}

export function runNpm(args, options = {}) {
  const cli = npmCliPath()
  if (cli) return run(process.execPath, [cli, ...args], options)
  return runShellLine('npm', args, options)
}

let cachedGlobalRoot

export function globalNodeModules() {
  if (cachedGlobalRoot !== undefined) return cachedGlobalRoot
  const result = runNpm(['root', '-g'], { capture: true, allowFailure: true })
  const root = result.status === 0 ? result.stdout.trim().split(/\r?\n/).pop() : ''
  cachedGlobalRoot = root && fs.existsSync(root) ? root : null
  return cachedGlobalRoot
}

export function pm2BinPath() {
  const root = globalNodeModules()
  if (!root) return null
  const bin = path.join(root, 'pm2', 'bin', 'pm2')
  return fs.existsSync(bin) ? bin : null
}

/** PM2 is commonly installed globally; resolve its JS entry to avoid .cmd. */
export function runPm2(args, options = {}) {
  // PM2 exposes application metadata as environment variables. When a command
  // is launched inside a managed app (including our updater), PM2 can merge
  // these values into a new application and override its name, cwd and script.
  const managed =
    process.env.pm_id !== undefined || process.env.NODE_APP_INSTANCE !== undefined || process.env.pm_exec_path
  if (managed) {
    const metadata = new Set([
      'name',
      'namespace',
      'cwd',
      'script',
      'args',
      'interpreter',
      'exec_interpreter',
      'exec_mode',
      'node_args',
      'instances',
      'instance_var',
      'NODE_APP_INSTANCE',
      'status',
      'created_at',
      'version',
      'username',
      'time',
      'unique_id',
      'windowsHide',
      'autorestart',
      'autostart',
      'max_restarts',
      'restart_delay',
      'restart_time',
      'unstable_restarts',
      'prev_restart_delay',
      'kill_timeout',
      'kill_retry_time',
      'shutdown_with_message',
      'treekill',
      'merge_logs',
      'log_date_format',
      'out_file',
      'error_file',
      'log_file',
      'watch',
      'ignore_watch',
      'watch_options',
      'versioning',
      'vizion',
      'vizion_running',
      'pmx',
      'pmx_module',
      'automation',
      'exit_code',
      'filter_env',
      'stop_exit_codes',
      'max_memory_restart',
      'min_uptime',
      'wait_ready',
      'listen_timeout',
    ])
    const inherited = Object.keys(process.env).filter(
      (key) =>
        metadata.has(key) ||
        key.startsWith('pm_') ||
        key.startsWith('axm_') ||
        (args[0] === 'start' &&
          (/^AIVEOS_/.test(key) || ['PORT', 'CODEX_PORT', 'OPENCODE_PORT', 'CODEX_WS_URL'].includes(key))),
    )
    options = { ...options, unset: [...(options.unset ?? []), ...inherited] }
  }
  const bin = options.bin ?? pm2BinPath()
  if (bin) return run(process.execPath, [bin, ...args], options)
  return runShellLine('pm2', args, options)
}

export function pm2Available() {
  return runPm2(['-v'], { capture: true, allowFailure: true }).status === 0
}

/**
 * The env file is read at PM2 start, not inlined: editing aiveos.env and
 * running `pm2 restart <name> --update-env` must actually take effect, and the
 * file stays the single source of truth across updates.
 */
export function ecosystemSource({ name, cwd, script, envFile, outFile, errorFile }) {
  const lines = [
    '// Generated by the independent AiveOS manager.',
    '// Edit aiveos.env, not this file; then `pm2 restart <name> --update-env`.',
    "const fs = require('node:fs')",
    `const ENV_FILE = ${JSON.stringify(envFile)}`,
    'function readEnv(file) {',
    '  const values = {}',
    "  for (const line of fs.readFileSync(file, 'utf8').split(/\\r?\\n/)) {",
    '    const trimmed = line.trim()',
    "    if (!trimmed || trimmed.startsWith('#')) continue",
    "    const eq = trimmed.indexOf('=')",
    '    if (eq === -1) continue',
    '    const raw = trimmed.slice(eq + 1).trim()',
    '    values[trimmed.slice(0, eq).trim()] =',
    "      raw.length >= 2 && raw.startsWith('\"') && raw.endsWith('\"') ? JSON.parse(raw) : raw",
    '  }',
    '  return values',
    '}',
    'module.exports = {',
    '  apps: [{',
    `    name: ${JSON.stringify(name)},`,
    `    cwd: ${JSON.stringify(cwd)},`,
    `    script: ${JSON.stringify(script)},`,
    `    interpreter: ${JSON.stringify(process.execPath)},`,
    "    exec_mode: 'fork',",
    '    instances: 1,',
    '    env: readEnv(ENV_FILE),',
    '    time: true,',
    '    autorestart: true,',
    '    max_restarts: 10,',
    '    restart_delay: 3000,',
    '    // The Hub reaps its default runner on SIGINT (up to 10 s); PM2 must not',
    '    // kill the process before that, or the runner child keeps the ports.',
    '    kill_timeout: 20000,',
    '    shutdown_with_message: true,',
    '    treekill: true,',
    '    windowsHide: true,',
    `    out_file: ${JSON.stringify(outFile)},`,
    `    error_file: ${JSON.stringify(errorFile)},`,
    '    merge_logs: true,',
    '  }],',
    '}',
    '',
  ]
  return lines.join('\n')
}

export function pm2Delete(name, options = {}) {
  // Old Windows installs may only kill the Node parent. Capture its own
  // descendants first so an orphaned CLI cannot keep the replacement's port.
  const app = isWindows ? pm2Describe(name, options) : undefined
  const descendants = app?.pid ? windowsDescendants(app.pid) : []
  const result = runPm2(['delete', name], { ...options, allowFailure: true })
  if ((app || options.strict) && result.status !== 0) fail(`could not delete PM2 app ${name}`)
  if (result.status === 0) reapWindowsDescendants(descendants)
}

export function pm2Start({ ecosystemFile, cwd, name, releaseDir }) {
  runPm2(['start', ecosystemFile, '--update-env'], { cwd })
  const app = pm2Describe(name)
  if (!app || (releaseDir && path.relative(releaseDir, app.pm2_env?.pm_cwd ?? '') !== '')) {
    fail(`PM2 did not start ${name} from the expected release directory`)
  }
  runPm2(['save'])
}

export function pm2Describe(name, options = {}) {
  const result = runPm2(['jlist', '--silent'], {
    ...options,
    env: { ...options.env, PM2_SILENT: 'true' },
    capture: true,
    allowFailure: !options.strict,
  })
  if (result.status !== 0) return undefined
  try {
    // Some PM2 versions print daemon notices before the single-line JSON.
    const apps = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1))
    return apps.find((app) => app.name === name)
  } catch {
    if (options.strict) fail('Could not read the PM2 application list')
    return undefined
  }
}
