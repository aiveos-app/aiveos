import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import { connectRunner, parseHubUrl } from './bridge.js'
import { assertFree, port, statePath } from './runtime.js'
import { loadRunnerCa } from './tls.js'
import { setRunnerConnected } from './runnerHealth.js'
import { configureMemoryUplink } from '../memory/runtime.js'
import { configureBotMcpUplink } from '../bots/hubMcpRelay.js'

const pairingFile = process.env.AIVEOS_HOSTED_PAIRING_FILE
const hosted = pairingFile ? await import('./hostedRunner.js') : undefined
const pairing = pairingFile && hosted ? hosted.parseHostedPairing(fs.readFileSync(pairingFile, 'utf8')) : undefined
const runnerId = pairing?.runnerId ?? process.env.AIVEOS_RUNNER_ID
const token = process.env.AIVEOS_RUNNER_TOKEN ?? ''
const hubUrl = process.env.AIVEOS_HUB_URL ?? ''
if (!runnerId || !/^[a-zA-Z0-9_-]{1,64}$/.test(runnerId) || (!pairing && (token.length < 32 || !hubUrl)))
  throw new Error('set RUNNER_ID, RUNNER_TOKEN (32+ characters), and HUB_URL')
if (!pairing) parseHubUrl(hubUrl)
const ca = pairing ? undefined : loadRunnerCa(hubUrl)
if (!pairing) {
  configureMemoryUplink({ hubUrl, runnerId, token, ca })
  configureBotMcpUplink({ hubUrl, runnerId, token, ca })
}
const httpPort = port(process.env.AIVEOS_RUNNER_PORT, 5901)
const codexPort = port(process.env.CODEX_PORT, 6900)
await assertFree([httpPort, codexPort])
const serviceToken = crypto.randomBytes(32).toString('hex')
Object.assign(process.env, {
  PORT: String(httpPort),
  CODEX_PORT: String(codexPort),
  OPENCODE_PORT: String(port(process.env.OPENCODE_PORT, 6920)),
  CODEX_WS_URL: '',
  AIVEOS_HOST: '127.0.0.1',
  AIVEOS_PIN: '',
  AIVEOS_NO_AUTH: 'true',
  AIVEOS_RUNNER_SERVICE_TOKEN: serviceToken,
  AIVEOS_STATE_DIR: process.env.AIVEOS_STATE_DIR ?? statePath('runners', runnerId),
  AIVEOS_WEB_DIST: statePath('no-web-assets'),
  AIVEOS_WORKDIR: process.env.AIVEOS_WORKDIR?.trim() || os.homedir(),
})
// Register before startup: parent IPC can disappear while a provider is starting.
let shutdownRequested = false
let executionReady = false
const shutdown = () => {
  shutdownRequested = true
  if (executionReady) process.emit('SIGTERM')
}
process.on('message', (message) => {
  if (message === 'shutdown') shutdown()
})
process.on('disconnect', shutdown)
// Reuse the execution service without changing providers or their persistence.
await import('../index.js')
executionReady = true
if (shutdownRequested) process.emit('SIGTERM')
else {
  const options = {
    localUrl: `http://127.0.0.1:${httpPort}`,
    serviceToken,
    onStatus: (status: string) => {
      setRunnerConnected(status === 'connected')
      console.log(`runner ${runnerId}: ${status}`)
    },
  }
  const stop =
    pairing && hosted
      ? hosted.connectHostedRunner({ ...options, pairing })
      : connectRunner({ ...options, hubUrl, runnerId, token, ca })
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}
