import http from 'node:http'
import Fastify from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'
import type { Config } from '../config.js'
import { allowedPath } from '../distributed/wire.js'
import { registerPreviewRoutes } from './preview.js'

const servers: http.Server[] = []

afterEach(async () => {
  while (servers.length) {
    const srv = servers.pop()!
    await new Promise<void>((resolve) => srv.close(() => resolve()))
  }
})

describe('port preview proxy', () => {
  it('allows preview and git/search paths in distributed wire allowlist', () => {
    expect(allowedPath('/api/git/status?root=/repo')).toBe(true)
    expect(allowedPath('/api/git/worktrees')).toBe(true)
    expect(allowedPath('/api/files/find?root=/repo&q=app')).toBe(true)
    expect(allowedPath('/api/files/search?root=/repo&q=foo')).toBe(true)
    expect(allowedPath('/api/preview/ports')).toBe(true)
    expect(allowedPath('/api/preview/5173/')).toBe(true)
    expect(allowedPath('/api/preview/5173/assets/app.js')).toBe(true)
    expect(allowedPath('/api/preview/80/')).toBe(false)
    expect(allowedPath('/api/preview/5173/../secret')).toBe(false)
  })

  it('proxies loopback HTTP HTML and rewrites base & root-absolute asset URLs', async () => {
    const upstream = http.createServer((req, res) => {
      if (req.url === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end('<html><head><title>App</title></head><body><script src="/main.js"></script></body></html>')
      } else {
        res.writeHead(200, { 'content-type': 'text/javascript' })
        res.end('console.log("ok")')
      }
    })
    servers.push(upstream)
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
    const addr = upstream.address()
    if (!addr || typeof addr === 'string') throw new Error('expected TCP port')

    const app = Fastify()
    const config = {
      port: 5800,
      authDisabled: true,
      codex: { port: 6800 },
      opencode: { port: 6820 },
    } as unknown as Config
    registerPreviewRoutes(app, config)

    const res = await app.inject({ method: 'GET', url: `/api/preview/${addr.port}/` })
    expect(res.statusCode).toBe(200)
    expect(res.body).toContain(`<base href="/api/preview/${addr.port}/">`)
    expect(res.body).toContain(`src="/api/preview/${addr.port}/main.js"`)

    const js = await app.inject({ method: 'GET', url: `/api/preview/${addr.port}/main.js` })
    expect(js.statusCode).toBe(200)
    expect(js.body).toBe('console.log("ok")')

    const badPort = await app.inject({ method: 'GET', url: '/api/preview/80/' })
    expect(badPort.statusCode).toBe(400)
    await app.close()
  })
})
