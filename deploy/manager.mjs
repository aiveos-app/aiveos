/** Independent installation and upgrade manager. Installed outside the application release tree. */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureDir, fail, generatedPin, one, parseArgs, readEnvFile, readJson } from './lib/common.mjs'
import { stageApp, stageManager } from './lib/dependencies.mjs'
import {
  defaultTarget,
  ensureLoopbackNoProxy,
  initialEnv,
  question,
  requireInstallationAccount,
} from './lib/installConfig.mjs'
import { isPidAlive, isTerminal, lockInstall, readJob, updateJob, writeJob } from './lib/job.mjs'
import { checkRequest, readManifest } from './lib/manifest.mjs'
import { DEFAULT_GITHUB_SOURCE, parseMirrorList, resolveMirrors, sourceUrl as parseSourceUrl } from './lib/mirrors.mjs'
import { preparedFile, preparedManifest, prepareUpdate } from './lib/preparedCache.mjs'
import {
  healthy,
  preparePm2,
  recover,
  registerStartup,
  startInstalledService,
  switchRelease,
} from './lib/releaseSwitch.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const command = process.argv[2]
const args = parseArgs(process.argv.slice(3))
const option = (name) => one(args[name])
const flag = (name) => option(name) === true || option(name) === 'true'
const noStart = flag('noStart')
const HTTP_TEST = flag('allowHttpTest') || process.env.AIVEOS_UPDATE_ALLOW_HTTP_TEST === '1'

const sourceUrl = (value) => parseSourceUrl(value, { allowHttpTest: HTTP_TEST })
const configuredMirrorsValue = (env) =>
  env?.AIVEOS_UPDATE_MIRRORS ?? option('mirrors') ?? process.env.AIVEOS_UPDATE_MIRRORS

async function main() {
  if (command === '--version') {
    console.log('AiveOS manager format 2')
    return
  }
  if (command === 'startup')
    return startInstalledService(path.resolve(String(option('target') ?? '')), option('target'))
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
      allowHttpTest: HTTP_TEST,
    })
    console.log(JSON.stringify({ ...manifest, preparationSupported: true }))
    return
  }
  if (installed) requireInstallationAccount(target, env)
  if (command === 'prepare') {
    return prepareUpdate({
      target,
      env,
      source,
      channel,
      publicKey: pinnedKey,
      expectedSha256: option('sha256'),
      configuredMirrors,
      allowHttpTest: HTTP_TEST,
      noStart,
    })
  }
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
      await preparePm2(target, env, mode, console.log, { noStart })
      await recover(target, env, !noStart)
      env = readEnvFile(envFile)
      if (!env.AIVEOS_ROLE) {
        if (command !== 'install' || request) fail('Installation recovery requires rerunning the installer')
        installed = false
      }
    } else if (fs.existsSync(path.join(target, 'transaction.json'))) {
      await recover(target, env, !noStart)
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
              { allowHttpTest: HTTP_TEST },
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
            allowHttpTest: HTTP_TEST,
          })
    const { manifest } = loaded
    if (request) checkRequest(request, manifest, env, target)
    if (installed && !request && !flag('yes')) {
      if (flag('nonInteractive')) fail('An installation already exists. Use --target for a new installation.')
      const current = readJson(path.join(target, 'active-release.json'))
      console.log(`Installed: ${current?.serverVersion ?? 'unknown'} (${current?.commit ?? 'unknown'})`)
      console.log(`Release: ${manifest.serverVersion} (${manifest.commit})`)
      if (
        !/^y(es)?$/i.test(
          await question('Upgrade this installation? [y/N] ', false, { nonInteractive: flag('nonInteractive') }),
        )
      ) {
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
      env = await initialEnv({
        target,
        role,
        source,
        channel,
        option,
        flag,
        args,
        managerDir: HERE,
        allowHttpTest: HTTP_TEST,
      })
      await preparePm2(target, env, 'online', note, { noStart })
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
      allowHttpTest: HTTP_TEST,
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
    else await switchRelease(target, dir, env, manifest, managerSha, phase, { noStart })
    fs.rmSync(path.join(target, '.installing'), { force: true })
    await registerStartup(target, env, managerSha, note, { noStart })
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
