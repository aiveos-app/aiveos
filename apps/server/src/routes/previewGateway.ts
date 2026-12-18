import { randomBytes } from 'node:crypto'
import type { FastifyInstance, FastifyReply } from 'fastify'
import type { WebSocket } from 'ws'
import { COOKIE_NAME, verifySession } from '../auth/jwt.js'
import type { Config } from '../config.js'
import { allowedPath } from '../distributed/wire.js'
import { requireAuth } from './guards.js'
import { openPreviewSocket } from './preview.js'

interface Relay {
  request(
    method: string,
    path: string,
    body?: string,
  ): Promise<{ status: number; headers: Record<string, string>; body: string }>
  open(socket: WebSocket, path: string): void
}
interface Lease {
  runner: string
  port: number
  ipv6: boolean
  session?: string
  expires: number
  sockets: Set<WebSocket>
}
const ttl = 30 * 60_000

// Also protect direct navigation and old clients. A sandbox attribute alone
// would not protect a tab opened outside the workbench.
export function isolatePreview(reply: FastifyReply, mount?: string) {
  // Limit sandbox resource requests to this lease. Do not use 'self' here:
  // its path would also include the rest of the Hub API.
  const host = reply.request.headers.host ?? ''
  const valid = /^[a-z0-9.\-[\]:]+$/i.test(host) && /^\/api\/preview-app\/[0-9a-f]{48}$/.test(mount ?? '')
  const resources = valid ? `http://${host}${mount}/ https://${host}${mount}/` : "'none'"
  const sockets = valid
    ? `ws://${host}${mount?.replace('/api/', '/ws/')}/ wss://${host}${mount?.replace('/api/', '/ws/')}/`
    : "'none'"
  reply
    .header('cache-control', 'private, no-store')
    .header('x-content-type-options', 'nosniff')
    .header('referrer-policy', 'no-referrer')
    .header(
      'content-security-policy',
      mount && valid
        ? [
            'sandbox allow-scripts allow-forms',
            "default-src 'none'",
            "frame-ancestors 'self'",
            "script-src 'unsafe-inline' 'unsafe-eval' " + resources,
            "style-src 'unsafe-inline' " + resources,
            'img-src data: blob: ' + resources,
            'font-src data: ' + resources,
            'media-src blob: ' + resources,
            'connect-src ' + resources + ' ' + sockets,
            'base-uri ' + resources,
            'form-action ' + resources,
          ].join('; ')
        : "sandbox; default-src 'none'; frame-ancestors 'self'",
    )
    .header('permissions-policy', 'camera=(), microphone=(), geolocation=()')
}
function failure(reply: FastifyReply, status: number, message: string) {
  const label = JSON.stringify(message).replaceAll('<', '\\u003c')
  return reply
    .code(status)
    .type('text/html')
    .send(
      `<!doctype html><meta charset="utf-8"><p id="error"></p><script>document.getElementById('error').textContent=${label};parent.postMessage({type:'aiveos-preview',kind:'error',reason:${label}},location.origin)</script>`,
    )
}

export function registerPreviewGateway(app: FastifyInstance, config: Config, relay?: (runner: string) => Relay) {
  const leases = new Map<string, Lease>()
  function drop(key: string) {
    for (const socket of leases.get(key)?.sockets ?? []) socket.close(1008, 'preview expired')
    leases.delete(key)
  }
  function lookup(key: string) {
    const lease = leases.get(key)
    if (!lease) return
    if (lease.expires <= Date.now() || (!config.authDisabled && !verifySession(config, lease.session))) {
      drop(key)
      return
    }
    return lease
  }
  const timer = setInterval(() => {
    for (const key of leases.keys()) lookup(key)
  }, 15000).unref()
  app.addHook('onClose', async () => {
    clearInterval(timer)
    for (const key of leases.keys()) drop(key)
  })
  app.post<{ Body: { runner?: string; port: number; ipv6?: boolean } }>(
    '/api/preview-session',
    { preHandler: requireAuth(config) },
    async (req, reply) => {
      if (req.headers.origin === 'null') return reply.code(403).send()
      const { runner = '', port } = req.body ?? {}
      if (
        typeof runner !== 'string' ||
        !Number.isInteger(port) ||
        port < 1024 ||
        port > 65535 ||
        (port === config.port && !relay)
      )
        return reply.code(400).send({ error: '请选择有效的开发服务端口' })
      if (relay) relay(runner)
      if (leases.size >= 256) drop(leases.keys().next().value!)
      const key = randomBytes(24).toString('hex')
      leases.set(key, {
        runner,
        port,
        ipv6: req.body.ipv6 === true,
        session: req.cookies?.[COOKIE_NAME],
        expires: Date.now() + ttl,
        sockets: new Set(),
      })
      return reply.header('cache-control', 'no-store').send({ mount: '/api/preview-app/' + key, ttl })
    },
  )
  app.register(async (mounts) => {
    mounts.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_request, text, done) =>
      done(null, text),
    )
    mounts.route<{ Params: { key: string; '*': string } }>({
      method: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      url: '/api/preview-app/:key/*',
      logLevel: 'silent',
      onRequest: async (req, reply) => {
        isolatePreview(reply, '/api/preview-app/' + req.params.key)
        // No cookies or credentialed CORS. Only sandboxed documents use this mount.
        if (req.headers.origin && req.headers.origin !== 'null') return reply.code(403).send()
        reply
          .header('access-control-allow-origin', 'null')
          .header('access-control-allow-methods', 'GET,HEAD,POST,PUT,PATCH,DELETE')
          .header('access-control-allow-headers', 'content-type')
      },
      handler: async (req, reply) => {
        const { key } = req.params
        const lease = lookup(key)
        if (!lease) return failure(reply, 410, '预览授权已过期，请重新加载')
        if (req.method === 'OPTIONS') return reply.code(204).send()
        const prefix = '/api/preview-app/' + key
        const raw = req.raw.url ?? ''
        if (!raw.startsWith(prefix + '/')) return reply.code(400).send()
        const sub = raw.slice(prefix.length)
        const query = new URLSearchParams(sub.split('?').slice(1).join('?'))
        query.set('__aiveos_prefix', prefix)
        query.set('__aiveos_loopback', lease.ipv6 ? '6' : '4')
        const path = '/api/preview/' + lease.port + sub.split('?')[0] + '?' + query
        if (!allowedPath(path)) return failure(reply, 400, '不支持此预览路径')
        // The Runner tunnel transports JSON. Keep request bodies as data and
        // never forward Hub headers, cookies or credentials.
        const mime = req.headers['content-type']?.split(';')[0].trim().toLowerCase()
        const payload = req.body === undefined ? undefined : JSON.stringify({ mime, value: req.body })
        try {
          const response = relay
            ? await relay(lease.runner).request(
                req.method,
                path,
                payload ? Buffer.from(payload).toString('base64') : undefined,
              )
            : null
          const local = response
            ? null
            : await app.inject({
                method: req.method as 'GET',
                url: path,
                headers: payload ? { 'content-type': 'application/json' } : {},
                cookies: lease.session ? { [COOKIE_NAME]: lease.session } : {},
                payload,
              })
          const status = response?.status ?? local!.statusCode
          const headers = response?.headers ?? local!.headers
          const body = response ? Buffer.from(response.body, 'base64') : local!.rawPayload
          if (headers['x-aiveos-preview'] !== '2') {
            if (status === 502 || status === 504)
              return failure(
                reply,
                status,
                status === 504 ? '开发服务响应超时' : '无法连接到执行机的端口 ' + lease.port + '，请确认服务已启动',
              )
            return failure(
              reply,
              400,
              status === 403 ? '此端口由执行机保留，请选择其他端口' : '执行机不支持隔离预览，请先升级执行机',
            )
          }
          const location = headers.location
          if (location) {
            const dest = new URL(String(location), 'http://preview.invalid' + prefix + sub)
            if (dest.origin !== 'http://preview.invalid' || !dest.pathname.startsWith(prefix + '/'))
              return failure(reply, 403, '预览阻止了跨服务重定向')
            reply.header('location', dest.pathname + dest.search + dest.hash)
          }
          const type = String(headers['content-type'] ?? 'application/octet-stream')
          if (req.headers['sec-fetch-dest'] === 'iframe' && !type.includes('text/html')) {
            const text = body.toString('utf8', 0, 65536).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
            return reply
              .code(status)
              .type('text/html')
              .send(
                `<!doctype html><meta charset="utf-8"><pre style="white-space:pre-wrap">${text}</pre><script>parent.postMessage({type:'aiveos-preview',kind:'ready'},location.origin)</script>`,
              )
          }
          return reply.code(status).type(type).send(body)
        } catch {
          return failure(reply, 502, '执行机连接中断，请检查执行机后重试')
        }
      },
    })
  })
  app.get<{ Params: { key: string; '*': string } }>(
    '/ws/preview-app/:key/*',
    { websocket: true, logLevel: 'silent' },
    (socket, req) => {
      const lease = lookup(req.params.key)
      if (!lease || req.headers.origin !== 'null' || socket.protocol !== 'vite-hmr' || lease.sockets.size >= 4)
        return socket.close(1008)
      const raw = (req.raw.url ?? '').slice(('/ws/preview-app/' + req.params.key).length)
      if (!raw.startsWith('/') || raw.startsWith('//')) return socket.close(1008)
      const target = new URL(raw, 'http://preview.invalid')
      target.searchParams.set('__aiveos_loopback', lease.ipv6 ? '6' : '4')
      const suffix = target.pathname + target.search
      const path = '/ws/preview/' + lease.port + suffix
      if (!allowedPath(path, true)) return socket.close(1008)
      lease.sockets.add(socket)
      socket.once('close', () => lease.sockets.delete(socket))
      try {
        if (relay) relay(lease.runner).open(socket, path)
        else openPreviewSocket(socket, config, lease.port, suffix)
      } catch {
        socket.close(1013)
      }
    },
  )
  return (session: string | undefined, all: boolean) => {
    for (const [key, l] of leases) if (all || l.session === session) drop(key)
  }
}
