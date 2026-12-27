/**
 * HTTP/HTTPS transport layer for release downloads: curl, Node http/https,
 * Windows PowerShell proxy fallback, low-speed circuit breaking, and HTML/login guards.
 *
 * Deliberately dependency-free: packaged with deploy/manager.mjs.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fail, hasCommand, isWindows } from './common.mjs'

export const DEFAULT_LOW_SPEED_TIME_MS = 15_000

export const isLocalHost = (url) => ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)

export function trustedUrl(value, { allowHttpTest = false } = {}) {
  const url = new URL(value)
  if (
    (url.protocol !== 'https:' && !(allowHttpTest && url.protocol === 'http:' && isLocalHost(url))) ||
    url.username ||
    url.password ||
    url.hash
  ) {
    fail('Invalid HTTPS release URL')
  }
  return url
}

export function isHtmlContentType(contentType) {
  return /^\s*(?:text\/html|application\/xhtml\+xml)\b/i.test(String(contentType ?? ''))
}

export function isLoginRedirect(url) {
  return /(?:^|\/)(?:login|signin|sign_in)(?:\/|$)/i.test(url.pathname)
}

function combineSignals(timeoutMs, externalSignal) {
  const timeout = AbortSignal.timeout(timeoutMs)
  return externalSignal ? AbortSignal.any([timeout, externalSignal]) : timeout
}

async function nodeRequest(url, { timeout = 30_000, connectTimeout = 15_000, signal, allowHttpTest = false } = {}) {
  let current = trustedUrl(url, { allowHttpTest })
  const combined = combineSignals(timeout, signal)
  for (let count = 0; count <= 5; count++) {
    const response = await new Promise((resolve, reject) => {
      const client = current.protocol === 'https:' ? https : http
      const req = client.get(
        current,
        {
          signal: combined,
          timeout: Math.min(timeout, connectTimeout),
          headers: { Connection: 'close', 'User-Agent': 'AiveOS-Manager/2' },
        },
        resolve,
      )
      req.on('timeout', () => req.destroy(new Error('feed_unreachable: connection timed out')))
      req.on('error', reject)
    })
    if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
      const location = response.headers.location
      response.destroy()
      if (!location) fail('Invalid download redirect')
      const next = trustedUrl(new URL(location, current), { allowHttpTest })
      if (isLoginRedirect(next)) fail('feed_unreachable: mirror redirected to login page')
      current = next
      continue
    }
    if (response.statusCode !== 200) {
      response.destroy()
      fail(`feed_unreachable: HTTP ${response.statusCode}`)
    }
    if (isHtmlContentType(response.headers['content-type'])) {
      response.destroy()
      fail('feed_unreachable: mirror returned HTML instead of release asset')
    }
    return response
  }
  fail('Too many download redirects')
}

async function pipeWithSpeedGuard(response, destination, { minSpeedBytes = 0, lowSpeedTimeMs = 15_000, signal } = {}) {
  let windowBytes = 0
  let lowSpeedMs = 0
  const tickMs = 2000
  const watch =
    minSpeedBytes > 0 && lowSpeedTimeMs > 0
      ? setInterval(() => {
          const bps = windowBytes / (tickMs / 1000)
          windowBytes = 0
          if (bps < minSpeedBytes) {
            lowSpeedMs += tickMs
            if (lowSpeedMs >= lowSpeedTimeMs) {
              response.destroy(new Error('feed_unreachable: slow download'))
            }
          } else {
            lowSpeedMs = 0
          }
        }, tickMs)
      : null
  watch?.unref?.()
  const onAbort = () => response.destroy(new Error('feed_unreachable: download aborted'))
  signal?.addEventListener('abort', onAbort, { once: true })
  response.on('data', (chunk) => {
    windowBytes += chunk.length
  })
  try {
    await pipeline(response, fs.createWriteStream(destination, { flags: 'wx', mode: 0o600 }))
  } finally {
    if (watch) clearInterval(watch)
    signal?.removeEventListener('abort', onAbort)
  }
}

function runAsyncCommand(command, args, { timeout, signal, env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: env ?? process.env,
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const done = (fn, value) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      fn(value)
    }
    const onAbort = () => {
      try {
        child.kill()
      } catch {
        // Ignore kill races.
      }
      done(reject, new Error('feed_unreachable: download aborted'))
    }
    const timer =
      timeout > 0
        ? setTimeout(() => {
            try {
              child.kill()
            } catch {
              // Ignore kill races.
            }
            done(reject, new Error('feed_unreachable: download timed out'))
          }, timeout)
        : null
    timer?.unref?.()
    if (signal?.aborted) return onAbort()
    signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('error', (error) => done(reject, error))
    child.on('close', (status) => done(resolve, { status, stdout, stderr }))
  })
}

async function curlDownload(
  url,
  destination,
  {
    timeout = 30_000,
    connectTimeout = 10_000,
    minSpeedBytes = 0,
    lowSpeedTimeMs = 15_000,
    retries = 0,
    signal,
    allowHttpTest = false,
  } = {},
) {
  let current = trustedUrl(url, { allowHttpTest })
  const deadline = Date.now() + timeout
  for (let count = 0; count <= 5; count++) {
    const remaining = Math.ceil((deadline - Date.now()) / 1000)
    if (remaining <= 0) fail('feed_unreachable: download timed out')
    const curlArgs = [
      '--disable',
      '--silent',
      '--show-error',
      '--fail',
      '--proto',
      '=https',
      '--connect-timeout',
      String(Math.max(1, Math.ceil(connectTimeout / 1000))),
      '--max-time',
      String(remaining),
      ...(retries > 0 ? ['--retry', String(retries), '--retry-max-time', String(remaining)] : []),
      ...(minSpeedBytes > 0 && lowSpeedTimeMs > 0
        ? [
            '--speed-limit',
            String(minSpeedBytes),
            '--speed-time',
            String(Math.max(1, Math.ceil(lowSpeedTimeMs / 1000))),
          ]
        : []),
      '--user-agent',
      'AiveOS-Manager/2',
      '--output',
      destination,
      '--write-out',
      '%{http_code}\n%{redirect_url}\n%{content_type}',
      current.href,
    ]
    const result = await runAsyncCommand('curl', curlArgs, { timeout: remaining * 1000 + 2000, signal })
    const [statusText, location, contentType] = result.stdout.trim().split(/\r?\n/)
    const status = Number(statusText)
    if (result.status !== 0) {
      fs.rmSync(destination, { force: true })
      if (status >= 400) fail(`feed_unreachable: HTTP ${status}`)
      fail(`feed_unreachable: curl download failed (exit ${result.status})`)
    }
    if ([301, 302, 303, 307, 308].includes(status)) {
      fs.rmSync(destination, { force: true })
      if (!location) fail('Invalid download redirect')
      const next = trustedUrl(new URL(location, current), { allowHttpTest })
      if (isLoginRedirect(next)) fail('feed_unreachable: mirror redirected to login page')
      current = next
      continue
    }
    if (status !== 200) {
      fs.rmSync(destination, { force: true })
      fail(`feed_unreachable: HTTP ${status}`)
    }
    if (isHtmlContentType(contentType)) {
      fs.rmSync(destination, { force: true })
      fail('feed_unreachable: mirror returned HTML instead of release asset')
    }
    return
  }
  fail('Too many download redirects')
}

async function windowsDownload(
  url,
  destination,
  { timeout = 30_000, connectTimeout = 15_000, signal, allowHttpTest = false } = {},
) {
  trustedUrl(url, { allowHttpTest })
  const script = `
$ErrorActionPreference = 'Stop'
$next = [uri]$env:AIVEOS_DOWNLOAD_URL
$connectTimeout = [int]$env:AIVEOS_CONNECT_TIMEOUT
$readTimeout = [int]$env:AIVEOS_READ_TIMEOUT
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
for ($i = 0; $i -le 5; $i++) {
  if ($next.Scheme -ne 'https' -or $next.UserInfo -or $next.Fragment) { throw 'Invalid HTTPS redirect' }
  if ($next.AbsolutePath -match '(^|/)(login|signin|sign_in)(/|$)') { throw 'Mirror redirected to login page' }
  $request = [Net.WebRequest]::Create($next)
  $request.AllowAutoRedirect = $false
  $request.Timeout = $connectTimeout
  $request.ReadWriteTimeout = $readTimeout
  $request.UserAgent = 'AiveOS-Manager/2'
  $response = $request.GetResponse()
  try {
    if ([int]$response.StatusCode -in @(301,302,303,307,308)) {
      if (!$response.Headers['Location']) { throw 'Invalid download redirect' }
      $next = [uri]::new($next, $response.Headers['Location'])
      continue
    }
    if ([int]$response.StatusCode -ne 200) { throw 'Download failed' }
    if ($response.ContentType -match '^\\s*(text/html|application/xhtml\\+xml)\\b') { throw 'Mirror returned HTML' }
    $output = [IO.File]::Open($env:AIVEOS_DOWNLOAD_FILE, [IO.FileMode]::CreateNew)
    try { $response.GetResponseStream().CopyTo($output) } finally { $output.Dispose() }
    exit 0
  } finally { $response.Dispose() }
}
throw 'Too many download redirects'
`
  const result = await runAsyncCommand('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    timeout,
    signal,
    env: {
      ...process.env,
      AIVEOS_DOWNLOAD_URL: url,
      AIVEOS_DOWNLOAD_FILE: destination,
      AIVEOS_CONNECT_TIMEOUT: String(Math.min(timeout, connectTimeout)),
      AIVEOS_READ_TIMEOUT: String(Math.min(timeout, 30_000)),
    },
  })
  if (result.status !== 0) {
    fs.rmSync(destination, { force: true })
    fail('feed_unreachable: Windows system proxy download failed')
  }
}

export async function downloadUrl(
  url,
  destination,
  {
    timeout = 30_000,
    connectTimeout = 10_000,
    minSpeedBytes = 0,
    lowSpeedTimeMs = DEFAULT_LOW_SPEED_TIME_MS,
    retries = 0,
    signal,
    allowHttpTest = false,
  } = {},
) {
  const httpsDownload = trustedUrl(url, { allowHttpTest }).protocol === 'https:'
  if (!isWindows && httpsDownload && hasCommand('curl')) {
    await curlDownload(url, destination, {
      timeout,
      connectTimeout,
      minSpeedBytes,
      lowSpeedTimeMs,
      retries,
      signal,
      allowHttpTest,
    })
    return
  }
  const useFallback = isWindows && httpsDownload
  try {
    const response = await nodeRequest(url, {
      timeout: useFallback ? Math.min(timeout, 15_000) : timeout,
      connectTimeout,
      signal,
      allowHttpTest,
    })
    await pipeWithSpeedGuard(response, destination, { minSpeedBytes, lowSpeedTimeMs, signal })
  } catch (error) {
    fs.rmSync(destination, { force: true })
    if (signal?.aborted) throw error
    if (!useFallback || error.message.startsWith('feed_unreachable: HTTP')) throw error
    await windowsDownload(url, destination, { timeout, connectTimeout, signal, allowHttpTest })
  }
}

export async function fetchBuffer(url, options = {}) {
  const { timeout = 20_000, connectTimeout = 10_000, maxBytes = 1024 * 1024, signal, allowHttpTest = false } = options
  const temp = fs.mkdtempSync(path.join(options.tempDir ?? os.tmpdir(), 'aiveos-fetch-'))
  try {
    const file = path.join(temp, 'payload')
    try {
      await downloadUrl(url, file, { timeout, connectTimeout, signal, allowHttpTest })
    } catch (error) {
      fail(`feed_unreachable: download failed (${error.message})`)
    }
    if (fs.statSync(file).size > maxBytes) fail('feed_invalid: oversized metadata payload')
    return fs.readFileSync(file)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
}
