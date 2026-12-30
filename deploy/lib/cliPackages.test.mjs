import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { installCliPackages } from './cliArchive.mjs'
import { cliPackages, smallerLock, verifyBinary, verifyCliPackages } from './cliPackages.mjs'
import { prepareDependencies } from './dependencies.mjs'
import { extractArchive } from './manifest.mjs'
import { readMirrorHealth } from './mirrors.mjs'
import { MiB } from './updateMemory.mjs'

function runtimeLock() {
  const lock = JSON.parse(fs.readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8'))
  for (const key of Object.keys(lock.packages)) {
    if (/^node_modules\/@openai\/codex(?:-|$)/.test(key)) delete lock.packages[key].dev
  }
  return lock
}

test('the runtime lock decides the binary variants and preserves unrelated optional packages', () => {
  const lock = runtimeLock()
  for (const [platform, arch, libc, count] of [
    ['linux', 'x64', 'glibc', 6],
    ['linux', 'x64', 'musl', 6],
    ['linux', 'arm64', 'musl', 4],
    ['win32', 'x64', undefined, 4],
    ['win32', 'arm64', undefined, 3],
    ['darwin', 'x64', undefined, 4],
    ['darwin', 'arm64', undefined, 3],
  ]) {
    const items = cliPackages(lock, { platform, arch, libc })
    assert.equal(items.length, count)
    const codex = items.find((item) => item.parent === '@openai/codex')
    assert.equal(codex.entry.name, '@openai/codex')
    assert.ok(codex.binary.endsWith(platform === 'win32' ? '/codex.exe' : '/codex'))
    if (libc) assert.deepEqual(items.find((item) => item.name.includes('claude')).entry.libc, [libc])
    const ci = smallerLock(lock, items)
    assert.equal(Object.keys(lock.packages).length - Object.keys(ci.packages).length, count)
    for (const { name, key, parent } of items) {
      assert.ok(lock.packages[key])
      assert.equal(ci.packages[key], undefined)
      assert.equal(ci.packages[`node_modules/${parent}`].optionalDependencies[name], undefined)
    }
  }
})

test('refuses missing lock entries, weak integrity and optional packages with scripts or dependencies', () => {
  const lock = runtimeLock()
  const packages = cliPackages(lock)
  const item = packages[0]
  for (const extra of [
    { integrity: 'sha1-x' },
    { hasInstallScript: true },
    { dependencies: { other: '*' } },
    { optional: false },
  ]) {
    assert.throws(() => smallerLock(lock, [{ ...item, entry: { ...item.entry, ...extra } }]), /Unsupported/)
  }
  delete lock.packages[item.key]
  assert.throws(() => cliPackages(lock), /Missing/)
})

function temp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-cli-test-'))
  t.after(() => fs.rmSync(root, { force: true, recursive: true }))
  return root
}

function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, data, { mode: 0o755 })
}

function archive(root) {
  const item = cliPackages(runtimeLock()).find((entry) => entry.parent === '@openai/codex')
  write(path.join(root, 'package/package.json'), JSON.stringify({ name: item.entry.name, version: item.entry.version }))
  write(path.join(root, 'package', item.binary), crypto.randomBytes(512 * 1024))
  const payload = execFileSync('tar', ['-czf', '-', '-C', root, 'package'], { windowsHide: true, timeout: 10_000 })
  item.entry.integrity = `sha512-${crypto.createHash('sha512').update(payload).digest('base64')}`
  return { item, payload }
}

async function registry(t, respond) {
  const server = http.createServer(respond)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  return `http://127.0.0.1:${server.address().port}`
}

test('cold mirror fallback, real npm cache publication and offline reuse preserve the Codex alias', async (t) => {
  const root = temp(t)
  const { item, payload } = archive(root)
  const requests = []
  const base = await registry(t, (req, res) => {
    requests.push(req.url)
    if (req.url.startsWith('/primary/')) res.writeHead(503).end()
    else res.end(payload)
  })
  const env = {
    npm_config_cache: path.join(root, 'cache'),
    npm_config_offline: 'false',
    AIVEOS_NPM_REGISTRY: `${base}/primary/`,
    AIVEOS_NPM_MIRROR: `${base}/mirror`,
  }
  const ctx = { allowHttpTest: true, env, stateDir: root }
  for (const step of ['cold', 'offline']) {
    const stage = path.join(root, step)
    fs.mkdirSync(path.join(stage, 'node_modules/@openai'), { recursive: true })
    env.npm_config_offline = String(step === 'offline')
    await installCliPackages(stage, [item], ctx)
    const dir = path.join(stage, item.key)
    verifyBinary(dir, item)
    assert.deepEqual(
      fs.readFileSync(path.join(dir, item.binary)),
      fs.readFileSync(path.join(root, 'package', item.binary)),
    )
    assert.equal(
      fs.readdirSync(stage).some((name) => name.startsWith('.cli-')),
      false,
    )
    assert.throws(() => verifyBinary(dir, { ...item, entry: { ...item.entry, version: 'wrong' } }), /Invalid installed/)
    fs.truncateSync(path.join(dir, item.binary))
    assert.throws(() => verifyBinary(dir, item), /Invalid CLI/)
  }
  const suffix = new URL(item.entry.resolved).pathname
  assert.deepEqual(requests, [`/primary${suffix}`, `/mirror${suffix}`])
  assert.equal(readMirrorHealth(root).npm.preferred, env.AIVEOS_NPM_MIRROR)
})

test('bad digest, invalid package version and offline cache misses leave no installed or temporary binary', async (t) => {
  const root = temp(t)
  const { item, payload } = archive(root)
  let corrupt = true
  let requests = 0
  const base = await registry(t, (_req, res) => {
    requests++
    res.end(corrupt ? 'corrupt' : payload)
  })
  const stage = path.join(root, 'tmp')
  fs.mkdirSync(path.join(stage, 'node_modules/@openai'), { recursive: true })
  const env = {
    npm_config_cache: path.join(root, 'cache'),
    AIVEOS_NPM_REGISTRY: base,
    AIVEOS_NPM_MIRROR: 'off',
    npm_config_offline: 'false',
  }
  const ctx = { env, allowHttpTest: true }
  await assert.rejects(installCliPackages(stage, [item], ctx), /update_checksum_mismatch/)
  env.npm_config_offline = 'true'
  await assert.rejects(installCliPackages(stage, [item], ctx), /Offline npm cache miss/)
  corrupt = false
  env.npm_config_offline = 'false'
  item.entry.version = 'bad'
  await assert.rejects(installCliPackages(stage, [item], ctx), /Invalid installed/)
  assert.equal(fs.existsSync(path.join(env.npm_config_cache, '_cacache')), false)
  assert.deepEqual(fs.readdirSync(stage), ['node_modules'])
  assert.deepEqual(fs.readdirSync(path.join(stage, 'node_modules/@openai')), [])
  assert.equal(requests, 2)
})

// Build a small tar header in memory, including names a local filesystem cannot create.
function unsafeTar(name, type) {
  const data = Buffer.alloc(1536)
  data.write(name)
  for (const index of [100, 108, 116, 124, 136]) data.write('0000000', index)
  data.write('        ', 148)
  data.write(type, 156)
  if (type !== '0') data.write('outside', 157)
  data.write('ustar', 257)
  data.write('00', 263)
  data.write(
    `${data
      .reduce((sum, b) => sum + b, 0)
      .toString(8)
      .padStart(6, '0')}\0 `,
    148,
  )
  return gzipSync(data)
}

test('only regular members under package/ can be extracted, including on Windows', (t) => {
  const dir = temp(t)
  const file = path.join(dir, 'test.tgz')
  for (const [name, type] of [
    ['../bad', '0'],
    ['package/../bad', '0'],
    ['package/C:stream', '0'],
    ['package/CON', '0'],
    ['package/bad', '2'],
    ['package/bad', '1'],
  ]) {
    fs.writeFileSync(file, unsafeTar(name, type))
    assert.throws(() => extractArchive(file, path.join(dir, 'out'), { npmPackage: true }), /update_archive_unsafe/)
    assert.deepEqual(fs.readdirSync(dir), ['test.tgz'])
  }
})

function mockMemory(t, available) {
  const read = fs.readFileSync
  t.mock.method(os, 'freemem', () => available() * MiB)
  t.mock.method(fs, 'readFileSync', (file, ...rest) => {
    if (file === '/proc/self/cgroup') return '0::/'
    if (file === '/proc/self/mountinfo') return '7 2 0:26 / /fake-cg rw - cgroup2 none rw'
    if (file === '/fake-cg/memory.max') return 'max'
    if (file === '/proc/meminfo') return `MemAvailable: ${available() * 1024} kB`
    return read(file, ...rest)
  })
}

function fakeNpm(t, root, script) {
  const saved = process.env.npm_execpath
  process.env.npm_execpath = path.join(root, 'npm-cli.js')
  t.after(() => {
    if (saved === undefined) delete process.env.npm_execpath
    else process.env.npm_execpath = saved
  })
  write(process.env.npm_execpath, script)
}

test('a successful npm exit with missing binaries cannot publish a cache, and low memory defers before npm', async (t) => {
  const root = temp(t)
  fakeNpm(t, root, "require('node:fs').appendFileSync('../calls',process.argv[2]+'\\n')")
  const lock = runtimeLock()
  const app = path.join(root, 'app')
  for (const p of ['', 'apps/server', 'apps/web', 'packages/protocol']) write(path.join(app, p, 'package.json'), '{}')
  write(path.join(app, 'package-lock.json'), JSON.stringify(lock))
  const native = { nodeAbi: process.versions.modules, nodePtyVersion: lock.packages['node_modules/node-pty'].version }
  const manifest = {
    dependencyFingerprint: 'a'.repeat(64),
    artifacts: { native: { [`${process.platform}-${process.arch}`]: native } },
  }
  let free = 500
  mockMemory(t, () => free)
  const run = (preparing) => prepareDependencies(root, app, manifest, root, () => {}, preparing)
  const deps = path.join(root, 'dependencies')
  for (const preparing of [true, false]) await assert.rejects(run(preparing), /update_memory_pressure/)
  assert.deepEqual(fs.readdirSync(deps), [])
  free = 4096
  await assert.rejects(run(true), /Invalid installed package/)
  assert.deepEqual(fs.readdirSync(deps), ['calls'])
  assert.equal(fs.readFileSync(path.join(deps, 'calls'), 'utf8'), 'ci\n')
  assert.throws(() => verifyCliPackages(app, lock), /Invalid installed package/)
})

test('serial prebuilt install restores the release lock, repairs native failure and protects referenced caches', async (t) => {
  const root = temp(t)
  const app = path.join(root, 'app')
  const { item, payload } = archive(root)
  const cli = 'node_modules/@openai/codex'
  const lock = {
    packages: {
      [cli]: { version: '1.0.0', optionalDependencies: { [item.name]: item.entry.version } },
      [item.key]: item.entry,
      'node_modules/node-pty': { version: '1.0.0' },
    },
  }
  for (const p of ['', 'apps/server', 'apps/web', 'packages/protocol']) write(path.join(app, p, 'package.json'), '{}')
  const raw = `${JSON.stringify(lock)}\n`
  write(path.join(app, 'package-lock.json'), raw)
  const tree = path.join(root, 'native')
  write(path.join(tree, 'node_modules/node-pty/index.js'), "throw new Error('wrong native ABI')")
  const native = execFileSync('tar', ['-czf', '-', '-C', tree, '.'], { windowsHide: true, timeout: 10_000 })
  const base = await registry(t, (req, res) => res.end(req.url === '/native' ? native : payload))
  fakeNpm(
    t,
    root,
    [
      "const fs=require('node:fs'), path=require('node:path')",
      'const cmd=process.argv[2], writing=(file,content)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file, content,{mode:0o755})}',
      "if(cmd==='config')process.exit(0)",
      "fs.appendFileSync('../calls',process.argv.slice(2).join(' ')+'\\n')",
      "if(cmd==='ci'){",
      "if(Object.keys(JSON.parse(fs.readFileSync('package-lock.json')).packages).length!==2)process.exit(1)",
      "writing('node_modules/@openai/codex/package.json',JSON.stringify({name:'@openai/codex',version:'1.0.0'}))",
      "writing('node_modules/@openai/codex/bin/codex.js','// launcher')",
      "writing('node_modules/toml-eslint-parser/index.js','module.exports={}')",
      "}else if(process.argv[3]==='node-pty'){writing('node_modules/node-pty/index.js','module.exports={}')} ",
    ].join('\n'),
  )
  const manifest = {
    dependencyFingerprint: 'b'.repeat(64),
    artifacts: {
      native: {
        [`${process.platform}-${process.arch}`]: {
          nodeAbi: process.versions.modules,
          nodePtyVersion: '1.0.0',
          file: 'native.tgz',
          url: `${base}/native`,
          bytes: native.length,
          sha256: crypto.createHash('sha256').update(native).digest('hex'),
        },
      },
    },
  }
  const env = {
    npm_config_cache: path.join(root, 'cache'),
    npm_config_offline: 'false',
    AIVEOS_NPM_REGISTRY: base,
    AIVEOS_NPM_MIRROR: 'off',
  }
  let free = 900
  mockMemory(t, () => free)
  const run = () => prepareDependencies(root, app, manifest, root, () => {}, true, { env, allowHttpTest: true })
  const dep = await run()
  assert.equal(fs.readFileSync(path.join(dep, 'package-lock.json'), 'utf8'), raw)
  assert.equal(fs.readFileSync(path.join(app, 'package-lock.json'), 'utf8'), raw)
  const calls = fs.readFileSync(path.join(root, 'dependencies/calls'), 'utf8')
  assert.match(
    calls,
    /^ci .*--ignore-scripts --registry=http:\/\/127\.0\.0\.1:\d+\nrebuild @opencode\/cli\nrebuild node-pty\n$/,
  )
  assert.ok(fs.existsSync(path.join(dep, 'ready.json')))
  free = 250
  assert.equal(await run(), dep)
  fs.unlinkSync(path.join(dep, item.key, item.binary))
  await assert.rejects(run(), /update_memory_pressure/)
  assert.equal(fs.readFileSync(path.join(root, 'dependencies/calls'), 'utf8'), calls)
  assert.ok(fs.existsSync(path.join(dep, 'ready.json')))
})
