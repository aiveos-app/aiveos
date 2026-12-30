/**
 * Offline-ready prepared update staging, verification, and cache reclamation.
 *
 * Deliberately dependency-free: packaged with deploy/manager.mjs.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fail, readEnvFile, readJson, writeAtomic } from './common.mjs'
import { stageApp, stageManager } from './dependencies.mjs'
import { isPidAlive, isTerminal, lockInstall, readJob } from './job.mjs'
import { readManifest, SHA, validateManifest, validChannel } from './manifest.mjs'
import { preparePm2 } from './releaseSwitch.mjs'

const json = (file, value) => writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`)

export function preparedFile(stateDir, channel) {
  if (!validChannel(channel)) fail('Invalid update channel')
  return path.join(stateDir, `update-prepared-${channel}.json`)
}

export function preparedManifest(file, source, channel, publicKey, active, { allowHttpTest = false } = {}) {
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
      return validateManifest(source, channel, publicKey, Buffer.from(saved.raw, 'base64'), saved.signature, {
        allowHttpTest,
      })
    }
  } catch {
    // A damaged or superseded cache must be prepared again before use.
  }
  fs.rmSync(file, { force: true })
  fail('update_not_prepared')
}

export function prunePrepared(target, stateDir) {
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

export async function prepareUpdate({
  target,
  env,
  source,
  channel,
  publicKey,
  expectedSha256,
  configuredMirrors,
  allowHttpTest = false,
  noStart = false,
}) {
  const envFile = path.join(target, 'aiveos.env')
  const stateDir = env.AIVEOS_STATE_DIR
  if (!stateDir || typeof expectedSha256 !== 'string' || !SHA.test(expectedSha256)) fail('Invalid preparation target')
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
  if (active.channel === channel && active.appSha256 === expectedSha256) return
  await preparePm2(target, env, 'prepared', console.log, { noStart })
  const { manifest, raw, signature, winningMirror, mirrors } = await readManifest(
    source,
    channel,
    undefined,
    publicKey,
    {
      configuredMirrors,
      stateDir,
      note: console.log,
      allowHttpTest,
    },
  )
  if (manifest.artifacts.app.sha256 !== expectedSha256) fail('update_target_changed')
  const downloadCtx = {
    tag: manifest.tag,
    mirrors,
    preferredUrl: winningMirror?.url,
    stateDir,
    note: console.log,
    env,
    allowHttpTest,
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
