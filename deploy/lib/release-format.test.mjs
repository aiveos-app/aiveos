import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { dependencyFingerprint } from './release-format.mjs'

test('dependency identity is independent of the application version but changes with the lock and Node runtime', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-dependency-identity-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const lock = {
    version: '1.0.0',
    packages: {
      '': { version: '1.0.0' },
      'apps/server': { version: '1.0.0' },
      'node_modules/ws': { version: '8.0.0' },
    },
  }
  function write(relative, value) {
    const file = path.join(root, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(value))
  }
  for (const workspace of ['', 'apps/server', 'apps/web', 'packages/protocol']) {
    write(path.join(workspace, 'package.json'), { version: '1.0.0', dependencies: { ws: '^8.0.0' } })
  }
  write('package-lock.json', lock)
  const first = dependencyFingerprint(root, '22.0.0')
  write('apps/server/package.json', { version: '1.0.1', dependencies: { ws: '^8.0.0' } })
  lock.packages['apps/server'].version = '1.0.1'
  write('package-lock.json', lock)
  assert.equal(dependencyFingerprint(root, '22.0.0'), first)
  assert.notEqual(dependencyFingerprint(root, '22.0.1'), first)
  lock.packages['node_modules/ws'].version = '8.0.1'
  write('package-lock.json', lock)
  assert.notEqual(dependencyFingerprint(root, '22.0.0'), first)
})
