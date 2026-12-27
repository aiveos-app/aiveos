import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import zlib from 'node:zlib'
import Fastify from 'fastify'
import fastifyStatic from '@fastify/static'
import { afterEach, describe, expect, it } from 'vitest'
import { isCompressibleContentType, registerCompression, staticAssetHeaders } from './compression.js'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('HTTP compression plugin', () => {
  it('identifies compressible vs non-compressible MIME types', () => {
    expect(isCompressibleContentType('application/json; charset=utf-8')).toBe(true)
    expect(isCompressibleContentType('application/manifest+json')).toBe(true)
    expect(isCompressibleContentType('application/javascript')).toBe(true)
    expect(isCompressibleContentType('text/javascript; charset=utf-8')).toBe(true)
    expect(isCompressibleContentType('text/html')).toBe(true)
    expect(isCompressibleContentType('image/svg+xml')).toBe(true)

    expect(isCompressibleContentType('text/event-stream')).toBe(false)
    expect(isCompressibleContentType('text/event-stream; charset=utf-8')).toBe(false)
    expect(isCompressibleContentType('image/png')).toBe(false)
    expect(isCompressibleContentType('video/mp4')).toBe(false)
    expect(isCompressibleContentType('audio/mpeg')).toBe(false)
    expect(isCompressibleContentType('application/octet-stream')).toBe(false)
    expect(isCompressibleContentType('application/zip')).toBe(false)
    expect(isCompressibleContentType('application/gzip')).toBe(false)
  })

  it('compresses JSON payloads >= 1024 bytes with brotli or gzip and negotiates q-values', async () => {
    const app = Fastify()
    registerCompression(app)
    const large = { items: Array.from({ length: 120 }, (_, i) => `item-${i}-compressible-text`) }
    app.get('/large', async () => large)
    app.get('/small', async () => ({ ok: true }))
    app.get('/sse', async (_req, reply) => {
      reply.type('text/event-stream').send(`data: ${'x'.repeat(2048)}\n\n`)
    })
    app.get('/png', async (_req, reply) => {
      reply.type('image/png').send(Buffer.alloc(4096, 1))
    })
    app.get('/precompressed', async (_req, reply) => {
      const body = zlib.gzipSync(Buffer.from('a'.repeat(2048)))
      reply.header('content-encoding', 'gzip').type('text/plain').send(body)
    })
    app.get('/no-content', async (_req, reply) => reply.code(204).send())
    app.get('/partial', async (_req, reply) => reply.code(206).type('text/plain').send('a'.repeat(2048)))
    await app.ready()

    try {
      // Brotli preferred over gzip
      const brRes = await app.inject({ url: '/large', headers: { 'accept-encoding': 'gzip, deflate, br' } })
      expect(brRes.statusCode).toBe(200)
      expect(brRes.headers['content-encoding']).toBe('br')
      expect(brRes.headers.vary).toContain('Accept-Encoding')
      expect(brRes.rawPayload.length).toBeLessThan(JSON.stringify(large).length)
      expect(JSON.parse(zlib.brotliDecompressSync(brRes.rawPayload).toString('utf8'))).toEqual(large)

      // Gzip when br is disabled (q=0)
      const gzRes = await app.inject({ url: '/large', headers: { 'accept-encoding': 'br;q=0, gzip;q=0.8' } })
      expect(gzRes.headers['content-encoding']).toBe('gzip')
      expect(JSON.parse(zlib.gunzipSync(gzRes.rawPayload).toString('utf8'))).toEqual(large)

      // Gzip preferred when gzip q > br q
      const gzPref = await app.inject({ url: '/large', headers: { 'accept-encoding': 'br;q=0.5, gzip;q=0.9' } })
      expect(gzPref.headers['content-encoding']).toBe('gzip')

      // Small payload skipped
      const smallRes = await app.inject({ url: '/small', headers: { 'accept-encoding': 'br, gzip' } })
      expect(smallRes.headers['content-encoding']).toBeUndefined()
      expect(smallRes.json()).toEqual({ ok: true })

      // SSE explicitly skipped
      const sseRes = await app.inject({ url: '/sse', headers: { 'accept-encoding': 'br, gzip' } })
      expect(sseRes.headers['content-encoding']).toBeUndefined()

      // Binary/image skipped
      const pngRes = await app.inject({ url: '/png', headers: { 'accept-encoding': 'br, gzip' } })
      expect(pngRes.headers['content-encoding']).toBeUndefined()
      expect(pngRes.rawPayload.length).toBe(4096)

      // Already encoded skipped
      const preRes = await app.inject({ url: '/precompressed', headers: { 'accept-encoding': 'br, gzip' } })
      expect(preRes.headers['content-encoding']).toBe('gzip')
      expect(zlib.gunzipSync(preRes.rawPayload).toString('utf8')).toBe('a'.repeat(2048))

      // 204 and 206 skipped
      const res204 = await app.inject({ url: '/no-content', headers: { 'accept-encoding': 'br, gzip' } })
      expect(res204.statusCode).toBe(204)
      expect(res204.headers['content-encoding']).toBeUndefined()

      const res206 = await app.inject({ url: '/partial', headers: { 'accept-encoding': 'br, gzip' } })
      expect(res206.statusCode).toBe(206)
      expect(res206.headers['content-encoding']).toBeUndefined()
    } finally {
      await app.close()
    }
  })

  it('compresses Readable streams and @fastify/static assets and applies staticAssetHeaders', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-compress-static-'))
    tempDirs.push(dir)
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true })
    const jsBody = `export const payload = ${JSON.stringify('hello-world-'.repeat(300))};\n`
    const htmlBody = `<!doctype html><html><body>${'x'.repeat(2048)}</body></html>`
    const tinyBody = 'console.log(1)\n'
    fs.writeFileSync(path.join(dir, 'assets', 'app-abc123.js'), jsBody, 'utf8')
    fs.writeFileSync(path.join(dir, 'assets', 'tiny-123.js'), tinyBody, 'utf8')
    fs.writeFileSync(path.join(dir, 'index.html'), htmlBody, 'utf8')

    const app = Fastify()
    registerCompression(app)
    await app.register(fastifyStatic, { root: dir, index: false, setHeaders: staticAssetHeaders })
    app.get('/stream', async (_req, reply) => {
      reply.type('text/plain')
      return Readable.from(['stream-chunk-'.repeat(200)])
    })
    app.get('/', (_req, reply) => reply.sendFile('index.html'))
    await app.ready()

    try {
      const assetRes = await app.inject({
        url: '/assets/app-abc123.js',
        headers: { 'accept-encoding': 'br, gzip' },
      })
      expect(assetRes.statusCode).toBe(200)
      expect(assetRes.headers['cache-control']).toBe('public, max-age=31536000, immutable')
      expect(assetRes.headers['content-encoding']).toBe('br')
      expect(assetRes.headers.vary).toContain('Accept-Encoding')
      expect(zlib.brotliDecompressSync(assetRes.rawPayload).toString('utf8')).toBe(jsBody)

      const tinyRes = await app.inject({
        url: '/assets/tiny-123.js',
        headers: { 'accept-encoding': 'br, gzip' },
      })
      expect(tinyRes.statusCode).toBe(200)
      expect(tinyRes.headers['cache-control']).toBe('public, max-age=31536000, immutable')
      expect(tinyRes.headers['content-encoding']).toBeUndefined()
      expect(tinyRes.body).toBe(tinyBody)

      const htmlRes = await app.inject({ url: '/', headers: { 'accept-encoding': 'gzip' } })
      expect(htmlRes.statusCode).toBe(200)
      expect(htmlRes.headers['cache-control']).toBe('no-cache')
      expect(htmlRes.headers['content-encoding']).toBe('gzip')
      expect(zlib.gunzipSync(htmlRes.rawPayload).toString('utf8')).toBe(htmlBody)

      const streamRes = await app.inject({ url: '/stream', headers: { 'accept-encoding': 'gzip' } })
      expect(streamRes.statusCode).toBe(200)
      expect(streamRes.headers['content-encoding']).toBe('gzip')
      expect(zlib.gunzipSync(streamRes.rawPayload).toString('utf8')).toBe('stream-chunk-'.repeat(200))
    } finally {
      await app.close()
    }
  })
})
