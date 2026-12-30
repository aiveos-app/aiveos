/** Stream one locked npm archive at a time. Nothing from the cache is trusted. */
import crypto from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { verifyBinary } from './cliPackages.mjs'
import { fail, npmCliPath, runNpm } from './common.mjs'
import { extractArchive } from './manifest.mjs'
import {
  downloadUrl,
  readMirrorHealth,
  recordNpmRegistrySuccess,
  resolveNpmRegistries,
  trustedUrl,
} from './mirrors.mjs'

const CHUNK = 64 * 1024

function npmSettings(stage, settings) {
  const env = { ...process.env, ...settings }
  // Respect cache, offline mode and registry from the installing account's
  // npmrc. Never request or forward authentication settings.
  const result = runNpm(['config', 'get', 'cache', 'registry', 'offline', '--workspaces=false'], {
    cwd: stage,
    capture: true,
    allowFailure: true,
    timeout: 15_000,
    unset: ['npm_config_prefix'],
  })
  if (result.status === 0) {
    for (const line of result.stdout.split(/\r?\n/)) {
      const match = /^(cache|registry|offline)=(.+)$/.exec(line)
      if (match && match[2] !== 'https://registry.npmjs.org/') env[`npm_config_${match[1]}`] ??= match[2]
    }
  }
  const windows = process.platform === 'win32' && env.LOCALAPPDATA
  const cache =
    env.npm_config_cache ||
    env.NPM_CONFIG_CACHE ||
    (windows ? path.join(windows, 'npm-cache') : path.join(os.homedir(), '.npm'))
  return { env, cache: path.resolve(stage, cache, '_cacache') }
}

function cachePath(cache, integrity) {
  const hex = Buffer.from(integrity.slice(7), 'base64').toString('hex')
  return path.join(cache, 'content-v2/sha512', hex.slice(0, 2), hex.slice(2, 4), hex.slice(4))
}

// Populate npm's own content-addressed cache, with its normal integrity,
// atomic publication and garbage collection. No separate archive store.
async function cacheDownload(file, cache, entry, name, note) {
  try {
    const npm = npmCliPath()
    if (!npm) fail('No npm CLI module')
    const cacache = createRequire(fs.realpathSync(npm))('cacache')
    const key = `pacote:tarball:${entry.name ?? name}@${entry.version}`
    await pipeline(
      fs.createReadStream(file, { highWaterMark: CHUNK }),
      cacache.put.stream(cache, key, { integrity: entry.integrity, memoize: false }),
    )
  } catch {
    note?.(`npm archive cache unavailable for ${name}`)
  }
}

async function verify(file, integrity) {
  const digest = crypto.createHash('sha512')
  for await (const chunk of fs.createReadStream(file, { highWaterMark: CHUNK })) digest.update(chunk)
  if (`sha512-${digest.digest('base64')}` !== integrity) fail('update_checksum_mismatch')
}

async function fetchArchive({ entry, name }, file, { env, cache, stateDir, allowHttpTest = false }) {
  const cached = cachePath(cache, entry.integrity)
  // Snapshot before checking SRI, so concurrent npm cache maintenance cannot
  // replace a checked archive between the tar listing and extraction.
  if (fs.lstatSync(cached, { throwIfNoEntry: false })?.isFile()) {
    try {
      await pipeline(
        fs.createReadStream(cached, { highWaterMark: CHUNK }),
        fs.createWriteStream(file, { flags: 'wx', mode: 0o600 }),
      )
      await verify(file, entry.integrity)
      return false
    } catch (error) {
      fs.rmSync(file, { force: true })
      if (error.code !== 'ENOENT' && error.message !== 'update_checksum_mismatch') throw error
    }
  }
  if (/^(true|1)$/i.test(env.npm_config_offline ?? env.NPM_CONFIG_OFFLINE)) fail(`Offline npm cache miss: ${name}`)
  const resolved = trustedUrl(entry.resolved, { allowHttpTest })
  if (resolved.search || !resolved.pathname.endsWith('.tgz')) fail('Invalid locked CLI archive')
  const registries = resolveNpmRegistries({ env, health: readMirrorHealth(stateDir) })
  let mismatch = false
  for (const registry of registries) {
    try {
      const base = trustedUrl(registry, { allowHttpTest })
      if (base.search) fail('Invalid npm registry')
      const url = base.href.replace(/\/+$/, '') + resolved.pathname
      await downloadUrl(url, file, { timeout: 10 * 60_000, allowHttpTest })
      await verify(file, entry.integrity)
      if (registries.length > 1) recordNpmRegistrySuccess(stateDir, registry)
      return true
    } catch (error) {
      fs.rmSync(file, { force: true })
      mismatch ||= error.message === 'update_checksum_mismatch'
      if (error.code === 'ENOSPC' || error.code === 'ENOMEM') throw error
    }
  }
  fail(mismatch ? 'update_checksum_mismatch' : `Failed to download CLI package: ${name}`)
}

function sanitize(dir) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, item.name)
    if (!item.isDirectory() && !item.isFile()) fail('update_archive_unsafe_type')
    if (process.platform !== 'win32') {
      const mode = item.isDirectory() || fs.statSync(file).mode & 0o111 ? 0o755 : 0o644
      fs.chmodSync(file, mode & ~process.umask())
    }
    if (item.isDirectory()) sanitize(file)
  }
}

export async function installCliPackages(stage, packages, ctx) {
  const settings = npmSettings(stage, ctx.env)
  for (const item of packages) {
    const tmp = fs.mkdtempSync(path.join(stage, '.cli-'))
    try {
      const archive = path.join(tmp, 'locked.tgz')
      const downloaded = await fetchArchive(item, archive, { ...ctx, ...settings })
      extractArchive(archive, tmp, { npmPackage: true })
      sanitize(tmp)
      const contents = path.join(tmp, 'package')
      verifyBinary(contents, item)
      const destination = path.join(stage, item.key)
      // npm created both node_modules and the scope for the launcher.
      const scope = path.dirname(destination)
      if (
        !fs.lstatSync(scope).isDirectory() ||
        !fs.lstatSync(path.dirname(scope)).isDirectory() ||
        fs.existsSync(destination)
      )
        fail('Invalid CLI installation directory')
      fs.renameSync(contents, destination)
      if (downloaded) await cacheDownload(archive, settings.cache, item.entry, item.name, ctx.note)
    } finally {
      fs.rmSync(tmp, { force: true, recursive: true })
    }
  }
}
