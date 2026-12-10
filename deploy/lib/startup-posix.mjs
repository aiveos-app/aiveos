import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeAtomic } from './common.mjs'

const unavailable = (detail) => ({ mode: 'unavailable', detail })

function isStartupPath(value) {
  return path.posix.isAbsolute(value) && Array.from(value).every((char) => char >= ' ' && char !== '\x7f')
}

function systemdArgument(value) {
  return `"${value.replace(/["\\]/g, '\\$&').replaceAll('%', '%%')}"`
}

function systemdUnit(node, entry, system) {
  return [
    '[Unit]',
    'Description=AiveOS Runner startup',
    ...(system ? ['Wants=network-online.target', 'After=network-online.target'] : []),
    '',
    '[Service]',
    'Type=oneshot',
    'RemainAfterExit=yes',
    'TimeoutStartSec=120',
    'Restart=on-failure',
    'RestartSec=10s',
    `ExecStart=${systemdArgument(`:${node}`)} ${systemdArgument(entry)}`,
    '',
    '[Install]',
    `WantedBy=${system ? 'multi-user.target' : 'default.target'}`,
    '',
  ].join('\n')
}

function macPlist(label, node, entry) {
  const string = (value) =>
    `<string>${value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</string>`
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    `<key>Label</key>${string(label)}`,
    `<key>ProgramArguments</key><array>${string(node)}${string(entry)}</array>`,
    '<key>RunAtLoad</key><true/>',
    '<key>AbandonProcessGroup</key><true/>',
    '<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>',
    '</dict></plist>',
    '',
  ].join('\n')
}

function linuxStartup({ id, node, entry, uid }, { account, command, env, systemdDir, systemdRuntime }) {
  if (!fs.existsSync(systemdRuntime)) return unavailable('systemd is unavailable on this host')
  const system = uid === 0
  const unit = `aiveos-runner-${id}.service`
  const configHome =
    env.XDG_CONFIG_HOME && path.isAbsolute(env.XDG_CONFIG_HOME)
      ? env.XDG_CONFIG_HOME
      : path.join(account.homedir, '.config')
  const unitFile = path.join(system ? systemdDir : path.join(configHome, 'systemd', 'user'), unit)
  const systemctl = (args) =>
    command('systemctl', ['--no-ask-password', ...(system ? [] : ['--user']), ...args], {
      ...env,
      ...(!system && !env.XDG_RUNTIME_DIR ? { XDG_RUNTIME_DIR: `/run/user/${uid}` } : {}),
    })
  const loginctl = (args) => command('loginctl', ['--no-ask-password', ...args], env)
  const linger = () => loginctl(['show-user', String(uid), '--property=Linger', '--value']).stdout?.trim() === 'yes'

  writeAtomic(unitFile, systemdUnit(node, entry, system), 0o644)
  if (systemctl(['enable', unitFile]).status !== 0) return unavailable(`Could not enable ${unit}`)
  const enabled = systemctl(['is-enabled', unit])
  if (enabled.status !== 0 || enabled.stdout?.trim() !== 'enabled') return unavailable(`Could not enable ${unit}`)
  if (system || linger()) return { mode: 'boot', detail: unit }
  loginctl(['enable-linger', String(uid)])
  return linger()
    ? { mode: 'boot', detail: unit }
    : { mode: 'login', detail: `Enable startup before login with sudo loginctl enable-linger ${uid}` }
}

function macStartup({ id, node, entry, uid }, { account, command, env, launchDaemonsDir }) {
  const system = uid === 0
  const label = `com.aiveos.runner.${id}`
  const domain = system ? 'system' : `user/${uid}`
  const launchctl = (args) => command('/bin/launchctl', args, env)
  const file = path.join(
    system ? launchDaemonsDir : path.join(account.homedir, 'Library', 'LaunchAgents'),
    `${label}.plist`,
  )
  // The installer starts this session. launchd reads the updated plist on boot or login.
  writeAtomic(file, macPlist(label, node, entry), 0o644)
  if (launchctl(['enable', `${domain}/${label}`]).status !== 0)
    return unavailable(`Could not enable ${label} in launchd`)
  return { mode: system ? 'boot' : 'login', detail: label }
}

export async function registerPosixStartup(
  { target, node, uid, platform = process.platform },
  {
    account = os.userInfo(),
    env = process.env,
    command = (file, args, childEnv) => spawnSync(file, args, { encoding: 'utf8', env: childEnv, timeout: 10_000 }),
    systemdDir = '/etc/systemd/system',
    systemdRuntime = '/run/systemd/system',
    launchDaemonsDir = '/Library/LaunchDaemons',
  } = {},
) {
  if (platform !== 'linux' && platform !== 'darwin') return unavailable('No supported startup service on this platform')
  if (!Number.isInteger(uid) || uid < 0 || uid !== account.uid)
    throw new Error('Startup must use the installing account')
  if (![target, node].every(isStartupPath))
    throw new Error('Runner startup requires absolute installation and Node paths without control characters')
  const entry = path.posix.join(target, 'manager', 'startup.cjs')
  const id = createHash('sha256').update(path.posix.normalize(target).replace(/\/$/, '')).digest('hex').slice(0, 16)
  const startup = { id, node, entry, uid }
  return platform === 'darwin'
    ? macStartup(startup, { account, command, env, launchDaemonsDir })
    : linuxStartup(startup, { account, command, env, systemdDir, systemdRuntime })
}
