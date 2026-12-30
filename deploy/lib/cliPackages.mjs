/** Platform-specific, optional CLI binaries from the authenticated runtime lock. */
import fs from 'node:fs'
import path from 'node:path'
import { fail, readJson } from './common.mjs'

const CLAUDE = '@anthropic-ai/claude-agent-sdk'
const CODEX = '@openai/codex'
const OPENCODE = '@opencode/cli'

function matches(values, current) {
  if (!values) return true
  const list = [values].flat()
  return !list.includes(`!${current}`) && (list.includes(current) || list.every((item) => item.startsWith('!')))
}

function binaryPath(parent, platform, arch) {
  const ext = platform === 'win32' ? '.exe' : ''
  if (parent === CLAUDE) return `claude${ext}`
  if (parent === OPENCODE) return `bin/opencode${ext}`
  const cpu = { x64: 'x86_64', arm64: 'aarch64' }[arch]
  const os = { win32: 'pc-windows-msvc', linux: 'unknown-linux-musl', darwin: 'apple-darwin' }[platform]
  return `vendor/${cpu}-${os}/bin/codex${ext}`
}

export function cliPackages(lock, { platform = process.platform, arch = process.arch, libc } = {}) {
  if (platform === 'linux') libc ??= process.report.getReport().header.glibcVersionRuntime ? 'glibc' : 'musl'
  const result = []
  for (const parent of [CLAUDE, CODEX, OPENCODE]) {
    const owner = lock.packages[`node_modules/${parent}`]
    if (!owner || owner.dev) continue
    const before = result.length
    for (const name of Object.keys(owner.optionalDependencies ?? {})) {
      if (!name.startsWith(`${parent}-`)) continue
      if (!/^@[a-z0-9-]+\/[a-z0-9-]+$/.test(name)) fail('Invalid CLI package name')
      const key = `node_modules/${name}`
      const entry = lock.packages[key]
      if (!entry) fail(`Missing optional package in runtime lock: ${name}`)
      if (!matches(entry.os, platform) || !matches(entry.cpu, arch) || !matches(entry.libc, libc)) continue
      result.push({ name, key, parent, entry, binary: binaryPath(parent, platform, arch) })
    }
    if (result.length === before) fail(`Missing platform package in runtime lock for ${parent}`)
  }
  return result
}

// Only remove script-free leaf packages from the disposable npm-ci input.
// Never rewrite the release lock or a previously published dependency tree.
export function smallerLock(lock, packages) {
  const copy = structuredClone(lock)
  for (const { key, parent, name, entry } of packages) {
    if (
      !entry.optional ||
      entry.hasInstallScript ||
      entry.link ||
      entry.bin ||
      entry.dependencies ||
      entry.optionalDependencies ||
      entry.peerDependencies ||
      !/^sha512-[A-Za-z0-9+/]{86}==$/.test(entry.integrity)
    )
      fail(`Unsupported locked CLI package: ${name}`)
    delete copy.packages[key]
    delete copy.packages[`node_modules/${parent}`].optionalDependencies[name]
  }
  return copy
}

function executable(file) {
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || !stat.size) fail('Invalid CLI executable')
  fs.accessSync(file, fs.constants.X_OK)
}

function manifest(dir, name, version) {
  const pkg = readJson(path.join(dir, 'package.json'))
  if (pkg?.name !== name || pkg?.version !== version) fail(`Invalid installed package: ${name}`)
  return pkg
}

export function verifyBinary(dir, { entry, name, binary }) {
  manifest(dir, entry.name ?? name, entry.version)
  executable(path.join(dir, binary))
}

export function verifyCliPackages(dir, lock, packages = cliPackages(lock)) {
  for (const item of packages) verifyBinary(path.join(dir, item.key), item)
  for (const parent of new Set(packages.map((item) => item.parent))) {
    const key = `node_modules/${parent}`
    const pkg = manifest(path.join(dir, key), parent, lock.packages[key].version)
    if (parent === OPENCODE) {
      // The npm launcher can be named opencode.exe even on Unix.
      const bin = pkg.bin?.opencode
      if (!/^(?:\.\/)?bin\/opencode(?:\.exe)?$/.test(bin)) fail('Invalid OpenCode launcher')
      executable(path.join(dir, key, bin))
    }
    if (parent === CODEX) executable(path.join(dir, key, 'bin/codex.js'))
  }
}
