import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const workspaces = ['apps/server', 'apps/web', 'packages/protocol']

/** The application version is independent of its reusable dependency tree. */
export function dependencyFingerprint(root, nodeVersion) {
  const hash = crypto.createHash('sha256')
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'))
  delete lock.version
  for (const workspace of ['', ...workspaces]) {
    if (lock.packages[workspace]) delete lock.packages[workspace].version
  }
  hash.update(JSON.stringify(lock))
  for (const workspace of ['', ...workspaces]) {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, workspace, 'package.json'), 'utf8'))
    delete pkg.version
    // Application development scripts are not part of runtime dependencies.
    delete pkg.scripts
    hash.update(`\0${JSON.stringify(pkg)}`)
  }
  hash.update(`\0${String(nodeVersion).replace(/^v/, '')}`)
  return hash.digest('hex')
}
