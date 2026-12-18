import http from 'node:http'
import cookie from '@fastify/cookie'
import websocket from '@fastify/websocket'
import Fastify from 'fastify'
import { COOKIE_NAME, signSession } from '../auth/jwt.js'
import { registerPreviewGateway } from './previewGateway.js'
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
    expect(allowedPath('/api/git/stage-hunk')).toBe(true)
    expect(allowedPath('/api/git/worktree-target')).toBe(true)
    expect(allowedPath('/ws/preview/5173/?token=test', true)).toBe(true)
    expect(allowedPath('/ws/preview/5173/../terminal', true)).toBe(false)
    expect(allowedPath('/api/preview-session')).toBe(false)
    expect(allowedPath('/api/git/worktrees')).toBe(true)
    expect(allowedPath('/api/files/find?root=/repo&q=app')).toBe(true)
    expect(allowedPath('/api/files/search?root=/repo&q=foo')).toBe(true)
    expect(allowedPath('/api/preview/ports')).toBe(true)
    expect(allowedPath('/api/preview/5173/')).toBe(true)
    expect(allowedPath('/api/preview/5173/assets/app.js')).toBe(true)
    expect(allowedPath('/api/preview/80/')).toBe(false)
    expect(allowedPath('/api/preview/5173/../secret')).toBe(false)
  })

  it('isolates the app from the workbench and relays modules, API data and local redirects', async () => {
    const seen: string[] = []
    const upstream = http.createServer((req, res) => {
      seen.push([req.url, req.headers.cookie, req.headers.authorization].join('|'))
      if (req.url === '/') {
        res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'private=value' })
        res.end('<!doctype html><head><link href="/a.css"></head><script type="module">import "/app.js"</script>')
      } else if (req.url === '/app.js') {
        res.writeHead(200, { 'content-type': 'text/javascript' })
        res.end('import {a} from "/lib/a.js";import("/lazy.js");fetch("/data")')
      } else if (req.url === '/a.css') {
        res.writeHead(200, { 'content-type': 'text/css' })
        res.end('div{background:url(/image.png)}')
      } else if (req.url === '/go' || req.url === '/other') {
        res.writeHead(302, { location: req.url === '/go' ? '/details' : 'https://example.invalid/' })
        res.end()
      } else {
        res.writeHead(200, { 'content-type': 'application/json' })
        req.pipe(res)
      }
    })
    servers.push(upstream)
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
    const addr = upstream.address()
    if (!addr || typeof addr === 'string') throw new Error('missing TCP port')
    const config = {
      port: 5800,
      authDisabled: false,
      secret: 'test-preview-only',
      sessionVersion: 1,
      sessionTtlMs: 3600000,
      codex: { port: 6800 },
      opencode: { port: 6820 },
    } as unknown as Config
    const app = Fastify()
    await app.register(cookie)
    await app.register(websocket)
    registerPreviewRoutes(app, config)
    const revoke = registerPreviewGateway(app, config)
    const token = signSession(config).token
    const cookies = { [COOKIE_NAME]: token }
    const create = (port: number) =>
      app.inject({ method: 'POST', url: '/api/preview-session', cookies, payload: { port } })
    try {
      expect(
        (await app.inject({ method: 'POST', url: '/api/preview-session', payload: { port: addr.port } })).statusCode,
      ).toBe(401)
      expect((await create(80)).statusCode).toBe(400)
      const { mount } = (await create(addr.port)).json()
      expect(mount).toMatch(/^\/api\/preview-app\/[0-9a-f]{48}$/)
      const html = await app.inject({ url: mount + '/', cookies, headers: { authorization: 'Bearer never-forward' } })
      expect(html.statusCode).toBe(200)
      expect(html.headers['content-security-policy']).toContain('sandbox allow-scripts')
      expect(html.headers['content-security-policy']).not.toContain('allow-same-origin')
      expect(html.headers['set-cookie']).toBeUndefined()
      expect(html.headers['referrer-policy']).toBe('no-referrer')
      expect(html.body).toContain(mount + '/app.js')
      expect(html.body).toContain(mount + '/a.css')
      expect(html.body).not.toContain(token)
      expect(html.body).toContain("notify('scroll'")
      expect(html.body).toContain('height:innerHeight')
      expect(seen).toEqual(['/||'])
      const fromApp = { origin: 'null' }
      const js = await app.inject({ url: mount + '/app.js', headers: fromApp })
      expect(js.body).toContain(mount + '/lib/a.js')
      expect(js.body).toContain(mount + '/lazy.js')
      expect(js.headers['access-control-allow-origin']).toBe('null')
      expect(js.headers['access-control-allow-credentials']).toBeUndefined()
      expect(
        (await app.inject({ url: mount + '/app.js', headers: { origin: 'https://example.invalid' } })).statusCode,
      ).toBe(403)
      expect((await app.inject({ url: mount + '/a.css' })).body).toContain(mount + '/image.png')
      expect((await app.inject({ url: mount + '/go' })).headers.location).toBe(mount + '/details')
      expect((await app.inject({ url: mount + '/other' })).statusCode).toBe(403)
      const data = await app.inject({
        url: mount + '/data?x=1',
        method: 'POST',
        headers: fromApp,
        payload: { value: 128 },
      })
      expect(data.json()).toEqual({ value: 128 })
      expect(seen.at(-1)).toBe('/data?x=1||')
      for (const mime of ['application/x-www-form-urlencoded', 'text/plain']) {
        const form = await app.inject({
          url: mount + '/form',
          method: 'POST',
          headers: { ...fromApp, 'content-type': mime },
          payload: 'name=a%20b',
        })
        expect(form.body).toBe('name=a%20b')
      }
      const reserved = (await create(6800)).json()
      expect((await app.inject({ url: reserved.mount + '/' })).statusCode).toBe(400)
      revoke(token, false)
      expect((await app.inject({ url: mount + '/' })).statusCode).toBe(410)
      const next = (await create(addr.port)).json()
      config.sessionVersion++
      expect((await app.inject({ url: next.mount + '/' })).statusCode).toBe(410)
    } finally {
      await app.close()
    }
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
    expect(res.headers['content-security-policy']).toContain("sandbox; default-src 'none'")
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
