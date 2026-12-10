import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { registerPosixStartup } from './startup-posix.mjs'

const target = '/srv/AiveOS "tools" 100% & $test'
const node = '/opt/Node JS 100%/bin/node'

function setup(t, uid = 1000) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-posix-startup-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const systemdRuntime = path.join(directory, 'systemd-runtime')
  fs.mkdirSync(systemdRuntime)
  return {
    account: { uid, homedir: path.join(directory, 'home') },
    env: {},
    systemdDir: path.join(directory, 'etc', 'systemd', 'system'),
    systemdRuntime,
    launchDaemonsDir: path.join(directory, 'Library', 'LaunchDaemons'),
  }
}

test('Linux root installs a persistent service using absolute, escaped paths', async (t) => {
  const options = setup(t, 0)
  const calls = []
  const command = (file, args) => {
    calls.push([file, ...args])
    return { status: 0, stdout: args.includes('is-enabled') ? 'enabled\n' : '' }
  }
  const install = (installPath, nodePath) =>
    registerPosixStartup({ target: installPath, node: nodePath, uid: 0, platform: 'linux' }, { ...options, command })
  const first = await install(target, node)
  assert.equal(first.mode, 'boot')
  assert.match(first.detail, /^aiveos-runner-[a-f0-9]+\.service$/)
  const unitFile = path.join(options.systemdDir, first.detail)
  assert.deepEqual(calls, [
    ['systemctl', '--no-ask-password', 'enable', unitFile],
    ['systemctl', '--no-ask-password', 'is-enabled', first.detail],
  ])
  const unit = fs.readFileSync(unitFile, 'utf8')
  assert.match(unit, /Wants=network-online\.target/)
  assert.match(unit, /WantedBy=multi-user\.target/)
  assert.ok(
    unit.includes(
      String.raw`ExecStart=":/opt/Node JS 100%%/bin/node" "/srv/AiveOS \"tools\" 100%% & $test/manager/startup.cjs"`,
    ),
  )
  assert.deepEqual(await install(`${target}/`, '/opt/replaced/node'), first)
  assert.match(fs.readFileSync(unitFile, 'utf8'), /ExecStart=":\/opt\/replaced\/node"/)
})

test('Linux users get a boot registration when logind enables lingering', async (t) => {
  const options = setup(t)
  options.env.XDG_CONFIG_HOME = path.join(options.account.homedir, 'aive-config')
  const calls = []
  let lingering = false
  const command = (file, args, env) => {
    calls.push([file, ...args])
    if (file === 'systemctl') {
      assert.equal(env.XDG_RUNTIME_DIR, '/run/user/1000')
      return { status: 0, stdout: args.includes('is-enabled') ? 'enabled\n' : '' }
    }
    if (args.includes('enable-linger')) lingering = true
    return { status: 0, stdout: lingering ? 'yes\n' : 'no\n' }
  }
  const result = await registerPosixStartup({ target, node, uid: 1000, platform: 'linux' }, { ...options, command })
  assert.equal(result.mode, 'boot')
  const unitFile = path.join(options.env.XDG_CONFIG_HOME, 'systemd', 'user', result.detail)
  assert.deepEqual(calls, [
    ['systemctl', '--no-ask-password', '--user', 'enable', unitFile],
    ['systemctl', '--no-ask-password', '--user', 'is-enabled', result.detail],
    ['loginctl', '--no-ask-password', 'show-user', '1000', '--property=Linger', '--value'],
    ['loginctl', '--no-ask-password', 'enable-linger', '1000'],
    ['loginctl', '--no-ask-password', 'show-user', '1000', '--property=Linger', '--value'],
  ])
  assert.match(fs.readFileSync(unitFile, 'utf8'), /WantedBy=default\.target/)
})

test('Linux distinguishes login startup, failed enabling, and hosts without systemd', async (t) => {
  const options = setup(t)
  const install = (command, overrides) =>
    registerPosixStartup({ target, node, uid: 1000, platform: 'linux' }, { ...options, ...overrides, command })
  const login = await install((file, args) =>
    file === 'systemctl'
      ? { status: 0, stdout: 'enabled' }
      : { status: 1, stdout: args.includes('show-user') ? 'no' : '' },
  )
  assert.deepEqual(login, {
    mode: 'login',
    detail: 'Enable startup before login with sudo loginctl enable-linger 1000',
  })
  const disabled = await install((_file, args) => ({
    status: args.includes('is-enabled') ? 1 : 0,
    stdout: 'enabled\n',
  }))
  assert.equal(disabled.mode, 'unavailable')
  const temporaryUnit = await install(() => ({ status: 0, stdout: 'enabled-runtime\n' }))
  assert.equal(temporaryUnit.mode, 'unavailable')
  const withoutSystemd = await install(() => assert.fail('systemd command attempted'), {
    systemdRuntime: path.join(options.systemdRuntime, 'missing'),
  })
  assert.equal(withoutSystemd.mode, 'unavailable')
})

for (const uid of [0, 501]) {
  test(`macOS persists launchd configuration for account ${uid}`, async (t) => {
    const options = setup(t, uid)
    const calls = []
    const command = (file, args) => {
      calls.push([file, ...args])
      return { status: 0 }
    }
    const install = (nodePath) =>
      registerPosixStartup({ target, node: nodePath, uid, platform: 'darwin' }, { ...options, command })
    const first = await install('/opt/Node & <tools>/bin/node')
    assert.equal(first.mode, uid === 0 ? 'boot' : 'login')
    assert.match(first.detail, /^com\.aiveos\.runner\.[a-f0-9]+$/)
    assert.deepEqual(calls, [['/bin/launchctl', 'enable', (uid === 0 ? 'system/' : 'user/501/') + first.detail]])
    const plist = path.join(
      uid === 0 ? options.launchDaemonsDir : path.join(options.account.homedir, 'Library', 'LaunchAgents'),
      `${first.detail}.plist`,
    )
    const contents = fs.readFileSync(plist, 'utf8')
    assert.ok(contents.includes('<string>/opt/Node &amp; &lt;tools&gt;/bin/node</string>'))
    assert.ok(contents.includes('<string>/srv/AiveOS "tools" 100% &amp; $test/manager/startup.cjs</string>'))
    assert.ok(contents.includes('<key>RunAtLoad</key><true/>'))
    assert.deepEqual(await install('/opt/replaced/node'), first)
    assert.ok(fs.readFileSync(plist, 'utf8').includes('<string>/opt/replaced/node</string>'))
  })
}
