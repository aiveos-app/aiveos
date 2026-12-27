/**
 * Network, port, and loopback health-check helpers for the PM2 release installers.
 *
 * Deliberately dependency-free: Node standard library only.
 */
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import os from 'node:os'

const isWindows = process.platform === 'win32'

function fail(message) {
  throw new Error(message)
}

export function lanAddresses() {
  const addresses = new Set()
  for (const list of Object.values(os.networkInterfaces())) {
    for (const address of list ?? []) {
      if (address.internal) continue
      const family = typeof address.family === 'string' ? address.family : `IPv${address.family}`
      if (family === 'IPv4' && !address.address.startsWith('169.254.')) addresses.add(address.address)
    }
  }
  return [...addresses]
}

/** Lowercase origins, no trailing slash — the Hub rejects anything else at startup. */
export function publicOrigins(port, extraHosts = [], scheme = 'https') {
  const hosts = [os.hostname().toLowerCase(), '127.0.0.1', 'localhost', '[::1]', ...lanAddresses(), ...extraHosts]
  return [
    ...new Set(
      hosts.filter(Boolean).map((host) => `${scheme}://${String(host).toLowerCase().replace(/\/+$/, '')}:${port}`),
    ),
  ]
}

export function assertOrigin(origin) {
  let parsed
  try {
    parsed = new URL(origin)
  } catch {
    fail(`invalid origin: ${origin}`)
  }
  if (parsed.origin !== origin) fail(`origin must be lowercase and have no trailing slash: ${origin}`)
  return origin
}

function canBind(port, host) {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.once('error', () => resolve(false))
    server.listen({ port, host, exclusive: true }, () => server.close(() => resolve(true)))
  })
}

export async function portIsFree(port) {
  // Windows permits a wildcard bind when another listener is already bound
  // to a specific interface. Check wildcard and the Hub/Runner local interfaces.
  const hosts = ['0.0.0.0', '127.0.0.1', ...(isWindows ? lanAddresses() : [])]
  for (const host of hosts) if (!(await canBind(port, host))) return false
  return true
}

export function checkPort(port, label) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) fail(`${label} must be an integer between 1024 and 65535`)
  if (port === 8788) fail(`${label} 8788 is reserved for the single-process deployment`)
  return port
}

export async function waitForPortsFree(ports, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs
  let busy = ports
  while (Date.now() < deadline) {
    busy = []
    for (const port of ports) if (!(await portIsFree(port))) busy.push(port)
    if (!busy.length) return
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
  fail(`port(s) still occupied after ${timeoutMs / 1000}s: ${busy.join(', ')}`)
}

export async function waitForPortListening(port, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!(await portIsFree(port))) return
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
  fail(`nothing is listening on 127.0.0.1:${port} after ${timeoutMs / 1000}s`)
}

export function requestLoopback(url, caPath, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url)
    if (parsed.hostname !== '127.0.0.1') fail('Health checks must target the local service')
    const client = parsed.protocol === 'https:' ? https : http
    const options = { host: parsed.hostname, port: parsed.port, path: parsed.pathname, timeout, agent: false }
    if (parsed.protocol === 'https:') {
      options.ca = caPath ? fs.readFileSync(caPath) : undefined
      options.rejectUnauthorized = true
    }
    const req = client.get(options, (response) => {
      const chunks = []
      let bytes = 0
      response.on('data', (chunk) => {
        bytes += chunk.length
        if (bytes > 65536) req.destroy(new Error('Invalid health response'))
        else chunks.push(chunk)
      })
      response.on('end', () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString() }))
      response.on('error', reject)
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
  })
}

/**
 * The Hub's own liveness endpoint. Deliberately `/api/hub` (public, no auth):
 * the auth-protected `/r/<runner>/api/health` needs a PIN login, which the
 * installer does not need to perform.
 */
export async function waitForHub({ port, tls, caPath, timeoutMs = 30_000 }) {
  const url = `${tls ? 'https' : 'http'}://127.0.0.1:${port}/api/hub`
  const deadline = Date.now() + timeoutMs
  let lastError
  while (Date.now() < deadline) {
    try {
      const response = await requestLoopback(url, caPath)
      const body = JSON.parse(response.body)
      if (response.status === 200 && body.mode === 'hub') return body
      lastError = new Error(`unexpected response ${response.status}: ${response.body}`)
    } catch (error) {
      lastError = error
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error(`Hub did not answer ${url} within ${timeoutMs / 1000}s: ${lastError?.message ?? 'unknown error'}`)
}
