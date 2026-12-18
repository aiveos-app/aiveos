import { WebSocket } from 'ws'
import { previewHtml, rewriteCss, rewriteModule } from './previewDocument.js'
import { execFile } from 'node:child_process'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { PreviewPortInfo } from '@aiveos/protocol'
import type { Config } from '../config.js'
import { requireAuth } from './guards.js'

const MIN_PREVIEW_PORT = 1024
const MAX_PREVIEW_PORT = 65535
const MAX_PREVIEW_BYTES = 14 * 1024 * 1024
const PREVIEW_TIMEOUT_MS = 12_000

function execTool(cmd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { encoding: 'utf8', timeout: 5_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true },
      (err, stdout) => {
        if (err) return resolve(null)
        resolve(stdout)
      },
    )
  })
}

function parseAddressPort(raw: string): { address: string; port: number } | null {
  const trimmed = raw.trim()
  const bracketed = trimmed.match(/^\[([^\]]+)\]:(\d+)$/)
  if (bracketed) {
    const port = Number(bracketed[2])
    return Number.isInteger(port) ? { address: bracketed[1], port } : null
  }
  const lastColon = trimmed.lastIndexOf(':')
  if (lastColon === -1) return null
  const port = Number(trimmed.slice(lastColon + 1))
  if (!Number.isInteger(port)) return null
  return { address: trimmed.slice(0, lastColon), port }
}

function isLocalBind(address: string): boolean {
  return (
    address === '127.0.0.1' ||
    address === '0.0.0.0' ||
    address === '::1' ||
    address === '::' ||
    address === '*' ||
    address === 'localhost'
  )
}

const OS_NOISE_PORTS = new Set([3389, 5040, 7680])
const EPHEMERAL_PORT_START = 49152

export async function discoverListeningPorts(excludePorts: ReadonlySet<number>): Promise<PreviewPortInfo[]> {
  const found = new Map<number, PreviewPortInfo>()
  const record = (port: number, address: string, pid?: number, processName?: string) => {
    if (port < MIN_PREVIEW_PORT || port >= EPHEMERAL_PORT_START) return
    if (excludePorts.has(port) || OS_NOISE_PORTS.has(port) || !isLocalBind(address)) return
    if (!found.has(port)) {
      found.set(port, {
        port,
        address,
        ...(pid ? { pid } : {}),
        ...(processName ? { process: processName } : {}),
      })
    }
  }

  if (process.platform === 'win32') {
    const out = await execTool('netstat', ['-ano', '-p', 'TCP'])
    if (out) {
      for (const line of out.split(/\r?\n/)) {
        const parts = line.trim().split(/\s+/)
        if (parts.length < 5 || parts[0].toUpperCase() !== 'TCP') continue
        if (parts[3].toUpperCase() !== 'LISTENING') continue
        const parsed = parseAddressPort(parts[1])
        const pid = Number(parts[4])
        if (parsed) record(parsed.port, parsed.address, Number.isInteger(pid) ? pid : undefined)
      }
    }
  } else if (process.platform === 'darwin') {
    const out = await execTool('lsof', ['-iTCP', '-sTCP:LISTEN', '-P', '-n'])
    if (out) {
      for (const line of out.split(/\r?\n/).slice(1)) {
        const parts = line.trim().split(/\s+/)
        if (parts.length < 9) continue
        const proc = parts[0]
        const pid = Number(parts[1])
        const nameField = parts.find((p) => p.includes(':') && !p.startsWith('('))
        if (!nameField) continue
        const parsed = parseAddressPort(nameField)
        if (parsed) record(parsed.port, parsed.address, Number.isInteger(pid) ? pid : undefined, proc)
      }
    }
  } else {
    const out = (await execTool('ss', ['-ltnp'])) ?? (await execTool('netstat', ['-ltnp']))
    if (out) {
      for (const line of out.split(/\r?\n/)) {
        const match = line.match(/LISTEN\s+\d+\s+\d+\s+(\S+)\s+\S+(?:\s+users:\(\("([^"]+)",pid=(\d+))?/)
        if (match) {
          const parsed = parseAddressPort(match[1])
          if (parsed) record(parsed.port, parsed.address, match[3] ? Number(match[3]) : undefined, match[2])
        }
      }
    }
  }

  return [...found.values()].sort((a, b) => a.port - b.port)
}

function rewriteHtmlForPreview(html: string, prefix: string): string {
  // Rewrite root-absolute src="/..." and href="/..." (excluding protocol-relative "//...") BEFORE injecting <base>.
  let out = html.replace(/(src|href|action)=(["'])\/(?!\/)/gi, `$1=$2${prefix}/`)
  const baseTag = `<base href="${prefix}/">`
  if (/<head(?:\s[^>]*)?>/i.test(out)) {
    out = out.replace(/<head(?:\s[^>]*)?>/i, (m) => `${m}${baseTag}`)
  } else {
    out = `${baseTag}${out}`
  }
  return out
}

function reserved(config: Config) {
  const excludePorts = new Set<number>([
    config.port,
    config.codex.port,
    config.opencode.port,
    5900,
    5901,
    6800,
    6820,
    6900,
    6920,
    ...(process.env.AIVEOS_DEFAULT_RUNNER_CHILD === '1' ? [24770] : []),
  ])
  if (process.env.AIVEOS_HUB_URL) {
    try {
      const hubPort = Number(new URL(process.env.AIVEOS_HUB_URL).port)
      if (Number.isInteger(hubPort) && hubPort > 0) excludePorts.add(hubPort)
    } catch {
      // ignore malformed URL
    }
  }

  return excludePorts
}

export function openPreviewSocket(client: WebSocket, config: Config, port: number, suffix: string) {
  if (
    !Number.isInteger(port) ||
    port < MIN_PREVIEW_PORT ||
    port > MAX_PREVIEW_PORT ||
    reserved(config).has(port) ||
    !suffix.startsWith('/')
  )
    return client.close(1008)
  const target = new URL('ws://127.0.0.1:' + port + suffix)
  if (target.searchParams.get('__aiveos_loopback') === '6') target.hostname = '[::1]'
  target.searchParams.delete('__aiveos_loopback')
  const upstream = new WebSocket(target, 'vite-hmr', {
    maxPayload: 2 * 1024 * 1024,
    handshakeTimeout: 6000,
  })
  client.on('message', (data, binary) => {
    if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary })
  })
  upstream.on('message', (data, binary) => {
    if (client.readyState === WebSocket.OPEN) client.send(data, { binary })
  })
  client.once('close', () => upstream.close())
  upstream.once('error', () => client.close(1011))
  upstream.once('close', () => client.close())
}
export function registerPreviewSocket(app: FastifyInstance, config: Config) {
  app.get<{ Params: { port: string } }>(
    '/ws/preview/:port/*',
    { websocket: true, logLevel: 'silent', preHandler: requireAuth(config) },
    (socket, req) => {
      openPreviewSocket(
        socket,
        config,
        Number(req.params.port),
        req.url.slice(('/ws/preview/' + req.params.port).length),
      )
    },
  )
}

export function registerPreviewRoutes(app: FastifyInstance, config: Config) {
  const auth = { preHandler: requireAuth(config) }
  const excludePorts = reserved(config)
  app.get('/api/preview/ports', auth, async () => {
    const data = await discoverListeningPorts(excludePorts)
    return { data }
  })

  const proxyHandler = async (req: FastifyRequest<{ Params: { port: string; '*'?: string } }>, reply: FastifyReply) => {
    const port = Number(req.params.port)
    if (!Number.isInteger(port) || port < MIN_PREVIEW_PORT || port > MAX_PREVIEW_PORT) {
      return reply.code(400).send({ error: '端口必须在 1024–65535 之间。' })
    }
    reply
      .header('content-security-policy', "sandbox; default-src 'none'")
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'no-store')
    if (excludePorts.has(port)) return reply.code(403).send({ error: '不能预览系统服务端口。' })

    const subPath = req.params['*'] ?? ''
    const rawUrl = req.raw.url ?? ''
    const queryIdx = rawUrl.indexOf('?')
    const rawQuery = queryIdx >= 0 ? rawUrl.slice(queryIdx) : ''
    // Extract optional internal __prefix param (used when forwarded via Hub /r/:runner)
    const search = new URLSearchParams(rawQuery.startsWith('?') ? rawQuery.slice(1) : '')
    const prefixParam = search.get('__aiveos_prefix')
    if (prefixParam !== null) search.delete('__aiveos_prefix')
    const ipv6 = search.get('__aiveos_loopback') === '6'
    search.delete('__aiveos_loopback')
    const cleanQuery = search.toString() ? `?${search.toString()}` : ''

    const isolated = !!prefixParam && /^\/api\/preview-app\/[0-9a-f]{48}$/.test(prefixParam)
    const mountPrefix = isolated
      ? prefixParam
      : prefixParam && /^\/r\/[a-zA-Z0-9_-]{1,64}\/api\/preview\/\d+$/.test(prefixParam)
        ? prefixParam
        : `/api/preview/${port}`

    // Redirect `/api/preview/3000` (without trailing slash) to `/api/preview/3000/` so relative paths resolve properly.
    if (!subPath && !rawUrl.split('?')[0].endsWith('/')) {
      return reply
        .header('cache-control', 'no-store')
        .code(302)
        .header('location', `${mountPrefix}/${cleanQuery}`)
        .send()
    }

    const rawPath = rawUrl.split('?')[0].replace(/^\/api\/preview\/\d+\/?/, '')
    const host = isolated && ipv6 ? '[::1]' : '127.0.0.1'
    const targetUrl = `http://${host}:${port}/${rawPath}${cleanQuery}`
    const headers: Record<string, string> = {}
    if (typeof req.headers.accept === 'string') headers.accept = req.headers.accept
    if (typeof req.headers['content-type'] === 'string') headers['content-type'] = req.headers['content-type']

    let body: BodyInit | undefined
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.body !== undefined) {
      if (isolated) {
        const data = req.body as { mime?: string; value?: unknown }
        if (data?.mime === 'text/plain' || data?.mime === 'application/x-www-form-urlencoded') {
          headers['content-type'] = data.mime
          body = String(data.value)
        } else {
          headers['content-type'] = 'application/json'
          body = JSON.stringify(data?.value)
        }
      } else if (Buffer.isBuffer(req.body)) body = new Uint8Array(req.body)
      else if (typeof req.body === 'string') body = req.body
      else body = JSON.stringify(req.body)
    }

    let upstream: Response
    try {
      upstream = await fetch(targetUrl, {
        method: req.method,
        headers,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(PREVIEW_TIMEOUT_MS),
      })
    } catch (err) {
      if (err instanceof Error && err.name === 'TimeoutError') return reply.code(504).send({ error: '目标服务超时' })
      const msg = err instanceof Error ? err.message : '连接目标端口失败'
      return reply
        .header('cache-control', 'no-store')
        .code(502)
        .send({ error: `无法连接到本机端口 ${port}：${msg}` })
    }

    reply.header('x-aiveos-preview', '2')
    const contentType = upstream.headers.get('content-type') ?? 'application/octet-stream'
    const location = upstream.headers.get('location')
    if (location) {
      if (location.startsWith('/') && !location.startsWith('//')) {
        reply.header('location', `${mountPrefix}${location}`)
      } else {
        reply.header('location', location)
      }
    }
    reply.header('cache-control', 'no-store')
    reply.type(contentType)

    if (req.method === 'HEAD') {
      return reply.code(upstream.status).send()
    }

    const chunks: Buffer[] = []
    let bytes = 0
    if (upstream.body) {
      const reader = upstream.body.getReader()
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          bytes += value.length
          if (bytes > MAX_PREVIEW_BYTES) {
            await reader.cancel()
            return reply.code(502).send({ error: '预览响应体过大' })
          }
          chunks.push(Buffer.from(value))
        }
      } finally {
        reader.releaseLock()
      }
    }

    const payload = Buffer.concat(chunks)
    if (contentType.toLowerCase().includes('text/html')) {
      const rewritten = isolated
        ? await previewHtml(payload.toString('utf8'), mountPrefix)
        : rewriteHtmlForPreview(payload.toString('utf8'), mountPrefix)
      return reply.code(upstream.status).send(rewritten)
    }
    if (isolated && /(?:java|ecma)script/i.test(contentType)) {
      let source = await rewriteModule(payload.toString('utf8'), mountPrefix)
      if (rawPath === '@vite/client')
        source = source.replace(/(const base = )["']\/["']/g, '$1' + JSON.stringify(mountPrefix + '/'))
      return reply.code(upstream.status).send(source)
    }
    if (isolated && contentType.includes('text/css'))
      return reply.code(upstream.status).send(rewriteCss(payload.toString('utf8'), mountPrefix))
    return reply.code(upstream.status).send(payload)
  }

  app.route<{ Params: { port: string } }>({
    method: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
    url: '/api/preview/:port',
    ...auth,
    logLevel: 'silent',
    handler: proxyHandler,
  })

  app.route<{ Params: { port: string; '*': string } }>({
    method: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
    url: '/api/preview/:port/*',
    ...auth,
    logLevel: 'silent',
    handler: proxyHandler,
  })
}
