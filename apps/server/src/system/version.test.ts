import { describe, expect, it } from 'vitest'
import type { UpdateChannel } from '@aiveos/protocol'
import { cachedUpdateAvailable, compareVersions, updateAvailable } from './version.js'

const latest = (serverVersion: string, webVersion: string, channel: UpdateChannel = 'stable', commit = 'abc') => ({
  serverVersion,
  webVersion,
  commit,
  channel,
  tag: channel === 'latest' ? 'latest' : 'v1.0.0',
  createdAt: null,
  artifact: { file: 'x.tar.gz', sha256: 'a'.repeat(64), bytes: 1 },
})

const current = (
  serverVersion: string,
  webVersion: string | null,
  channel: UpdateChannel = 'stable',
  commit = 'def',
) => ({
  serverVersion,
  webVersion,
  commit,
  dirty: false,
  channel,
})

describe('compareVersions', () => {
  it('orders numeric segments', () => {
    expect(compareVersions('0.1.31', '0.1.30')).toBe(1)
    expect(compareVersions('0.1.30', '0.1.31')).toBe(-1)
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0)
  })

  it('treats unparseable input as equal', () => {
    expect(compareVersions('latest', '1.0.0')).toBe(0)
  })
})

describe('updateAvailable', () => {
  it('offers new versions of the shared app', () => {
    expect(updateAvailable(current('0.1.31', '0.1.57'), latest('0.1.32', '0.1.57'))).toBe(true)
    expect(updateAvailable(current('0.1.31', '0.1.57'), latest('0.1.31', '0.1.58'))).toBe(true)
  })

  it('offers a new main commit even when package versions are unchanged', () => {
    expect(updateAvailable(current('0.1.31', '0.1.57', 'latest'), latest('0.1.31', '0.1.57', 'latest'))).toBe(true)
    expect(updateAvailable(current('0.1.31', '0.1.57', 'latest', 'abc'), latest('0.1.31', '0.1.57', 'latest'))).toBe(
      false,
    )
  })

  it('allows an explicit channel switch, including a downgrade to stable', () => {
    expect(updateAvailable(current('0.1.31', '0.1.57', 'latest', 'abc'), latest('0.1.31', '0.1.57'))).toBe(true)
    expect(updateAvailable(current('0.1.32', '0.1.58', 'latest'), latest('0.1.31', '0.1.57'))).toBe(true)
  })

  it('does not offer the same commit or a stable downgrade', () => {
    expect(updateAvailable(current('0.1.31', '0.1.57', 'stable', 'abc'), latest('0.1.31', '0.1.57'))).toBe(false)
    expect(updateAvailable(current('0.1.31', '0.1.57'), latest('0.1.30', '0.1.99'))).toBe(false)
  })
})

describe('cachedUpdateAvailable', () => {
  it('requires at least one workspace to advance and neither to downgrade', () => {
    const installed = current('0.1.31', '0.1.57', 'latest')
    expect(cachedUpdateAvailable(installed, latest('0.1.31', '0.1.58'))).toBe(true)
    expect(cachedUpdateAvailable(installed, latest('0.1.32', '0.1.57'))).toBe(true)
    expect(cachedUpdateAvailable(installed, latest('0.1.32', '0.1.56'))).toBe(false)
    expect(cachedUpdateAvailable(installed, latest('0.1.30', '0.1.58'))).toBe(false)
    expect(cachedUpdateAvailable(installed, latest('0.1.31', '0.1.57', 'latest'))).toBe(false)
  })
})
