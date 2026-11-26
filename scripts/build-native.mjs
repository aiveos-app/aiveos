/** Compile and archive only node-pty's Linux native addon using the locked dependencies. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'linux' || !['x64', 'arm64'].includes(process.arch)) {
  throw new Error('node-pty native packages must be built on their supported Linux target')
}

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const out = path.resolve(process.argv[2] ?? 'release/native')
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'))
const pty = lock.packages['node_modules/node-pty']
const addon = lock.packages['node_modules/node-addon-api']

if (
  !pty ||
  !addon ||
  Object.keys(pty.dependencies ?? {}).join() !== 'node-addon-api' ||
  Object.keys(addon.dependencies ?? {}).length
) {
  throw new Error('The locked node-pty dependency tree changed. Update the native build inputs.')
}

fs.mkdirSync(out, { recursive: true })
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-node-pty-'))
try {
  const pkg = {
    name: 'aiveos-native-build',
    private: true,
    version: '1.0.0',
    dependencies: { 'node-pty': pty.version },
    allowScripts: { [`node-pty@${pty.version}`]: true },
  }
  const miniLock = {
    name: pkg.name,
    version: pkg.version,
    lockfileVersion: 3,
    requires: true,
    packages: {
      '': { name: pkg.name, version: pkg.version, dependencies: pkg.dependencies },
      'node_modules/node-pty': pty,
      'node_modules/node-addon-api': addon,
    },
  }
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify(pkg))
  fs.writeFileSync(path.join(directory, 'package-lock.json'), JSON.stringify(miniLock))
  run('npm', ['ci', '--omit=dev', '--include=optional', '--foreground-scripts', '--no-fund', '--no-audit'], directory)
  run(
    process.execPath,
    [
      '-e',
      "const p=require('node-pty'); const child=p.spawn('/bin/sh',['-c','exit 0']); const timeout=setTimeout(()=>process.exit(2),5000); child.onExit(({exitCode})=>{clearTimeout(timeout);process.exit(exitCode)})",
    ],
    directory,
  )

  const staging = path.join(directory, 'archive')
  const relative = 'node_modules/node-pty/build/Release'
  const nativeDir = path.join(staging, relative)
  fs.mkdirSync(nativeDir, { recursive: true })
  fs.copyFileSync(path.join(directory, relative, 'pty.node'), path.join(nativeDir, 'pty.node'))
  const helper = path.join(directory, relative, 'spawn-helper')
  if (fs.existsSync(helper)) {
    fs.copyFileSync(helper, path.join(nativeDir, 'spawn-helper'))
    fs.chmodSync(path.join(nativeDir, 'spawn-helper'), 0o755)
  }
  fs.copyFileSync(
    path.join(directory, 'node_modules/node-pty/LICENSE'),
    path.join(staging, 'node_modules/node-pty/LICENSE'),
  )
  const archive = path.join(
    out,
    `node-pty-${pty.version}-${process.platform}-${process.arch}-abi${process.versions.modules}.tar.gz`,
  )
  run('tar', ['-czf', archive, '-C', staging, '.'], directory)
  console.log(`Packaged ${archive}`)
} finally {
  fs.rmSync(directory, { recursive: true, force: true })
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} exited with ${result.status}`)
}
