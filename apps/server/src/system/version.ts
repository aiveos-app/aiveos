import fs from 'node:fs'
import path from 'node:path'
import type { UpdateCurrentInfo, UpdateReleaseInfo } from '@aiveos/protocol'

/**
 * Compare two `x.y.z` versions. Returns 0 for anything unparseable, which makes
 * the caller treat an odd feed as "no update" rather than offering a downgrade.
 */
export function compareVersions(a: string, b: string): number {
  const parse = (value: string): number[] | null => {
    const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(value.trim())
    if (!match) return null
    return [Number(match[1]), Number(match[2]), Number(match[3])]
  }
  const left = parse(a)
  const right = parse(b)
  if (!left || !right) return 0
  for (let index = 0; index < 3; index++) {
    if (left[index] !== right[index]) return left[index]! > right[index]! ? 1 : -1
  }
  return 0
}

/** The web version of the release currently on disk. */
export function readWebVersion(installDir: string): string | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(installDir, 'apps', 'web', 'package.json'), 'utf8')) as {
      version?: unknown
    }
    return typeof raw.version === 'string' ? raw.version : null
  } catch {
    return null
  }
}

/** Both deployment roles use the same compiled application release. */
export function updateAvailable(current: UpdateCurrentInfo, latest: UpdateReleaseInfo): boolean {
  // Explicit channel changes also work when stable and latest share a commit,
  // and when returning from a development build to an older stable version.
  if (current.channel !== latest.channel) return true
  if (current.commit === latest.commit && !current.dirty) return false
  // Main builds are identified by commit, even when package versions did not
  // change. Stable releases retain their monotonic version check.
  if (latest.channel === 'latest') return true
  const server = compareVersions(latest.serverVersion, current.serverVersion)
  if (server > 0) return true
  if (server < 0) return false
  return !current.webVersion || compareVersions(latest.webVersion, current.webVersion) >= 0
}

/** Cached releases are eligible only for forward version upgrades. */
export function cachedUpdateAvailable(current: UpdateCurrentInfo, latest: UpdateReleaseInfo): boolean {
  if (current.commit === latest.commit) return false
  const server = compareVersions(latest.serverVersion, current.serverVersion)
  const web = current.webVersion ? compareVersions(latest.webVersion, current.webVersion) : 0
  return server >= 0 && web >= 0 && (server > 0 || web > 0)
}
