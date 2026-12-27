import path from 'node:path'
import { Readable } from 'node:stream'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import type { FastifyInstance, FastifyReply } from 'fastify'

const brotliCompressAsync = promisify(zlib.brotliCompress)
const gzipAsync = promisify(zlib.gzip)

const MIN_COMPRESS_BYTES = 1024
const BROTLI_OPTIONS: zlib.BrotliOptions = {
  params: {
    [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
  },
}
const GZIP_OPTIONS: zlib.ZlibOptions = {
  level: 6,
}

type Encoding = 'br' | 'gzip'

function negotiateEncoding(header: string | string[] | undefined): Encoding | null {
  if (!header) return null
  const raw = Array.isArray(header) ? header.join(',') : header
  let brQ = 0
  let gzipQ = 0
  let starQ = 0
  let brSeen = false
  let gzipSeen = false

  for (const part of raw.split(',')) {
    const segments = part.trim().split(';')
    const token = segments[0]?.trim().toLowerCase()
    if (!token) continue
    let q = 1
    for (let i = 1; i < segments.length; i++) {
      const segment = segments[i]
      if (!segment) continue
      const [key, value] = segment.split('=').map((s) => s.trim().toLowerCase())
      if (key === 'q' && value !== undefined) {
        const parsed = Number(value)
        if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) q = parsed
      }
    }
    if (token === 'br') {
      brSeen = true
      brQ = q
    } else if (token === 'gzip') {
      gzipSeen = true
      gzipQ = q
    } else if (token === '*') {
      starQ = q
    }
  }

  const effectiveBr = brSeen ? brQ : starQ
  const effectiveGzip = gzipSeen ? gzipQ : starQ
  if (effectiveBr <= 0 && effectiveGzip <= 0) return null
  if (effectiveBr >= effectiveGzip && effectiveBr > 0) return 'br'
  return effectiveGzip > 0 ? 'gzip' : null
}

export function isCompressibleContentType(contentType: string | number | string[] | undefined): boolean {
  if (!contentType) return false
  const raw = (Array.isArray(contentType) ? contentType[0] : String(contentType)) ?? ''
  const mime = raw.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  if (!mime || mime === 'text/event-stream') return false
  if (mime.startsWith('text/')) return true
  return (
    mime === 'application/json' ||
    mime.endsWith('+json') ||
    mime === 'application/javascript' ||
    mime === 'image/svg+xml'
  )
}

function appendVary(reply: FastifyReply, value: string): void {
  const existing = reply.getHeader('vary')
  if (!existing) {
    reply.header('vary', value)
    return
  }
  const current = Array.isArray(existing) ? existing.join(', ') : String(existing)
  const tokens = current.split(',').map((token) => token.trim().toLowerCase())
  if (!tokens.includes(value.toLowerCase())) {
    reply.header('vary', `${current}, ${value}`)
  }
}

function isReadableStream(payload: unknown): payload is Readable {
  return (
    payload !== null &&
    typeof payload === 'object' &&
    (payload instanceof Readable || typeof (payload as { pipe?: unknown }).pipe === 'function')
  )
}

type StaticHeaderTarget = {
  setHeader?: (name: string, value: string) => unknown
  header?: (name: string, value: string) => unknown
}

/**
 * Shared Cache-Control header policy for `@fastify/static` serving built SPA assets:
 * - Content-hashed Vite chunks under `/assets/*` are cached immutably for 1 year.
 * - `index.html` must always revalidate so clients pick up new releases immediately.
 */
export function staticAssetHeaders(res: StaticHeaderTarget, filePath: string): void {
  const set = (name: string, value: string) => {
    if (typeof res.setHeader === 'function') res.setHeader(name, value)
    else if (typeof res.header === 'function') res.header(name, value)
  }
  const normalized = filePath.replace(/\\/g, '/')
  if (normalized.includes('/assets/')) {
    set('Cache-Control', 'public, max-age=31536000, immutable')
  } else if (path.basename(filePath).toLowerCase() === 'index.html') {
    set('Cache-Control', 'no-cache')
  }
}

/**
 * Zero-dependency HTTP compression hook powered by Node's built-in `node:zlib`.
 * Supports both buffered API responses and streamed static assets (`@fastify/static`).
 */
export function registerCompression(app: FastifyInstance): void {
  app.addHook('onSend', async (req, reply, payload) => {
    if (payload === null || payload === undefined) return payload
    if (req.method === 'HEAD') return payload
    const status = reply.statusCode
    if (status < 200 || status === 204 || status === 206 || status === 304) return payload
    if (reply.getHeader('content-encoding')) return payload

    const encoding = negotiateEncoding(req.headers['accept-encoding'])
    if (!encoding) return payload
    if (!isCompressibleContentType(reply.getHeader('content-type'))) return payload

    if (typeof payload === 'string' || Buffer.isBuffer(payload) || payload instanceof Uint8Array) {
      const buffer = Buffer.isBuffer(payload)
        ? payload
        : typeof payload === 'string'
          ? Buffer.from(payload, 'utf8')
          : Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength)
      if (buffer.length < MIN_COMPRESS_BYTES) return payload

      const compressed =
        encoding === 'br'
          ? await brotliCompressAsync(buffer, {
              params: {
                [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
                [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buffer.length,
              },
            })
          : await gzipAsync(buffer, GZIP_OPTIONS)

      appendVary(reply, 'Accept-Encoding')
      reply.header('content-encoding', encoding)
      reply.header('content-length', compressed.length)
      return compressed
    }

    if (isReadableStream(payload)) {
      const rawLength = reply.getHeader('content-length')
      if (rawLength !== undefined) {
        const knownLength = Number(rawLength)
        if (Number.isFinite(knownLength) && knownLength < MIN_COMPRESS_BYTES) return payload
      }

      const compressor = encoding === 'br' ? zlib.createBrotliCompress(BROTLI_OPTIONS) : zlib.createGzip(GZIP_OPTIONS)
      payload.on('error', (err) => compressor.destroy(err))
      compressor.on('close', () => {
        if (!payload.destroyed) payload.destroy()
      })
      reply.removeHeader('content-length')
      appendVary(reply, 'Accept-Encoding')
      reply.header('content-encoding', encoding)
      return payload.pipe(compressor)
    }

    return payload
  })
}
