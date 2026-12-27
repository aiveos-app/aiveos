import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const MAX_PM2_OUTPUT_BYTES = 4 * 1024 * 1024

let cached: Promise<string | null> | undefined

function npmCliPath(): string | null {
  for (const candidate of [
    process.env.npm_execpath,
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ]) {
    if (candidate && /\.c?js$/.test(candidate) && fs.existsSync(candidate)) return candidate
  }
  return null
}

async function resolvePm2Bin(): Promise<string | null> {
  const explicit = process.env.AIVEOS_PM2_BIN?.trim()
  if (explicit && fs.existsSync(explicit)) return explicit
  try {
    const cli = npmCliPath()
    if (cli) {
      const root = await new Promise<string | undefined>((resolve) => {
        execFile(
          process.execPath,
          [cli, 'root', '-g'],
          { encoding: 'utf8', windowsHide: true, timeout: 10_000, maxBuffer: 64 * 1024 },
          (err, stdout) => {
            if (err) return resolve(undefined)
            resolve(stdout.trim().split(/\r?\n/).pop())
          },
        )
      })
      if (root) {
        const bin = path.join(root, 'pm2', 'bin', 'pm2')
        if (fs.existsSync(bin)) return bin
      }
    }
  } catch {
    // Fall through to PATH below.
  }
  return process.platform === 'win32' ? null : 'pm2'
}

/**
 * Resolve PM2's JS entry rather than its `.cmd` shim.
 *
 * The server is started by PM2, so the daemon exists, but the CLI is not a
 * dependency of this package. `AIVEOS_PM2_BIN` is the escape hatch for
 * unusual global layouts.
 */
export function pm2Bin(): Promise<string | null> {
  cached ??= resolvePm2Bin()
  return cached
}

export interface Pm2Result {
  code: number | null
  stdout: string
  stderr: string
}

/** Remove metadata injected by PM2 while retaining the caller's configuration. */
export function stripPm2Metadata(env: NodeJS.ProcessEnv): void {
  if (env.pm_id === undefined && env.NODE_APP_INSTANCE === undefined && !env.pm_exec_path) return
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
  for (const key of Object.keys(env)) {
    if (metadata.has(key) || key.startsWith('pm_') || key.startsWith('axm_')) delete env[key]
  }
}

export async function runPm2(args: string[], timeoutMs = 30_000): Promise<Pm2Result> {
  const bin = await pm2Bin()
  if (!bin) throw new Error('pm2_not_found')
  // Starting an independent worker must not inherit the managed application's
  // name, script or process metadata. The worker loads its installation config
  // from disk, and PM2_HOME/PATH/proxy settings are retained.
  const env = { ...process.env }
  const managed = env.pm_id !== undefined || env.NODE_APP_INSTANCE !== undefined || env.pm_exec_path
  stripPm2Metadata(env)
  if (managed && args[0] === 'start') {
    for (const key of Object.keys(env)) {
      if (key.startsWith('AIVEOS_')) delete env[key]
    }
  }
  return new Promise((resolve, reject) => {
    const child =
      bin === 'pm2'
        ? spawn('pm2', args, { windowsHide: true, env })
        : spawn(process.execPath, [bin, ...args], { windowsHide: true, env })
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let stdoutBytes = 0
    let stderrBytes = 0
    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdoutBytes >= MAX_PM2_OUTPUT_BYTES) return
      const remaining = MAX_PM2_OUTPUT_BYTES - stdoutBytes
      const slice = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining)
      stdoutChunks.push(slice)
      stdoutBytes += slice.length
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBytes >= MAX_PM2_OUTPUT_BYTES) return
      const remaining = MAX_PM2_OUTPUT_BYTES - stderrBytes
      const slice = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining)
      stderrChunks.push(slice)
      stderrBytes += slice.length
    })
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error('pm2_timeout'))
    }, timeoutMs)
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      resolve({
        code,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
      })
    })
  })
}
