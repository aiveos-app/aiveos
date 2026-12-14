import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearStaleNativeAcpAuth, findCli } from './connection.js'

const windows = process.platform === 'win32'
const executableName = windows ? 'agy.exe' : 'agy'
let profile: string

function writeExecutable(file: string) {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, '', { mode: 0o700 })
}

describe('Antigravity CLI discovery', () => {
  beforeEach(() => {
    profile = mkdtempSync(path.join(os.tmpdir(), 'aiveos-agy-cli-'))
    vi.spyOn(os, 'homedir').mockReturnValue(profile)
    vi.stubEnv('PATH', '')
    vi.stubEnv('LOCALAPPDATA', undefined)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    rmSync(profile, { recursive: true, force: true })
  })

  it('finds a CLI installed later at the default location without relying on PATH', () => {
    const binary = windows
      ? path.join(profile, 'AppData', 'Local', 'agy', 'bin', executableName)
      : path.join(profile, '.local', 'bin', executableName)
    expect(findCli()).toBeUndefined()
    writeExecutable(binary)
    expect(findCli()).toBe(binary)
  })

  it.runIf(windows)('uses the running user’s LOCALAPPDATA when Windows provides it', () => {
    const appData = path.join(profile, 'redirected local data')
    vi.stubEnv('LOCALAPPDATA', appData)
    const binary = path.join(appData, 'agy', 'bin', executableName)
    writeExecutable(binary)
    expect(findCli()).toBe(binary)
  })

  it('skips directories named like the CLI and handles a quoted absolute PATH entry', () => {
    const first = path.join(profile, 'first')
    const second = path.join(profile, 'custom path')
    mkdirSync(path.join(first, executableName), { recursive: true })
    const binary = path.join(second, executableName)
    writeExecutable(binary)
    vi.stubEnv('PATH', [first, `"${second}"`].join(path.delimiter))
    expect(findCli()).toBe(binary)
  })

  it('uses a configured executable and reports missing overrides even with agy on PATH', () => {
    const onPath = path.join(profile, 'on-path')
    const explicit = path.join(profile, 'pinned', executableName)
    writeExecutable(path.join(onPath, executableName))
    writeExecutable(explicit)
    vi.stubEnv('PATH', onPath)
    expect(findCli(explicit)).toBe(explicit)
    expect(findCli(path.join(profile, 'missing', executableName))).toBeUndefined()
  })

  it.skipIf(windows)('requires execute permission on Unix', () => {
    const binary = path.join(profile, executableName)
    writeExecutable(binary)
    chmodSync(binary, 0o600)
    vi.stubEnv('PATH', profile)
    expect(findCli()).toBeUndefined()
  })
})

describe('Antigravity native ACP authentication', () => {
  let cache: string
  let settings: string

  beforeEach(() => {
    profile = mkdtempSync(path.join(os.tmpdir(), 'aiveos-agy-auth-'))
    const cli = path.join(profile, '.gemini', 'antigravity-cli')
    settings = path.join(cli, 'settings.json')
    cache = path.join(cli, 'cache', 'acp-auth-state.json')
    mkdirSync(path.dirname(cache), { recursive: true })
    writeFileSync(cache, JSON.stringify({ methodId: 'gemini-api-key' }))
  })

  afterEach(() => rmSync(profile, { recursive: true, force: true }))

  it('clears the stale key selection for an existing native Google login', () => {
    const credentials = path.join(profile, '.gemini', 'oauth_creds.json')
    writeFileSync(credentials, '{}')
    writeFileSync(settings, '{}')
    clearStaleNativeAcpAuth(profile, {})
    expect(existsSync(cache)).toBe(false)
    expect(existsSync(credentials)).toBe(true)
  })

  it('keeps an API key explicitly requested by the launch environment or native settings', () => {
    clearStaleNativeAcpAuth(profile, { GEMINI_API_KEY: 'example' })
    expect(existsSync(cache)).toBe(true)
    writeFileSync(settings, JSON.stringify({ modelProvider: 'gemini' }))
    clearStaleNativeAcpAuth(profile, {})
    expect(existsSync(cache)).toBe(true)
  })
})
