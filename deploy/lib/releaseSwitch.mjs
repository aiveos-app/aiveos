/**
 * Transactional release switching, PM2 service management, crash recovery,
 * health verification, and OS startup registration.
 *
 * Deliberately dependency-free: packaged with deploy/manager.mjs.
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  ecosystemSource,
  ensureDir,
  fail,
  isWindows,
  pm2Delete,
  pm2Describe,
  readEnvFile,
  readJson,
  requestLoopback,
  runPm2,
  waitForPortsFree,
  writeAtomic,
  writeEnvFile,
} from './common.mjs'
import { runNpmWithMirrorFallback } from './npmInstall.mjs'
import { requireInstallationAccount, servicePorts } from './installConfig.mjs'
import { lockInstall } from './job.mjs'
import { sameCommit } from './manifest.mjs'
import { registerPosixStartup } from './startup-posix.mjs'
import { registerWindowsStartup } from './startup-windows.mjs'

const json = (file, value) => writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`)
const readText = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null)
const restoreFile = (file, data) => (data === null ? fs.rmSync(file, { force: true }) : writeAtomic(file, data))

export function pm2Options(target, env) {
  return { cwd: target, bin: env.AIVEOS_PM2_BIN, env: { PM2_HOME: env.PM2_HOME } }
}

export async function preparePm2(target, env, mode = 'online', note = console.log, { noStart = false } = {}) {
  const prefix = path.join(target, 'manager', 'tools')
  process.env.npm_config_prefix = prefix
  process.env.PM2_HOME = env.PM2_HOME
  const bin = path.join(prefix, ...(isWindows ? [] : ['lib']), 'node_modules', 'pm2', 'bin', 'pm2')
  if (!noStart && !fs.existsSync(bin)) {
    if (mode === 'prepared') fail('update_not_prepared')
    await runNpmWithMirrorFallback(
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

export async function getHealth(env) {
  const hub = env.AIVEOS_ROLE === 'hub'
  const tls = hub && env.AIVEOS_HUB_TLS === 'on'
  const port = Number(hub ? env.PORT : env.AIVEOS_RUNNER_PORT)
  const url = `${tls ? 'https' : 'http'}://127.0.0.1:${port}${hub ? '/api/hub' : '/api/manager-health'}`
  const response = await requestLoopback(url, tls ? env.AIVEOS_HUB_CA_FILE : undefined, 3000)
  return { status: response.status, result: response.status === 200 ? JSON.parse(response.body) : null }
}

export function startService(target, env, dir, options = pm2Options(target, env)) {
  runPm2(['start', path.join(target, 'ecosystem.config.cjs'), '--update-env'], options)
  const app = pm2Describe(env.AIVEOS_PM2_NAME, options)
  if (!app || path.relative(dir, app.pm2_env?.pm_cwd ?? '') !== '')
    fail('PM2 did not start the expected application release')
}

export async function healthy(env, release, timeout = 60000) {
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

export function ecosystem(target, dir, env) {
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

export async function switchRelease(target, dir, env, manifest, managerVersion, phase, { noStart = false } = {}) {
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

export async function recover(target, env, restart = true) {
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

export async function registerStartup(target, env, managerVersion, note, { noStart = false } = {}) {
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

export async function startInstalledService(target, targetOption) {
  if (typeof targetOption !== 'string' || !fs.existsSync(target))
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
