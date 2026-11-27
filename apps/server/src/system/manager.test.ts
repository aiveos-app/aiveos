import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BuildInfo } from '@aiveos/protocol'
import type { Config } from '../config.js'
import { deploymentInfo, readEnvFile } from './manager.js'

const dirs: string[] = []
const built: BuildInfo = { version: '0.1.31', commit: 'abc', dirty: false, builtAt: 1 }

function temp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-manager-'))
  dirs.push(dir)
  return dir
}

function config(installDir: string, enabled = true): Config {
  const managerPath = path.join(installDir, 'manager.mjs')
  fs.writeFileSync(managerPath, '')
  return {
    installDir,
    update: { enabled, channel: 'stable', managerPath, ttlMs: 0 },
  } as unknown as Config
}

function writeEnv(dir: string, body: string): void {
  fs.writeFileSync(path.join(dir, 'aiveos.env'), body)
}

beforeEach(() => {
  for (const name of ['AIVEOS_DEFAULT_RUNNER_CHILD', 'AIVEOS_PM2_NAME', 'pm_id', 'NODE_APP_INSTANCE']) {
    vi.stubEnv(name, undefined)
  }
})

afterEach(() => {
  vi.unstubAllEnvs()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('readEnvFile', () => {
  it('reads the same minimal syntax as the deploy scripts', () => {
    const dir = temp()
    writeEnv(dir, '# comment\nA=1\nB="two words"\nC=\n')
    expect(readEnvFile(path.join(dir, 'aiveos.env'))).toEqual({ A: '1', B: 'two words', C: '' })
  })

  it('decodes paths, quotes and newlines written by the install manager', () => {
    const dir = temp()
    const value = 'C:\\Program Files\\AiveOS\\manager.mjs'
    const text = 'one "quoted" line\nand another'
    writeEnv(dir, `PATH=${JSON.stringify(value)}\nTEXT=${JSON.stringify(text)}\nSINGLE='literal value'\n`)
    expect(readEnvFile(path.join(dir, 'aiveos.env'))).toEqual({ PATH: value, TEXT: text, SINGLE: 'literal value' })
  })
})

describe('deploymentInfo', () => {
  it('recognises a PM2 Hub and enables updates', () => {
    vi.stubEnv('AIVEOS_PM2_NAME', 'aiveos')
    vi.stubEnv('NODE_APP_INSTANCE', '0')
    const dir = temp()
    writeEnv(dir, 'AIVEOS_ROLE=hub\n')
    const info = deploymentInfo(config(dir), built, { docker: false })
    expect(info).toMatchObject({ manager: 'pm2', scope: 'hub', role: 'hub', supported: true, reason: null })
  })

  it('recognises a PM2 runner', () => {
    vi.stubEnv('AIVEOS_PM2_NAME', 'runner-a')
    vi.stubEnv('NODE_APP_INSTANCE', '0')
    const dir = temp()
    writeEnv(dir, 'AIVEOS_ROLE=runner\nAIVEOS_HUB_URL=wss://hub.example\n')
    expect(deploymentInfo(config(dir), built, { docker: false })).toMatchObject({
      manager: 'pm2',
      scope: 'runner',
      role: 'runner',
    })
  })

  it('marks the Hub default runner as shared and not independently updatable', () => {
    vi.stubEnv('AIVEOS_PM2_NAME', 'aiveos')
    vi.stubEnv('NODE_APP_INSTANCE', '0')
    vi.stubEnv('AIVEOS_DEFAULT_RUNNER_CHILD', '1')
    const dir = temp()
    writeEnv(dir, 'AIVEOS_ROLE=hub\n')
    expect(deploymentInfo(config(dir), built, { docker: false })).toMatchObject({
      scope: 'runner',
      sharedInstall: true,
      supported: false,
      reason: 'update_via_hub',
    })
  })

  it('detects Docker even when PM2-looking env is present', () => {
    vi.stubEnv('AIVEOS_PM2_NAME', 'aiveos')
    vi.stubEnv('NODE_APP_INSTANCE', '0')
    const dir = temp()
    writeEnv(dir, 'AIVEOS_ROLE=hub\n')
    expect(deploymentInfo(config(dir), built, { docker: true })).toMatchObject({
      manager: 'docker',
      supported: false,
      reason: 'docker',
    })
  })

  it('enables updates for an independently installed PM2 runner inside a container', () => {
    vi.stubEnv('AIVEOS_PM2_NAME', 'aiveos-runner')
    vi.stubEnv('NODE_APP_INSTANCE', '0')
    const dir = temp()
    const runner = config(dir)
    writeEnv(dir, 'AIVEOS_ROLE=runner\nAIVEOS_PM2_NAME=aiveos-runner\nAIVEOS_MANAGER=manager.mjs\n')
    expect(deploymentInfo(runner, built, { docker: true })).toMatchObject({
      manager: 'pm2',
      scope: 'runner',
      supported: true,
      reason: null,
      manualCommand: expect.stringContaining('manager.mjs'),
    })
  })

  it('refuses to self-update outside PM2', () => {
    const dir = temp()
    writeEnv(dir, 'AIVEOS_ROLE=hub\n')
    const info = deploymentInfo(config(dir), built, { docker: false })
    expect(info.supported).toBe(false)
    expect(info.manualCommand).toBeTruthy()
  })

  it('honours the off switch', () => {
    vi.stubEnv('AIVEOS_PM2_NAME', 'aiveos')
    vi.stubEnv('NODE_APP_INSTANCE', '0')
    const dir = temp()
    writeEnv(dir, 'AIVEOS_ROLE=hub\n')
    expect(deploymentInfo(config(dir, false), built, { docker: false })).toMatchObject({
      supported: false,
      reason: 'update_disabled',
    })
  })
})
