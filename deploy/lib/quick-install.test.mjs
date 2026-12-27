import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { readJson, sha256 } from './common.mjs'

const DEPLOY = fileURLToPath(new URL('..', import.meta.url))
const windows = process.platform === 'win32'

// Exercise the real installation and update scripts without installing npm
// dependencies, changing the system toolchain or starting production services.
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-quick-install-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const workspace = path.join(root, 'my projects')
  const dataHome = path.join(root, 'user data')
  const globalRoot = path.join(root, 'global modules')
  const userHome = path.join(root, 'home')
  for (const dir of [workspace, dataHome, userHome, path.join(globalRoot, 'pm2', 'bin')]) {
    fs.mkdirSync(dir, { recursive: true })
  }
  fs.writeFileSync(
    path.join(globalRoot, 'pm2', 'bin', 'pm2'),
    `
const fs = require('node:fs')
if (process.argv[2] === 'jlist') {
  if (process.env.AIVEOS_TEST_PM2_VERSION_MISMATCH && !process.argv.includes('--silent')) {
    console.log('>>>> In-memory PM2 is out-of-date, do:')
    console.log('In memory PM2 version: 7.0.4')
    console.log('Local PM2 version: 6.0.14')
  }
  console.log(fs.readFileSync(process.env.AIVEOS_TEST_APPS, 'utf8'))
}
else if (process.argv[2] === 'start') {
  const keys = ['name', 'cwd', 'pm_exec_path', 'pm_id', 'NODE_APP_INSTANCE', 'AIVEOS_ROLE', 'AIVEOS_NO_AUTH', 'AIVEOS_RUNNER_TOKEN', 'PORT', 'PM2_HOME', 'HTTPS_PROXY']
  console.log(JSON.stringify(Object.fromEntries(keys.map(key => [key, process.env[key]]))))
}
else console.log('test-pm2')
`,
  )
  const appsFile = path.join(root, 'pm2-apps.json')
  fs.writeFileSync(appsFile, '[]')
  const npm = path.join(root, 'npm-cli.js')
  fs.writeFileSync(
    npm,
    `
const fs = require('node:fs')
const path = require('node:path')
const args = process.argv.slice(2)
function write(file, body = '') {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, body)
}
if (args[0] === 'root') console.log(process.env.AIVEOS_TEST_GLOBAL)
else if (args[0] === 'ci') {
  write('node_modules/node-pty/index.cjs', 'module.exports = {}')
  write('node_modules/node-pty/package.json', '{"main":"index.cjs"}')
  write('node_modules/@openai/codex/package.json', '{}')
} else if (args[0] === 'run' && args[1] === 'build') {
  write('apps/server/dist/distributed/hub.js')
  write('apps/server/dist/distributed/runner.js')
  write('apps/web/dist/index.html')
} else process.exit(1)
`,
  )
  const env = {
    ...process.env,
    HOME: userHome,
    USERPROFILE: userHome,
    XDG_DATA_HOME: dataHome,
    LOCALAPPDATA: dataHome,
    PM2_HOME: path.join(root, 'pm2'),
    npm_execpath: npm,
    AIVEOS_TEST_GLOBAL: globalRoot,
    AIVEOS_TEST_APPS: appsFile,
    NO_PROXY: '127.0.0.1,localhost',
  }
  for (const key of ['AIVEOS_INSTALL_DIR', 'AIVEOS_PM2_NAME', 'NODE_APP_INSTANCE', 'pm_id']) delete env[key]

  return { root, workspace, env, appsFile }
}

function assertSuccess(result) {
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
}

test('PM2 launch drops inherited application metadata before starting another deployment', (t) => {
  const f = fixture(t)
  const env = {
    ...f.env,
    name: 'previous-runner',
    cwd: f.workspace,
    pm_exec_path: path.join(f.workspace, 'old-runner.js'),
    pm_id: '0',
    NODE_APP_INSTANCE: '0',
    AIVEOS_ROLE: 'runner',
    AIVEOS_NO_AUTH: 'true',
    AIVEOS_RUNNER_TOKEN: 'test-secret',
    PORT: '5901',
    HTTPS_PROXY: 'http://localhost:8080',
  }
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { runPm2 } from ${JSON.stringify(new URL('./common.mjs', import.meta.url).href)}
    process.stdout.write(runPm2(['start', 'ecosystem.config.cjs'], { capture: true }).stdout)
  `,
    ],
    { env, encoding: 'utf8', windowsHide: true },
  )
  assertSuccess(result)
  assert.deepEqual(JSON.parse(result.stdout), { PM2_HOME: f.env.PM2_HOME, HTTPS_PROXY: env.HTTPS_PROXY })
})

test('PM2 start refuses a process pointing to another release directory', (t) => {
  const f = fixture(t)
  fs.writeFileSync(f.appsFile, JSON.stringify([{ name: 'aiveos', pm2_env: { pm_cwd: f.workspace } }]))
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { pm2Start } from ${JSON.stringify(new URL('./common.mjs', import.meta.url).href)}
    pm2Start({ ecosystemFile: 'ecosystem.config.cjs', cwd: process.cwd(), name: 'aiveos', releaseDir: 'new-release' })
  `,
    ],
    { env: f.env, cwd: f.workspace, encoding: 'utf8', windowsHide: true },
  )
  assert.equal(result.status, 1)
  assert.match(result.stderr, /expected release directory/)
})

test('PM2 start verifies the correct release when the daemon version differs', (t) => {
  const f = fixture(t)
  fs.writeFileSync(f.appsFile, JSON.stringify([{ name: 'aiveos', pm2_env: { pm_cwd: f.workspace } }]))
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { pm2Start } from ${JSON.stringify(new URL('./common.mjs', import.meta.url).href)}
    pm2Start({ ecosystemFile: 'ecosystem.config.cjs', cwd: process.cwd(), name: 'aiveos', releaseDir: process.cwd() })
  `,
    ],
    {
      env: { ...f.env, AIVEOS_TEST_PM2_VERSION_MISMATCH: '1' },
      cwd: f.workspace,
      encoding: 'utf8',
      windowsHide: true,
    },
  )
  assertSuccess(result)
})

function runTerminal(command, args, options, exchanges) {
  // Run the PTY driver in its own process: on Windows the native console
  // handles can outlive the shell, even after node-pty has emitted onExit.
  const driver = `
const pty = require('node-pty')
const { command, args, options, exchanges } = JSON.parse(require('node:fs').readFileSync(0, 'utf8'))
const terminal = pty.spawn(command, args, { ...options, cols: 110, rows: 30, useConptyDll: true })
let output = ''
let next = 0
const timer = setTimeout(() => {
  terminal.kill()
  console.error('Installer timed out: ' + output.slice(-6000))
  process.exit(1)
}, 45000)
terminal.onData(data => {
  output += data
  if (next < exchanges.length && output.includes(exchanges[next][0])) {
    terminal.write(exchanges[next][1] + '\\r')
    next++
  }
})
terminal.onExit(({ exitCode }) => {
  clearTimeout(timer)
  process.stdout.write(JSON.stringify({ exitCode, output, next }), () => process.exit(0))
})
`
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', driver], { cwd: path.dirname(DEPLOY), windowsHide: true })
    let output = ''
    let error = ''
    child.stdout.on('data', (data) => {
      output += data
    })
    child.stderr.on('data', (data) => {
      error += data
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) reject(new Error(error.slice(-6000)))
      else resolve(JSON.parse(output))
    })
    child.stdin.end(JSON.stringify({ command, args, options, exchanges }))
  })
}

async function verifyBootstrap(t, { role = 'runner', installNode = false } = {}) {
  const f = fixture(t)
  const source = path.join(f.root, 'manager')
  fs.mkdirSync(source)
  const resultFile = path.join(f.root, 'bootstrap-result.json')
  fs.writeFileSync(
    path.join(source, 'manager.mjs'),
    `import fs from 'node:fs'
import readline from 'node:readline/promises'
const input = readline.createInterface({input: process.stdin, output: process.stdout})
const answer = await input.question('Manager prompt: ')
input.close()
fs.writeFileSync(process.env.AIVEOS_BOOTSTRAP_RESULT, JSON.stringify({args: process.argv.slice(2), answer, tty: process.stdin.isTTY}))
`,
  )
  const archive = path.join(f.root, 'manager.tar.gz')
  assert.equal(spawnSync('tar', ['-czf', archive, '-C', source, '.']).status, 0)
  let nodeDistribution
  if (installNode) {
    const arch = ['arm64', 'aarch64'].includes(os.machine().toLowerCase()) ? 'arm64' : 'x64'
    const dist = `node-${process.version}-win-${arch}`
    const runtime = path.join(f.root, dist)
    fs.mkdirSync(runtime)
    fs.copyFileSync(process.execPath, path.join(runtime, 'node.exe'))
    const archiveName = `${dist}.zip`
    const nodeArchive = path.join(f.root, archiveName)
    assertSuccess(spawnSync('tar', ['-caf', nodeArchive, '-C', f.root, dist], { encoding: 'utf8', windowsHide: true }))
    nodeDistribution = {
      archiveName,
      nodeArchive,
      checksum: sha256(nodeArchive),
      installed: path.join(f.env.LOCALAPPDATA, 'aiveos', 'runtime', dist, 'node.exe'),
    }
  }
  const extension = windows ? 'ps1' : 'sh'
  const installer = fs.readFileSync(path.join(DEPLOY, `bootstrap.${extension}`), 'utf8').replace(/\r\n/g, '\n')
  const downloads = []
  const server = http.createServer((req, res) => {
    downloads.push(req.url)
    if (req.url === '/manager.tar.gz') res.end(fs.readFileSync(archive))
    else if (nodeDistribution && req.url === `/node-dist/${process.version}/SHASUMS256.txt`) {
      res.end(`${nodeDistribution.checksum}  ${nodeDistribution.archiveName}\n`)
    } else if (nodeDistribution && req.url === `/node-dist/${process.version}/${nodeDistribution.archiveName}`) {
      res.end(fs.readFileSync(nodeDistribution.nodeArchive))
    } else {
      const values = {
        ROLE: role,
        CHANNEL: 'latest',
        REPOSITORY: 'test/aiveos',
        MANIFEST_URL: `http://127.0.0.1:${server.address().port}/releases/download/latest/manifest.json`,
        MANAGER_URL: `http://127.0.0.1:${server.address().port}/manager.tar.gz`,
        MANAGER_SHA256: sha256(archive),
        MIRROR_URLS: '',
        MANIFEST_PUBLIC_KEY: 'test-key',
        NODE_VERSION: process.version,
      }
      const template = installNode
        ? installer.replace('https://nodejs.org/dist/', `http://127.0.0.1:${server.address().port}/node-dist/`)
        : installer
      res.end(template.replace(/@([A-Z0-9_]+)@/g, (_, key) => `'${values[key]}'`))
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const url = `http://127.0.0.1:${server.address().port}/${role}-install.${extension}`
  const command = windows ? 'powershell.exe' : '/bin/sh'
  const setup = installNode
    ? [
        "$ErrorActionPreference = 'Stop'",
        'Import-Module PSReadLine -RequiredVersion 2.0.0 -ErrorAction Stop',
        '$env:Path = Join-Path $env:SystemRoot System32',
        "if (Get-Command node.exe -ErrorAction SilentlyContinue) { throw 'Expected Node.js to be absent from PATH' }",
      ]
    : []
  const invoke = `& ([scriptblock]::Create([Text.Encoding]::UTF8.GetString((Invoke-WebRequest -UseBasicParsing -Uri '${url}').RawContentStream.ToArray()))) '--no-start'`
  const args = windows
    ? ['-NoProfile', '-Command', [...setup, invoke].join('; ')]
    : ['-c', `curl -LsSf '${url}' | sh -s -- --no-start`]
  const options = { cwd: f.workspace, env: { ...f.env, AIVEOS_BOOTSTRAP_RESULT: resultFile } }
  const result = await runTerminal(command, args, options, [['Manager prompt:', 'ready']])
  assert.equal(result.exitCode, 0, result.output)
  assert.equal(result.next, 1)
  const base = `http://127.0.0.1:${server.address().port}`
  assert.deepEqual(readJson(resultFile), {
    args: [
      'install',
      '--no-start',
      `--role=${role}`,
      '--channel=latest',
      `--source=${base}`,
      `--manifest-url=${base}/releases/download/latest/manifest.json`,
      '--public-key=test-key',
    ],
    answer: 'ready',
    tty: true,
  })
  if (nodeDistribution) {
    assert.ok(downloads.includes(`/node-dist/${process.version}/${nodeDistribution.archiveName}`))
    assert.ok(fs.existsSync(nodeDistribution.installed))
  }
}

test(
  'one-line bootstrap verifies the independent manager and forwards the role, channel and terminal',
  {
    timeout: 60_000,
  },
  async (t) => verifyBootstrap(t),
)

test('Windows PowerShell installs Node.js with PSReadLine 2.0.0 loaded', {
  skip: !windows,
  timeout: 60_000,
}, async (t) => {
  const installed = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      "if (Get-Module -ListAvailable -Name PSReadLine | Where-Object { $_.Version.ToString() -eq '2.0.0' }) { exit 0 }; exit 1",
    ],
    { encoding: 'utf8', windowsHide: true },
  )
  if (installed.status === 1 && !installed.stderr) return t.skip('PSReadLine 2.0.0 is unavailable')
  assertSuccess(installed)
  await verifyBootstrap(t, { role: 'hub', installNode: true })
})
