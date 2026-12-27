/**
 * Installation environment, port allocation, interactive prompts, and account ownership checks.
 *
 * Deliberately dependency-free: packaged with deploy/manager.mjs.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { Writable } from 'node:stream'
import {
  checkPort,
  ensureDir,
  fail,
  isWindows,
  portIsFree,
  publicOrigins,
  readJson,
  run,
  writeAtomic,
} from './common.mjs'
import { isLocalHost } from './httpDownload.mjs'

const SHA = /^[a-f0-9]{64}$/
const PORT_MIN = 24770
const PORT_MAX = 24999
const json = (file, value) => writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`)
const dataHome = isWindows ? process.env.LOCALAPPDATA : process.env.XDG_DATA_HOME

export const defaultTarget = (role) => path.join(dataHome || path.join(os.homedir(), '.local', 'share'), 'aiveos', role)

const rolePorts = {
  hub: [
    ['PORT', 'port', 24770],
    ['AIVEOS_RUNNER_PORT', 'runnerPort', 24771],
    ['CODEX_PORT', 'codexPort', 24772],
    ['OPENCODE_PORT', 'opencodePort', 24773],
  ],
  runner: [
    ['AIVEOS_RUNNER_PORT', 'runnerPort', 24780],
    ['CODEX_PORT', 'codexPort', 24781],
    ['OPENCODE_PORT', 'opencodePort', 24782],
  ],
}

export async function selectPorts(role, option) {
  if (role === 'runner' && option('port') !== undefined) fail('--port is for Hub installations. Use --runner-port.')
  const values = {}
  const used = new Set()
  const pending = []
  // Explicit settings take priority over every automatically selected port.
  for (const [key, argument, preferred] of rolePorts[role]) {
    const input = option(argument)
    if (input === undefined) {
      pending.push([key, preferred])
      continue
    }
    if (typeof input !== 'string' || !/^\d+$/.test(input)) {
      const flagName = argument.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)
      fail(`--${flagName} must be an integer port`)
    }
    const port = checkPort(Number(input), key)
    if (key !== 'PORT' && port === 3000) fail(`${key}: port 3000 is reserved for the Hub`)
    if (used.has(port)) fail('Service ports must be different')
    if (!(await portIsFree(port))) fail(`Port ${port} is already in use or unavailable`)
    used.add(port)
    values[key] = String(port)
  }
  const fallback = []
  for (const [key, preferred] of pending) {
    if (!used.has(preferred) && (await portIsFree(preferred))) {
      used.add(preferred)
      values[key] = String(preferred)
    } else fallback.push(key)
  }
  let candidate = PORT_MIN
  for (const key of fallback) {
    while (candidate <= PORT_MAX && (used.has(candidate) || !(await portIsFree(candidate)))) candidate++
    if (candidate > PORT_MAX) fail(`No free service port in ${PORT_MIN}–${PORT_MAX}`)
    values[key] = String(candidate)
    used.add(candidate++)
  }
  return values
}

export function ensureLoopbackNoProxy(env) {
  const value = [
    ...new Set([
      ...[env.NO_PROXY, env.no_proxy, process.env.NO_PROXY, process.env.no_proxy].flatMap((entry) =>
        (entry ?? '')
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean),
      ),
      'localhost',
      '127.0.0.1',
      '::1',
      '[::1]',
    ]),
  ].join(',')
  const changed = env.NO_PROXY !== value || env.no_proxy !== value
  env.NO_PROXY = value
  env.no_proxy = value
  return changed
}

export async function question(prompt, secret = false, { nonInteractive = false } = {}) {
  if (nonInteractive || !process.stdin.isTTY) fail('Interactive input is unavailable. Supply command-line options.')
  const output = secret
    ? new Writable({
        write(_chunk, _encoding, done) {
          done()
        },
      })
    : process.stdout
  if (secret) process.stdout.write(prompt)
  try {
    return await new Promise((resolve, reject) => {
      const reader = readline.createInterface({ input: process.stdin, output, terminal: true, historySize: 0 })
      let answered = false
      reader.on('SIGINT', () => reader.close())
      reader.on('close', () => {
        if (!answered) reject(new Error('Installation cancelled'))
      })
      reader.question(secret ? '' : prompt, (answer) => {
        answered = true
        reader.close()
        resolve(answer.trim())
      })
    })
  } finally {
    if (secret) process.stdout.write('\n')
  }
}

export async function initialEnv({
  target,
  role,
  source,
  channel,
  option,
  flag,
  args,
  managerDir,
  allowHttpTest = false,
}) {
  if (role === 'hub' && process.getuid?.() === 0 && !flag('allowRoot'))
    fail('Install as a normal user, or pass --allow-root')
  const nonInteractive = flag('nonInteractive')
  const data = path.join(target, 'data')
  const stateDir = path.join(data, role === 'hub' ? 'hub' : 'state')
  const env = {
    AIVEOS_ROLE: role,
    AIVEOS_INSTALL_DIR: target,
    AIVEOS_PM2_NAME: String(
      option('pm2Name') ?? (role === 'hub' ? 'aiveos' : option('hostedUrl') ? 'aiveos-hosted-runner' : 'aiveos-runner'),
    ),
    AIVEOS_STATE_DIR: stateDir,
    AIVEOS_TERMINAL: flag('noTerminal') ? 'off' : 'on',
    AIVEOS_LOG: 'info',
    AIVEOS_MANAGER: path.join(target, 'manager', 'manager.mjs'),
    AIVEOS_UPDATE_SOURCE: source,
    ...(option('mirrors') || process.env.AIVEOS_UPDATE_MIRRORS
      ? { AIVEOS_UPDATE_MIRRORS: String(option('mirrors') ?? process.env.AIVEOS_UPDATE_MIRRORS) }
      : {}),
    ...(process.env.AIVEOS_NPM_REGISTRY ? { AIVEOS_NPM_REGISTRY: process.env.AIVEOS_NPM_REGISTRY } : {}),
    ...(process.env.AIVEOS_NPM_MIRROR ? { AIVEOS_NPM_MIRROR: process.env.AIVEOS_NPM_MIRROR } : {}),
    AIVEOS_UPDATE_CHANNEL: channel,
    AIVEOS_UPDATE: 'on',
    ...(allowHttpTest ? { AIVEOS_UPDATE_ALLOW_HTTP_TEST: '1' } : {}),
    NODE_USE_ENV_PROXY: '1',
    PM2_HOME: isWindows ? process.env.PM2_HOME || path.join(os.homedir(), '.pm2') : path.join(target, 'manager', 'pm2'),
  }
  const workspace = option('workspace')
  if (workspace !== undefined) {
    const directory = path.resolve(String(workspace))
    if (!fs.statSync(directory).isDirectory()) fail('Invalid workspace')
    env.AIVEOS_WORKDIR = directory
  }
  if (!/^[A-Za-z0-9_-]+$/.test(env.AIVEOS_PM2_NAME)) fail('Invalid PM2 name')
  Object.assign(env, await selectPorts(role, option))
  if (role === 'hub') {
    const tls = flag('tls')
    Object.assign(env, {
      AIVEOS_HOST: '0.0.0.0',
      AIVEOS_DEFAULT_RUNNER: 'on',
      AIVEOS_DEFAULT_RUNNER_ID: 'local',
      AIVEOS_DEFAULT_RUNNER_STATE_DIR: path.join(data, 'default-runner'),
      AIVEOS_RUNNERS_FILE: path.join(data, 'runners', 'runners.json'),
      AIVEOS_HUB_TLS: tls ? 'on' : 'off',
      AIVEOS_SECURE_COOKIE: tls ? '1' : '0',
    })
    const pin = option('pinFile')
      ? fs.readFileSync(path.resolve(String(option('pinFile'))), 'utf8').trim()
      : option('pin')
    if (pin) env.AIVEOS_PIN = String(pin)
    if (tls) {
      const certDir = path.join(data, 'certs')
      env.AIVEOS_HUB_TLS_CERT_FILE = path.join(certDir, 'hub-cert.pem')
      env.AIVEOS_HUB_TLS_KEY_FILE = path.join(certDir, 'hub-key.pem')
      env.AIVEOS_HUB_CA_FILE = path.join(certDir, 'ca.pem')
      const files = [env.AIVEOS_HUB_TLS_CERT_FILE, env.AIVEOS_HUB_TLS_KEY_FILE, env.AIVEOS_HUB_CA_FILE]
      if (!files.every((file) => fs.existsSync(file))) {
        const hosts = [args.publicHost ?? []].flat().map((host) => `--san=${host}`)
        run(process.execPath, [
          path.join(managerDir, 'scripts', 'generate-hub-certs.mjs'),
          `--out=${certDir}`,
          ...hosts,
        ])
      }
    }
    if (option('publicOrigin')) env.AIVEOS_PUBLIC_ORIGIN = String(option('publicOrigin'))
    else if (tls) env.AIVEOS_PUBLIC_ORIGIN = publicOrigins(Number(env.PORT), [], 'https').join(',')
  } else if (option('hostedUrl')) {
    const endpoint = new URL(String(option('hostedUrl')))
    if (
      (endpoint.protocol !== 'https:' && !(allowHttpTest && isLocalHost(endpoint) && endpoint.protocol === 'http:')) ||
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash ||
      endpoint.pathname !== '/'
    )
      fail('Invalid hosted Runner address')
    if (!option('runnerTokenFile')) fail('Hosted pairing requires --runner-token-file')
    const credential = fs.readFileSync(path.resolve(String(option('runnerTokenFile'))), 'utf8').trim()
    const pair = /^([a-f0-9-]{36}):([a-f0-9]{64})$/.exec(credential)
    if (!pair) fail('Invalid hosted Runner pairing code')
    ensureDir(data)
    const pairingFile = path.join(data, 'hosted-runner.json')
    const prior = readJson(pairingFile)
    const secret =
      prior?.endpoint === endpoint.origin && prior.runnerId === pair[1] && SHA.test(prior.secret)
        ? prior.secret
        : crypto.randomBytes(32).toString('hex')
    json(pairingFile, { endpoint: endpoint.origin, runnerId: pair[1], secret })
    const response = await fetch(new URL('/api/hosted/pair', endpoint), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: pair[1], code: pair[2], secret }),
      signal: AbortSignal.timeout(15_000),
      redirect: 'error',
    })
    if (!response.ok) fail('Hosted Runner pairing failed. Check the pairing code and try again.')
    env.AIVEOS_HOSTED_PAIRING_FILE = pairingFile
    env.AIVEOS_RUNNER_ID = pair[1]
  } else {
    const address = String(option('hubUrl') ?? (await question('Hub address: ', false, { nonInteractive })))
    const url = new URL(address.includes('://') ? address : `ws://${address}`)
    if (url.protocol === 'http:') url.protocol = 'ws:'
    if (url.protocol === 'https:') url.protocol = 'wss:'
    if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password) fail('Invalid Hub address')
    const credential = option('runnerTokenFile')
      ? fs.readFileSync(path.resolve(String(option('runnerTokenFile'))), 'utf8').trim()
      : await question('Connection token (ID:token or token): ', true, { nonInteractive })
    const pair = /^([A-Za-z0-9_-]{1,64}):([^\r\n]+)$/.exec(credential)
    const token = pair?.[2] ?? credential
    const id = String(option('runnerId') ?? pair?.[1] ?? (await question('Runner ID: ', false, { nonInteractive })))
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || (pair && pair[1] !== id) || token.length < 32 || /\s/.test(token))
      fail('Invalid Runner connection credential')
    env.AIVEOS_HUB_URL = `${url.protocol}//${url.host}`
    env.AIVEOS_RUNNER_ID = id
    env.AIVEOS_RUNNER_TOKEN = token
    let ca = option('hubCa')
    if (!ca && !nonInteractive && url.protocol === 'wss:' && process.stdin.isTTY)
      ca = await question('Private CA certificate path (Enter for public CA): ', false, { nonInteractive })
    if (ca) {
      const cert = path.join(data, 'hub-ca.pem')
      ensureDir(data)
      fs.copyFileSync(path.resolve(String(ca)), cert)
      env.AIVEOS_HUB_CA_FILE = cert
    }
  }
  ensureDir(stateDir)
  return env
}

export function servicePorts(env) {
  return [
    ...(env.AIVEOS_ROLE === 'hub' ? [Number(env.PORT)] : []),
    Number(env.AIVEOS_RUNNER_PORT),
    Number(env.CODEX_PORT),
    Number(env.OPENCODE_PORT),
  ]
}

export function requireInstallationAccount(target, env) {
  const uid = process.getuid?.()
  if (uid === undefined) return
  // Updates atomically replace aiveos.env. The data directory retains the
  // installation's owner even if a previous attempt rewrote that file.
  const state =
    env.AIVEOS_STATE_DIR && path.isAbsolute(env.AIVEOS_STATE_DIR)
      ? fs.statSync(env.AIVEOS_STATE_DIR, { throwIfNoEntry: false })
      : undefined
  const owner =
    state?.uid ??
    fs.statSync(path.join(target, 'data'), { throwIfNoEntry: false })?.uid ??
    fs.statSync(path.join(target, 'aiveos.env'), { throwIfNoEntry: false })?.uid
  if (owner !== undefined && owner !== uid) {
    fail(`Run this command as the original AiveOS installation account (UID ${owner}).`)
  }
}
