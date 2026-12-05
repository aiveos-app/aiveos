import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { terminalEnvironment } from './terminalEnv.js'

describe('terminal environment', () => {
  const installDir = path.resolve('test-installation')
  const releaseDir = path.join(installDir, 'releases', 'version')
  const managerTools = path.join(installDir, 'manager', 'tools', 'bin')
  const userBin = path.resolve('user-bin')
  const otherBins = path.join(releaseDir, 'node_modules', '.bin')

  it('removes installer and PM2 settings while preserving the user environment', () => {
    const source = {
      npm_config_prefix: managerTools,
      NPM_CONFIG_PREFIX: managerTools,
      npm_config_local_prefix: releaseDir,
      npm_lifecycle_event: 'start',
      npm_package_name: 'aiveos',
      npm_config_registry: 'https://registry.npmjs.org/',
      AIVEOS_RUNNER_TOKEN: 'test-token',
      AIVEOS_WORKDIR: '/workspace',
      PM2_HOME: managerTools,
      pm_id: '1',
      pm_exec_path: 'runner.js',
      name: 'aiveos-runner',
      NODE_APP_INSTANCE: '0',
      NODE_ENV: 'production',
      OPENCODE_SERVER_PASSWORD: 'test-password',
      PWD: releaseDir,
      PATH: [userBin, managerTools, otherBins].join(path.delimiter),
      HOME: '/home/user',
      NVM_DIR: '/home/user/.nvm',
      CUDA_HOME: '/usr/local/cuda',
      HTTPS_PROXY: 'http://proxy.example.test:8080',
    }
    const result = terminalEnvironment({ installDir, releaseDir }, source)
    expect(result).toEqual({
      npm_config_registry: source.npm_config_registry,
      PATH: userBin,
      HOME: source.HOME,
      NVM_DIR: source.NVM_DIR,
      CUDA_HOME: source.CUDA_HOME,
      HTTPS_PROXY: source.HTTPS_PROXY,
      TERM: 'xterm-256color',
    })
    expect(source.npm_config_prefix).toBe(managerTools)
    expect(source.AIVEOS_RUNNER_TOKEN).toBe('test-token')
  })

  it('preserves unrelated variables and paths for standalone launches', () => {
    const adjacentPath = path.join(installDir, 'manager-backup', 'bin')
    expect(terminalEnvironment({ installDir, releaseDir }, { name: 'user', Path: adjacentPath })).toEqual({
      name: 'user',
      Path: adjacentPath,
      TERM: 'xterm-256color',
    })
  })
})
