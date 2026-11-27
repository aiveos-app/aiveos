import fs from 'node:fs'
import path from 'node:path'
import type { BuildInfo, UpdateManager, UpdateScope } from '@aiveos/protocol'
import type { Config } from '../config.js'

export interface DeploymentInfo {
  scope: UpdateScope
  role: 'hub' | 'runner'
  sharedInstall: boolean
  manager: UpdateManager
  supported: boolean
  reason: string | null
  manualCommand: string | null
  /** PM2 process name; null when this deployment is not PM2-managed. */
  pm2Name: string | null
}

/** Minimal `KEY=VALUE` reader, matching `deploy/lib/common.mjs`. */
export function readEnvFile(file: string): Record<string, string> {
  let raw: string
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch {
    return {}
  }
  const values: Record<string, string> = {}
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq === -1) continue
    const value = trimmed.slice(eq + 1).trim()
    values[trimmed.slice(0, eq).trim()] = unquote(value)
  }
  return values
}

function unquote(value: string): string {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try {
      return JSON.parse(value) as string
    } catch {
      return value.slice(1, -1)
    }
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1)
  return value
}

function isDocker(): boolean {
  return fs.existsSync('/.dockerenv')
}

/**
 * What this process is, how it can be restarted, and whether that is supported.
 *
 * The role comes from `<installDir>/aiveos.env`, not from `process.env`:
 * the Hub spawns its default runner with the Hub's environment, so the child
 * would otherwise report itself as the Hub. The explicit child marker from
 * `hub.ts` is what distinguishes "ships with the Hub" from a real runner.
 */
export function deploymentInfo(config: Config, build: BuildInfo, options: { docker?: boolean } = {}): DeploymentInfo {
  const env = readEnvFile(path.join(config.installDir, 'aiveos.env'))
  const role: 'hub' | 'runner' = env.AIVEOS_ROLE === 'runner' || env.AIVEOS_HUB_URL ? 'runner' : 'hub'
  const sharedInstall = process.env.AIVEOS_DEFAULT_RUNNER_CHILD === '1'
  const pm2Name = process.env.AIVEOS_PM2_NAME?.trim() || null
  const pm2Detected = process.env.pm_id !== undefined || process.env.NODE_APP_INSTANCE !== undefined
  // Injectable because the test suite itself runs inside a Docker container in
  // CI; `/.dockerenv` would otherwise turn every manager test into "docker".
  const docker = options.docker ?? isDocker()
  const installedByManager =
    (env.AIVEOS_ROLE === 'hub' || env.AIVEOS_ROLE === 'runner') &&
    env.AIVEOS_PM2_NAME === pm2Name &&
    Boolean(env.AIVEOS_MANAGER)

  let manager: UpdateManager = 'unknown'
  // A one-line installation inside a development container is still managed
  // by its own PM2 instance. Image-based deployments retain host-side updates.
  if (pm2Name && pm2Detected && (!docker || installedByManager)) manager = 'pm2'
  else if (docker) manager = 'docker'
  else if (process.platform === 'win32') manager = 'nssm'

  const scope: UpdateScope = sharedInstall || role === 'runner' ? 'runner' : pm2Name ? 'hub' : 'standalone'

  const manualCommand =
    manager === 'docker'
      ? 'docker compose pull && docker compose up -d'
      : config.update.managerPath && fs.existsSync(config.update.managerPath)
        ? `node "${config.update.managerPath}" update --target="${config.installDir}"`
        : process.platform === 'win32'
          ? 'scripts\\windows\\update-service.bat'
          : 'npm ci && npm run build:all'
  const managerReady = Boolean(config.update.managerPath && fs.existsSync(config.update.managerPath))

  let reason: string | null = null
  if (sharedInstall) reason = 'update_via_hub'
  else if (manager === 'docker') reason = 'docker'
  else if (!config.update.enabled) reason = 'update_disabled'
  else if (manager === 'pm2') reason = managerReady ? null : 'manager_missing'
  else if (build.builtAt === null) reason = 'development_mode'
  else if (process.platform === 'win32') reason = 'windows_service'
  else reason = 'standalone'

  return {
    scope,
    role,
    sharedInstall,
    manager,
    supported: manager === 'pm2' && !sharedInstall && config.update.enabled && managerReady,
    reason,
    manualCommand,
    pm2Name,
  }
}
