import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dependencyFingerprint } from './release-format.mjs'
import { linuxBuildCompiler, nativeBuildEnv, portIsFree, readEnvFile, sha256, writeEnvFile } from './common.mjs'

test('Linux native builds respect CXX and fall back when default g++ rejects gnu++20', () => {
  assert.deepEqual(
    linuxBuildCompiler({ CXX: 'custom' }, () => assert.fail()),
    {},
  )
  assert.deepEqual(
    linuxBuildCompiler({}, (name) => name === 'g++'),
    {},
  )
  for (const compiler of ['g++-12', 'clang++']) {
    assert.deepEqual(
      linuxBuildCompiler({}, (name) => name === compiler),
      { CXX: compiler },
    )
  }
  assert.throws(() => linuxBuildCompiler({}, () => false), /-std=gnu\+\+20.*CXX/)
})

test('native builds reuse matching Unix Node headers and respect explicit node-gyp settings', (t) => {
  const prefix = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-node-'))
  t.after(() => fs.rmSync(prefix, { recursive: true, force: true }))
  const options = { platform: 'linux', execPath: path.join(prefix, 'bin', 'node'), env: {} }
  const include = path.join(prefix, 'include', 'node')
  fs.mkdirSync(include, { recursive: true })
  const parts = process.versions.node.split('.')
  const version = ['MAJOR', 'MINOR', 'PATCH'].map((part, i) => '#define NODE_' + part + '_VERSION ' + parts[i])
  fs.writeFileSync(path.join(include, 'node_version.h'), version.join('\n'))
  assert.deepEqual(nativeBuildEnv(options), {})
  for (const file of ['node.h', 'v8.h', 'common.gypi', 'config.gypi']) fs.writeFileSync(path.join(include, file), '')
  assert.deepEqual(nativeBuildEnv(options), { npm_package_config_node_gyp_nodedir: prefix })
  assert.deepEqual(nativeBuildEnv({ ...options, platform: 'win32' }), {})
  for (const key of ['NPM_CONFIG_NODEDIR', 'npm_package_config_node_gyp_nodedir']) {
    assert.deepEqual(nativeBuildEnv({ ...options, env: { [key]: 'custom' } }), {})
  }
  version[2] = '#define NODE_PATCH_VERSION 9999'
  fs.writeFileSync(path.join(include, 'node_version.h'), version.join('\n'))
  assert.deepEqual(nativeBuildEnv(options), {})
})

const root = fileURLToPath(new URL('../..', import.meta.url))
const manager = path.join(root, 'deploy', 'manager.mjs')

async function fixture(t, { mockStartup = false } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-manager-'))
  const assets = path.join(directory, 'assets')
  const target = path.join(directory, 'install')
  fs.mkdirSync(assets)
  const calls = path.join(directory, 'npm-calls')
  const npm = path.join(directory, 'npm-cli.js')
  fs.writeFileSync(
    npm,
    `const fs=require('node:fs'); const path=require('node:path');
if (process.argv[2]==='ci') {
  fs.appendFileSync(${JSON.stringify(calls)}, 'ci\\n')
  fs.mkdirSync('node_modules/node-pty',{recursive:true})
  fs.writeFileSync('node_modules/node-pty/index.js','module.exports={}')
  fs.mkdirSync('node_modules/@openai/codex',{recursive:true})
  fs.writeFileSync('node_modules/@openai/codex/package.json','{}')
  fs.mkdirSync('apps/server/node_modules/toml-eslint-parser',{recursive:true})
  fs.writeFileSync('apps/server/node_modules/toml-eslint-parser/index.js','module.exports={}')
  fs.mkdirSync('node_modules/@aiveos',{recursive:true})
  fs.symlinkSync(path.resolve('packages/protocol'), 'node_modules/@aiveos/protocol', process.platform === 'win32' ? 'junction' : 'dir')
}
`,
  )
  const bundle = path.join(directory, 'manager-bundle')
  fs.mkdirSync(path.join(bundle, 'lib'), { recursive: true })
  fs.copyFileSync(manager, path.join(bundle, 'manager.mjs'))
  for (const file of [
    'cliArchive.mjs',
    'cliPackages.mjs',
    'common.mjs',
    'npmInstall.mjs',
    'updateMemory.mjs',
    'dependencies.mjs',
    'httpDownload.mjs',
    'installConfig.mjs',
    'job.mjs',
    'manifest.mjs',
    'mirrors.mjs',
    'net.mjs',
    'pm2.mjs',
    'preparedCache.mjs',
    'releaseSwitch.mjs',
    'windows-process.mjs',
    'release-format.mjs',
    'startup-posix.mjs',
    'startup-windows.mjs',
  ])
    fs.copyFileSync(path.join(root, 'deploy', 'lib', file), path.join(bundle, 'lib', file))
  if (mockStartup) {
    for (const platform of ['Posix', 'Windows']) {
      fs.writeFileSync(
        path.join(bundle, 'lib', `startup-${platform.toLowerCase()}.mjs`),
        `import fs from 'node:fs'
import path from 'node:path'
export function register${platform}Startup({ target, name, node }) {
  fs.appendFileSync(path.join(target, 'registrations.jsonl'), JSON.stringify({ name, node }) + '\\n')
  return { mode: 'boot' }
}
`,
      )
    }
  }
  const archive = (source, file) => {
    assert.equal(spawnSync('tar', ['-czf', path.join(assets, file), '-C', source, '.']).status, 0)
    return file
  }
  const managerFile = archive(bundle, 'manager.tar.gz')
  let active
  let offline = false
  let feedRequests = 0
  const server = http.createServer((req, res) => {
    feedRequests++
    if (offline) {
      res.writeHead(503).end()
      return
    }
    const file = new URL(req.url, 'http://localhost').pathname.split('/').at(-1)
    if (file === 'manifest.json') {
      res.end(JSON.stringify(active))
    } else {
      const item = path.join(assets, file)
      if (!fs.existsSync(item)) {
        res.statusCode = 404
        res.end()
        return
      }
      fs.createReadStream(item).pipe(res)
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const source = `http://127.0.0.1:${server.address().port}/owner/repo`
  t.after(() => {
    server.close()
    fs.rmSync(directory, { recursive: true, force: true })
  })
  const entry = (file, tag) => ({
    file,
    url: `${source}/releases/download/${tag}/${file}`,
    sha256: sha256(path.join(assets, file)),
    bytes: fs.statSync(path.join(assets, file)).size,
  })
  function release(channel, commit, chunkBytes = 1024 * 1024) {
    const app = path.join(directory, commit)
    const tag = channel === 'stable' ? 'v1.0.0-1.0.0' : 'latest'
    const metadata = { format: 2, commit, dirty: false, serverVersion: '1.0.0', webVersion: '1.0.0' }
    for (const rel of ['apps/server/dist/distributed', 'apps/web/dist', 'packages/protocol']) {
      fs.mkdirSync(path.join(app, rel), { recursive: true })
    }
    for (const rel of ['', 'apps/server', 'apps/web', 'packages/protocol'])
      fs.writeFileSync(path.join(app, rel, 'package.json'), '{"name":"fixture","version":"1.0.0"}')
    const protocol = path.join(app, 'packages/protocol/src')
    fs.mkdirSync(protocol)
    fs.writeFileSync(path.join(protocol, 'fileUpload.mjs'), `export const FILE_UPLOAD_CHUNK_BYTES = ${chunkBytes}\n`)
    fs.writeFileSync(path.join(app, 'package-lock.json'), '{"packages":{}}')
    fs.writeFileSync(path.join(app, 'RELEASE.json'), JSON.stringify(metadata))
    fs.writeFileSync(
      path.join(app, 'apps/server/dist/version.json'),
      JSON.stringify({ commit, version: '1.0.0', dirty: false }),
    )
    for (const rel of [
      'apps/server/dist/distributed/hub.js',
      'apps/server/dist/distributed/runner.js',
      'apps/web/dist/index.html',
    ])
      fs.writeFileSync(path.join(app, rel), '')
    const file = archive(app, `app-${commit}.tar.gz`)
    active = {
      ...metadata,
      channel,
      tag,
      repository: 'owner/repo',
      generatedAt: new Date().toISOString(),
      nodeVersion: process.versions.node,
      dependencyFingerprint: dependencyFingerprint(app, process.versions.node),
      artifacts: { app: entry(file, tag), manager: entry(managerFile, tag) },
    }
    return active
  }
  function run(entry, args, environment = {}) {
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [entry, ...args], {
        env: { ...process.env, npm_execpath: npm, AIVEOS_UPDATE_ALLOW_HTTP_TEST: '1', ...environment },
        cwd: directory,
        windowsHide: true,
      })
      let output = ''
      child.stdout.on('data', (chunk) => {
        output += chunk
      })
      child.stderr.on('data', (chunk) => {
        output += chunk
      })
      child.on('close', (code) => resolve({ code, output }))
    })
  }
  return {
    directory,
    target,
    source,
    calls,
    release,
    run,
    setOffline(value) {
      offline = value
    },
    feedRequests: () => feedRequests,
  }
}

test('upgrade and startup require the existing installation account before changing files', async (t) => {
  const f = await fixture(t)
  f.release('latest', '111111111111')
  const stateDir = path.join(f.target, 'data', 'hub')
  fs.mkdirSync(stateDir, { recursive: true })
  const envFile = path.join(f.target, 'aiveos.env')
  writeEnvFile(envFile, {
    AIVEOS_ROLE: 'hub',
    AIVEOS_MANAGER: manager,
    AIVEOS_STATE_DIR: stateDir,
    AIVEOS_UPDATE_SOURCE: f.source,
  })
  const owner = fs.statSync(stateDir).uid
  const preload = path.join(f.directory, 'different-user.mjs')
  fs.writeFileSync(preload, `process.getuid = () => ${owner + 1}\n`)
  const environment = { NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` }
  const journal = path.join(f.target, 'transaction.json')
  fs.writeFileSync(journal, JSON.stringify({ old: { 'aiveos.env': null }, previous: null }))
  const before = fs.readdirSync(f.target)

  for (const args of [['install', '--role=hub', '--allow-root'], ['update'], ['startup']]) {
    const result = await f.run(manager, [...args, `--target=${f.target}`], environment)
    assert.notEqual(result.code, 0)
    assert.match(result.output, new RegExp(`original AiveOS installation account \\(UID ${owner}\\)`))
    assert.deepEqual(fs.readdirSync(f.target), before)
    assert.equal(readEnvFile(envFile).AIVEOS_ROLE, 'hub')
  }

  const check = await f.run(manager, ['check', `--target=${f.target}`, '--channel=latest'], environment)
  assert.equal(check.code, 0, check.output)
  assert.equal(JSON.parse(check.output).commit, '111111111111')
})

test('manager installs a compiled app once and reuses its dependency cache for same-version main builds', async (t) => {
  const f = await fixture(t)
  const first = f.release('stable', '111111111111')
  const install = await f.run(
    manager,
    [
      'install',
      '--role=hub',
      '--channel=stable',
      `--source=${f.source}`,
      `--target=${f.target}`,
      '--no-start',
      '--allow-root',
    ],
    { NO_PROXY: 'localhost,127.0.0.1,initial.internal', no_proxy: 'localhost,127.0.0.1,initial.internal' },
  )
  assert.equal(install.code, 0, install.output)
  assert.equal(fs.existsSync(path.join(f.target, 'manager', 'startup.cjs')), false)
  const readActive = () => JSON.parse(fs.readFileSync(path.join(f.target, 'active-release.json'), 'utf8'))
  const readEnv = () => readEnvFile(path.join(f.target, 'aiveos.env'))
  const before = readActive()
  assert.equal(before.commit, first.commit)
  assert.equal(readEnv().AIVEOS_UPDATE_CHANNEL, 'stable')
  assert.equal(readEnv().AIVEOS_WORKDIR, undefined)
  assert.equal(readEnv().NO_PROXY, readEnv().no_proxy)
  for (const exclusion of ['initial.internal', 'localhost', '127.0.0.1', '::1', '[::1]']) {
    assert.ok(readEnv().NO_PROXY.split(',').includes(exclusion))
  }
  const ports = (env) => [env.PORT, env.AIVEOS_RUNNER_PORT, env.CODEX_PORT, env.OPENCODE_PORT]
  const initialPorts = ports(readEnv())
  assert.equal(new Set(initialPorts).size, 4)
  assert.ok(initialPorts.every((port) => Number(port) >= 24770 && Number(port) <= 24999))
  const oldEnv = readEnv()
  // Emulate an installation with a saved workspace and older proxy settings.
  oldEnv.AIVEOS_WORKDIR = f.directory
  oldEnv.NO_PROXY = 'old.internal'
  oldEnv.no_proxy = 'old.internal'
  writeEnvFile(path.join(f.target, 'aiveos.env'), oldEnv)
  const stateDir = readEnv().AIVEOS_STATE_DIR
  const saved = path.join(stateDir, 'saved-data')
  fs.writeFileSync(saved, 'persistent')
  const launcher = path.join(f.target, 'manager', 'manager.mjs')
  const second = f.release('latest', '222222222222')
  const check = await f.run(launcher, ['check', `--target=${f.target}`, '--channel=latest'])
  assert.equal(check.code, 0, check.output)
  assert.equal(JSON.parse(check.output).commit, second.commit)
  const update = await f.run(launcher, ['update', `--target=${f.target}`, '--channel=latest', '--no-start', '--yes'], {
    NO_PROXY: 'localhost,127.0.0.1,new.internal',
    no_proxy: 'localhost,127.0.0.1,new.internal',
  })
  assert.equal(update.code, 0, update.output)
  assert.equal(readActive().commit, second.commit)
  assert.equal(readActive().previous, before.active)
  assert.equal(readEnv().AIVEOS_UPDATE_CHANNEL, 'latest')
  assert.equal(readEnv().AIVEOS_WORKDIR, f.directory)
  assert.deepEqual(ports(readEnv()), initialPorts)
  assert.equal(readEnv().NO_PROXY, readEnv().no_proxy)
  for (const exclusion of ['old.internal', 'new.internal', 'localhost', '127.0.0.1', '::1', '[::1]']) {
    assert.ok(readEnv().NO_PROXY.split(',').includes(exclusion))
  }
  assert.equal(JSON.parse(fs.readFileSync(path.join(stateDir, 'update-job.json'), 'utf8')).status, 'succeeded')
  assert.equal(fs.readFileSync(saved, 'utf8'), 'persistent')
  assert.equal(fs.readFileSync(f.calls, 'utf8'), 'ci\n')

  const chunkBytes = 512 * 1024
  const updatedProtocol = f.release('latest', '333333333333', chunkBytes)
  assert.equal(updatedProtocol.dependencyFingerprint, second.dependencyFingerprint)
  const refreshProtocol = await f.run(launcher, ['update', `--target=${f.target}`, '--no-start', '--yes'])
  assert.equal(refreshProtocol.code, 0, refreshProtocol.output)
  assert.equal(readActive().commit, updatedProtocol.commit)
  const runtimeModule = path.join(readActive().active, 'node_modules/@aiveos/protocol/src/fileUpload.mjs')
  assert.equal((await import(pathToFileURL(runtimeModule).href)).FILE_UPLOAD_CHUNK_BYTES, chunkBytes)
  assert.equal(fs.readFileSync(f.calls, 'utf8'), 'ci\nci\n')

  // A process may stop after replacing the config or active-release files but
  // before committing the transaction. Recover before starting another update.
  const files = ['aiveos.env', 'ecosystem.config.cjs', 'active-release.json', 'manager/current.json']
  const snapshot = Object.fromEntries(files.map((file) => [file, fs.readFileSync(path.join(f.target, file), 'utf8')]))
  const previous = readActive()
  const journal = path.join(f.target, 'transaction.json')
  fs.writeFileSync(journal, JSON.stringify({ old: snapshot, previous }))
  fs.writeFileSync(path.join(f.target, 'active-release.json'), JSON.stringify({ ...previous, commit: 'aaaaaaaaaaaa' }))
  fs.writeFileSync(
    path.join(f.target, 'aiveos.env'),
    snapshot['aiveos.env'].replace('UPDATE_CHANNEL=latest', 'UPDATE_CHANNEL=stable'),
  )
  const bad = f.release('latest', '444444444444')
  bad.artifacts.app.sha256 = crypto.randomBytes(32).toString('hex')
  const failure = await f.run(launcher, ['update', `--target=${f.target}`, '--no-start', '--yes'])
  assert.notEqual(failure.code, 0)
  assert.match(failure.output, /update_checksum_mismatch/)
  assert.equal(readActive().commit, updatedProtocol.commit)
  assert.equal(readEnv().AIVEOS_UPDATE_CHANNEL, 'latest')
  assert.equal(fs.existsSync(journal), false)
  assert.equal(JSON.parse(fs.readFileSync(path.join(stateDir, 'update-job.json'), 'utf8')).status, 'failed')
})

test('rerunning the installer registers startup for an existing Runner and the launcher starts only that instance', async (t) => {
  const f = await fixture(t, { mockStartup: true })
  const release = f.release('stable', '111111111111')
  const tokenFile = path.join(f.directory, 'token')
  fs.writeFileSync(tokenFile, `remote:${'x'.repeat(48)}`)
  const args = ['install', '--role=runner', `--source=${f.source}`, `--target=${f.target}`, '--yes']
  const install = await f.run(manager, [
    ...args,
    '--no-start',
    '--non-interactive',
    '--hub-url=https://hub.example.com',
    `--runner-token-file=${tokenFile}`,
  ])
  assert.equal(install.code, 0, install.output)

  const envFile = path.join(f.target, 'aiveos.env')
  const releaseFile = path.join(f.target, 'active-release.json')
  const env = readEnvFile(envFile)
  const active = { ...JSON.parse(fs.readFileSync(releaseFile, 'utf8')), manager: 'pm2' }
  fs.writeFileSync(releaseFile, JSON.stringify(active))
  env.PM2_HOME = path.join(f.directory, 'custom PM2 home')
  writeEnvFile(envFile, env)
  const health = http.createServer((_req, res) => {
    res.end(
      JSON.stringify({
        ok: true,
        runnerConnected: true,
        build: { version: release.serverVersion, commit: release.commit },
      }),
    )
  })
  await new Promise((resolve, reject) =>
    health.once('error', reject).listen(Number(env.AIVEOS_RUNNER_PORT), '127.0.0.1', resolve),
  )
  t.after(() => health.close())

  const calls = path.join(f.directory, 'pm2-calls.jsonl')
  const state = path.join(f.directory, 'pm2-state.json')
  const other = { name: 'another-app' }
  const current = {
    name: env.AIVEOS_PM2_NAME,
    pm2_env: { AIVEOS_INSTALL_DIR: f.target, pm_cwd: active.active, status: 'online' },
  }
  fs.mkdirSync(path.dirname(env.AIVEOS_PM2_BIN), { recursive: true })
  fs.writeFileSync(
    env.AIVEOS_PM2_BIN,
    `const fs = require('node:fs')
const [command, file, ...flags] = process.argv.slice(2)
const state = ${JSON.stringify(state)}
const apps = JSON.parse(fs.readFileSync(state, 'utf8'))
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify([process.env.PM2_HOME, command, file, ...flags]) + '\\n')
if (command === 'jlist') console.log(JSON.stringify(apps))
else if (command === 'start') {
  const [app] = require(file).apps
  fs.writeFileSync(state, JSON.stringify([...apps, {
    name: app.name,
    pm2_env: { env: app.env, pm_cwd: app.cwd, status: 'online' },
  }]))
} else process.exitCode = 1
`,
  )
  fs.writeFileSync(state, JSON.stringify([other, current]))
  const managerEntry = path.join(f.target, 'manager', 'manager.mjs')
  const registration = await f.run(managerEntry, args)
  assert.equal(registration.code, 0, registration.output)
  assert.match(registration.output, /Automatic start registered for system boot/)
  const registered = JSON.parse(fs.readFileSync(path.join(f.target, 'registrations.jsonl'), 'utf8'))
  assert.deepEqual(registered, { name: env.AIVEOS_PM2_NAME, node: process.execPath })
  const startup = path.join(f.target, 'manager', 'startup.cjs')
  assert.ok(fs.existsSync(startup))

  // Boot from a cold PM2 daemon while the server health endpoint is offline.
  await new Promise((resolve) => health.close(resolve))
  fs.writeFileSync(state, JSON.stringify([other]))
  fs.writeFileSync(calls, '')
  const startupLog = () => fs.readFileSync(path.join(f.target, 'data', 'logs', 'startup.log'), 'utf8')
  const boot = await f.run(startup, [], { PM2_HOME: path.join(f.directory, 'ignored PM2 home') })
  assert.equal(boot.code, 0, startupLog())
  const login = await f.run(startup, [])
  assert.equal(login.code, 0, startupLog())
  assert.match(startupLog(), /already running/)
  const commands = fs.readFileSync(calls, 'utf8').trim().split('\n').map(JSON.parse)
  assert.ok(commands.every(([home]) => home === env.PM2_HOME))
  assert.deepEqual(
    commands.map(([, command]) => command),
    ['jlist', 'start', 'jlist', 'jlist'],
  )
  assert.deepEqual(commands[1].slice(2), [path.join(f.target, 'ecosystem.config.cjs'), '--update-env'])
  assert.deepEqual(
    JSON.parse(fs.readFileSync(state, 'utf8')).map((app) => app.name),
    [other.name, current.name],
  )
})

test('hosted Runner pairs once and keeps its identity through an update', async (t) => {
  const f = await fixture(t)
  const id = crypto.randomUUID()
  const code = crypto.randomBytes(32).toString('hex')
  let requests = 0
  let pairing
  const hosted = http.createServer(async (req, res) => {
    assert.equal(req.url, '/api/hosted/pair')
    requests++
    const chunks = []
    for await (const part of req) chunks.push(part)
    pairing = JSON.parse(Buffer.concat(chunks).toString())
    res.end('{}')
  })
  await new Promise((resolve) => hosted.listen(0, '127.0.0.1', resolve))
  t.after(() => hosted.close())
  const origin = `http://127.0.0.1:${hosted.address().port}`
  const tokenFile = path.join(f.directory, 'pairing-code')
  fs.writeFileSync(tokenFile, `${id}:${code}`)
  f.release('stable', '111111111111')
  const install = await f.run(manager, [
    'install',
    '--role=runner',
    '--channel=stable',
    `--source=${f.source}`,
    `--target=${f.target}`,
    `--hosted-url=${origin}`,
    `--runner-token-file=${tokenFile}`,
    '--no-start',
    '--yes',
  ])
  assert.equal(install.code, 0, install.output)
  assert.equal(pairing.id, id)
  assert.ok(pairing.code === code)
  const env = readEnvFile(path.join(f.target, 'aiveos.env'))
  const local = JSON.parse(fs.readFileSync(env.AIVEOS_HOSTED_PAIRING_FILE, 'utf8'))
  assert.ok(local.secret === pairing.secret)
  assert.equal(local.endpoint, origin)
  assert.equal(env.AIVEOS_HUB_URL, undefined)
  f.release('latest', '222222222222')
  const upgrade = await f.run(path.join(f.target, 'manager', 'manager.mjs'), [
    'update',
    `--target=${f.target}`,
    '--channel=latest',
    '--no-start',
    '--yes',
  ])
  assert.equal(upgrade.code, 0, upgrade.output)
  assert.equal(requests, 1)
  assert.ok(JSON.parse(fs.readFileSync(env.AIVEOS_HOSTED_PAIRING_FILE, 'utf8')).secret === local.secret)
})

test('runner prepares a new release and applies the confirmed update without access to the release source', async (t) => {
  const f = await fixture(t)
  const installed = f.release('stable', '111111111111')
  const token = 'x'.repeat(48)
  const credential = path.join(f.directory, 'token')
  const workspace = path.join(f.directory, 'my projects')
  fs.writeFileSync(credential, `remote:${token}`)
  fs.mkdirSync(workspace)
  const result = await f.run(manager, [
    'install',
    '--role=runner',
    `--source=${f.source}`,
    `--target=${f.target}`,
    '--no-start',
    '--hub-url=https://hub.example.com:3000',
    `--runner-token-file=${credential}`,
    '--workspace=my projects',
    '--non-interactive',
  ])
  assert.equal(result.code, 0, result.output)
  const env = readEnvFile(path.join(f.target, 'aiveos.env'))
  assert.equal(env.AIVEOS_HUB_URL, 'wss://hub.example.com:3000')
  assert.equal(env.AIVEOS_RUNNER_ID, 'remote')
  assert.equal(env.AIVEOS_RUNNER_TOKEN, token)
  assert.equal(env.AIVEOS_WORKDIR, workspace)
  assert.ok(
    [env.AIVEOS_RUNNER_PORT, env.CODEX_PORT, env.OPENCODE_PORT].every(
      (port) => Number(port) >= 24770 && Number(port) <= 24999,
    ),
  )
  assert.equal(new Set([env.AIVEOS_RUNNER_PORT, env.CODEX_PORT, env.OPENCODE_PORT]).size, 3)
  const stateDir = env.AIVEOS_STATE_DIR
  const jobFile = path.join(stateDir, 'update-job.json')
  const logFile = path.join(stateDir, 'update-job.log')
  const requestFile = path.join(stateDir, 'update-request.json')
  const entry = path.join(f.target, 'manager', 'manager.mjs')
  const prepareArgs = (sha256) => [
    'prepare',
    `--target=${f.target}`,
    '--channel=latest',
    `--sha256=${sha256}`,
    '--no-start',
  ]
  const liveFiles = ['aiveos.env', 'ecosystem.config.cjs', 'active-release.json', 'manager/current.json']
  const readLiveFiles = () => liveFiles.map((name) => fs.readFileSync(path.join(f.target, name), 'utf8'))
  const before = readLiveFiles()
  const receipt = path.join(stateDir, 'update-prepared-latest.json')
  const obsolete = f.release('latest', '333333333333')
  const preparedEarlier = await f.run(entry, prepareArgs(obsolete.artifacts.app.sha256))
  assert.equal(preparedEarlier.code, 0, preparedEarlier.output)
  const obsoleteDir = path.join(f.target, 'releases', JSON.parse(fs.readFileSync(receipt, 'utf8')).directory)
  assert.equal(fs.existsSync(obsoleteDir), true)

  const release = f.release('latest', '222222222222', 512 * 1024)
  const { serverVersion, webVersion, commit, channel, tag } = release
  const { file, sha256, bytes } = release.artifacts.app
  const target = { serverVersion, webVersion, commit, channel, tag, file, sha256, bytes }
  const current = { serverVersion, webVersion, commit: installed.commit, channel: 'stable', dirty: false }
  const beforeRetry = fs.readFileSync(receipt, 'utf8')
  f.setOffline(true)
  const failed = await f.run(entry, prepareArgs(sha256))
  assert.notEqual(failed.code, 0, failed.output)
  assert.equal(fs.readFileSync(receipt, 'utf8'), beforeRetry)
  f.setOffline(false)
  const prepared = await f.run(entry, prepareArgs(sha256))
  assert.equal(prepared.code, 0, prepared.output)
  assert.equal(fs.existsSync(obsoleteDir), false)
  assert.equal(fs.existsSync(jobFile), false)
  assert.deepEqual(readLiveFiles(), before)
  assert.equal(fs.readFileSync(f.calls, 'utf8'), 'ci\nci\n')
  f.setOffline(true)
  const requestsBeforeConfirmation = f.feedRequests()
  const id = crypto.randomUUID()
  const now = Date.now()
  fs.writeFileSync(
    jobFile,
    JSON.stringify({
      format: 1,
      id,
      scope: 'runner',
      role: 'runner',
      status: 'queued',
      phase: 'queued',
      target,
      current,
      startedAt: now,
      updatedAt: now,
      workerPid: null,
      error: null,
      finishedAt: null,
    }),
  )
  fs.writeFileSync(
    requestFile,
    JSON.stringify({
      format: 2,
      id,
      role: 'runner',
      channel,
      prepared: true,
      installDir: f.target,
      stateDir,
      jobFile,
      logFile,
      target,
      current,
    }),
  )
  const update = await f.run(entry, ['update', `--target=${f.target}`, `--request-file=${requestFile}`, '--no-start'])
  assert.equal(update.code, 0, update.output)
  assert.equal(f.feedRequests(), requestsBeforeConfirmation)
  assert.equal(fs.existsSync(requestFile), false)
  const job = JSON.parse(fs.readFileSync(jobFile, 'utf8'))
  assert.equal(job.id, id)
  assert.equal(job.status, 'succeeded')
  const active = JSON.parse(fs.readFileSync(path.join(f.target, 'active-release.json'), 'utf8'))
  assert.equal(active.commit, commit)
  assert.equal(fs.existsSync(active.previous), true)
  assert.equal(JSON.parse(fs.readFileSync(path.join(active.active, '.ready.json'), 'utf8')).preparedOnly, undefined)
  const updatedEnv = readEnvFile(path.join(f.target, 'aiveos.env'))
  assert.equal(updatedEnv.AIVEOS_RUNNER_TOKEN, token)
  assert.equal(updatedEnv.AIVEOS_WORKDIR, workspace)
  assert.equal(fs.readFileSync(f.calls, 'utf8'), 'ci\nci\n')
})

test('fresh installs choose available uncommon ports and reject invalid explicit ports before npm', async (t) => {
  const f = await fixture(t)
  f.release('stable', '111111111111')
  const busyPort = 24770
  if (await portIsFree(busyPort)) {
    const busy = net.createServer()
    await new Promise((resolve, reject) => busy.once('error', reject).listen(busyPort, '127.0.0.1', resolve))
    t.after(() => busy.close())
  }
  const ephemeral = net.createServer()
  await new Promise((resolve, reject) => ephemeral.once('error', reject).listen(0, '127.0.0.1', resolve))
  const explicitPort = ephemeral.address().port
  await new Promise((resolve) => ephemeral.close(resolve))
  const args = ['install', '--role=hub', `--source=${f.source}`, `--target=${f.target}`, '--no-start', '--allow-root']
  for (const [extra, expected] of [
    [[`--port=${busyPort}`], /already in use or unavailable/],
    [[`--port=${explicitPort}`, `--runner-port=${explicitPort}`], /ports must be different/],
    [['--port=2.5e4'], /must be an integer port/],
    [['--runner-port=3000'], /reserved for the Hub/],
    [['--opencode-port=8788'], /reserved for the single-process deployment/],
  ]) {
    const failed = await f.run(manager, [...args, ...extra])
    assert.notEqual(failed.code, 0)
    assert.match(failed.output, expected)
    assert.equal(fs.existsSync(f.calls), false)
  }
  const install = await f.run(manager, args)
  assert.equal(install.code, 0, install.output)
  const env = readEnvFile(path.join(f.target, 'aiveos.env'))
  const selected = [env.PORT, env.AIVEOS_RUNNER_PORT, env.CODEX_PORT, env.OPENCODE_PORT].map(Number)
  assert.ok(!selected.includes(busyPort))
  assert.equal(new Set(selected).size, 4)
  assert.ok(selected.every((port) => port >= 24770 && port <= 24999))
})

test('local health probes bypass a configured HTTP proxy', async (t) => {
  let proxied = 0
  const proxy = http.createServer((_req, res) => {
    proxied++
    res.writeHead(502).end()
  })
  const health = http.createServer((_req, res) => res.end(JSON.stringify({ mode: 'hub', defaultRunnerOnline: true })))
  for (const server of [proxy, health]) {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    t.after(() => server.close())
  }
  const url = `http://127.0.0.1:${proxy.address().port}`
  const healthUrl = `http://127.0.0.1:${health.address().port}/api/hub`
  const code = `import {requestLoopback} from ${JSON.stringify(pathToFileURL(path.join(root, 'deploy/lib/common.mjs')).href)}; console.log(JSON.stringify(await requestLoopback(${JSON.stringify(healthUrl)})))`
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], {
    env: {
      ...process.env,
      NODE_USE_ENV_PROXY: '1',
      HTTP_PROXY: url,
      http_proxy: url,
      HTTPS_PROXY: url,
      https_proxy: url,
      NO_PROXY: '',
      no_proxy: '',
    },
    windowsHide: true,
  })
  let output = ''
  let stderr = ''
  child.stdout.on('data', (chunk) => {
    output += chunk
  })
  child.stderr.on('data', (chunk) => {
    stderr += chunk
  })
  const exit = await new Promise((resolve) => child.on('close', resolve))
  assert.equal(exit, 0, output + stderr)
  assert.equal(proxied, 0)
  assert.equal(JSON.parse(JSON.parse(output).body).defaultRunnerOnline, true)
})

test('manager races mirrors, crosses over on download failure, verifies signatures, and falls back npm registry', async (t) => {
  const f = await fixture(t)
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
  const pubBase64 = publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
  const rel = f.release('stable', '555555555555')
  const manifestRaw = Buffer.from(JSON.stringify(rel))
  const signature = `${crypto.sign(null, manifestRaw, privateKey).toString('base64')}\n`

  // Create a mock Gitee mirror server (serving v5 API + signed manifest + archives).
  const mirrorHits = []
  const mirrorServer = http.createServer((req, res) => {
    mirrorHits.push(req.url)
    if (req.url.startsWith('/api/v5/repos/owner/repo/releases')) {
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify([
          { tag_name: 'latest', prerelease: true, created_at: '2026-12-27T12:00:00Z' },
          { tag_name: rel.tag, prerelease: false, created_at: '2026-12-26T12:00:00Z' },
        ]),
      )
      return
    }
    const file = new URL(req.url, 'http://localhost').pathname.split('/').at(-1)
    if (file === 'manifest.json') {
      res.end(manifestRaw)
      return
    }
    if (file === 'manifest.sig') {
      res.end(signature)
      return
    }
    const asset = path.join(f.directory, 'assets', file)
    if (fs.existsSync(asset)) {
      fs.createReadStream(asset).pipe(res)
      return
    }
    res.writeHead(404).end()
  })
  await new Promise((resolve) => mirrorServer.listen(0, '127.0.0.1', resolve))
  t.after(() => mirrorServer.close())
  const giteeMirror = `gitee+http://127.0.0.1:${mirrorServer.address().port}/owner/repo`

  // Create a mock npm-cli that fails without --registry=https://registry.npmmirror.com and succeeds with it.
  const npmCalls = path.join(f.directory, 'npm-fallback-calls.log')
  const fallbackNpmDir = path.join(f.directory, 'fallback-npm')
  fs.mkdirSync(fallbackNpmDir, { recursive: true })
  const fallbackNpm = path.join(fallbackNpmDir, 'npm-cli.js')
  fs.writeFileSync(
    fallbackNpm,
    `const fs=require('node:fs'); const path=require('node:path');
fs.appendFileSync(${JSON.stringify(npmCalls)}, process.argv.slice(2).join(' ') + '\\n')
if (process.argv[2]==='ci') {
  if (!process.argv.some(arg => arg === '--registry=https://registry.npmmirror.com')) process.exit(1)
  fs.mkdirSync('node_modules/node-pty',{recursive:true})
  fs.writeFileSync('node_modules/node-pty/index.js','module.exports={}')
  fs.mkdirSync('node_modules/@openai/codex',{recursive:true})
  fs.writeFileSync('node_modules/@openai/codex/package.json','{}')
  fs.mkdirSync('apps/server/node_modules/toml-eslint-parser',{recursive:true})
  fs.writeFileSync('apps/server/node_modules/toml-eslint-parser/index.js','module.exports={}')
  fs.mkdirSync('node_modules/@aiveos',{recursive:true})
  fs.symlinkSync(path.resolve('packages/protocol'), 'node_modules/@aiveos/protocol', process.platform === 'win32' ? 'junction' : 'dir')
}
`,
  )

  // Primary source is completely offline (503) — install must succeed seamlessly via the Gitee mirror + npmmirror fallback.
  f.setOffline(true)
  const install = await f.run(
    manager,
    [
      'install',
      '--role=hub',
      '--channel=stable',
      `--source=${f.source}`,
      `--mirrors=${giteeMirror}`,
      `--public-key=${pubBase64}`,
      `--target=${f.target}`,
      '--no-start',
      '--allow-root',
    ],
    { npm_execpath: fallbackNpm, AIVEOS_HEDGE_DELAY_MS: '50' },
  )
  assert.equal(install.code, 0, install.output)
  assert.ok(mirrorHits.some((u) => u.startsWith('/api/v5/repos/owner/repo/releases')))
  assert.ok(mirrorHits.some((u) => u.endsWith('/manifest.sig')))
  assert.ok(mirrorHits.some((u) => u.endsWith(`/${rel.artifacts.app.file}`)))
  const env = readEnvFile(path.join(f.target, 'aiveos.env'))
  assert.equal(env.AIVEOS_UPDATE_MIRRORS, giteeMirror)
  const npmLog = fs.readFileSync(npmCalls, 'utf8').trim().split('\n')
  assert.equal(npmLog.length, 2)
  assert.ok(npmLog[1].includes('--registry=https://registry.npmmirror.com'))

  // Health state should remember both the working mirror and the working npm fallback registry.
  const health = JSON.parse(fs.readFileSync(path.join(env.AIVEOS_STATE_DIR, 'update-mirror-health.json'), 'utf8'))
  assert.equal(health.npm.preferred, 'https://registry.npmmirror.com')
  assert.equal(health.mirrors[giteeMirror.replace(/^gitee\+/, '')].consecutiveFailures, 0)
})
