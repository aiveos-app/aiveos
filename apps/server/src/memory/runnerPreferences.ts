import http from 'node:http'
import https from 'node:https'
import type { FastifyInstance } from 'fastify'
import { parseHubUrl } from '../distributed/bridge.js'

type RunnerUplink = { hubUrl: string; runnerId: string; token: string; ca?: Buffer }
const refreshIntervalMs = 5_000
const requestTimeoutMs = 2_000
const maxResponseBytes = 1_024

export function pollRunnerMemoryPreference(app: FastifyInstance, uplink: RunnerUplink) {
  // Wait for the Hub policy before applying legacy Runner defaults.
  let enabled: boolean | undefined = false
  let timer: NodeJS.Timeout | undefined
  const lifetime = new AbortController()
  const refresh = async () => {
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(requestTimeoutMs)])
    const preference = await fetchRunnerMemoryPreference(uplink, signal)
    if (lifetime.signal.aborted) return
    if (preference !== undefined) enabled = preference ?? undefined
    timer = setTimeout(refresh, refreshIntervalMs).unref()
  }
  app.addHook('onReady', async () => {
    void refresh()
  })
  app.addHook('onClose', async () => {
    lifetime.abort()
    clearTimeout(timer)
  })
  return () => enabled
}

export function fetchRunnerMemoryPreference(uplink: RunnerUplink, signal: AbortSignal) {
  const url = parseHubUrl(uplink.hubUrl)
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:'
  url.pathname = '/runner/memory/preferences'
  url.search = ''
  url.hash = ''
  const transport = url.protocol === 'https:' ? https : http
  return new Promise<boolean | null | undefined>((resolve) => {
    const request = transport.get(
      url,
      {
        ca: uplink.ca,
        signal,
        headers: { authorization: `Bearer ${uplink.token}`, 'x-runner-id': uplink.runnerId },
      },
      (response) => {
        const status = response.statusCode
        if (status !== 200) {
          if (status === 404) resolve(null)
          else if (status === 401 || status === 403) resolve(false)
          else resolve(undefined)
          response.destroy()
          return
        }

        const chunks: Buffer[] = []
        let length = 0
        response.on('data', (chunk: Buffer) => {
          length += chunk.byteLength
          if (length > maxResponseBytes) {
            resolve(undefined)
            response.destroy()
          } else {
            chunks.push(chunk)
          }
        })
        response.on('end', () => {
          try {
            const { enabled } = JSON.parse(Buffer.concat(chunks).toString('utf8'))
            resolve(enabled === null || typeof enabled === 'boolean' ? enabled : undefined)
          } catch {
            resolve(undefined)
          }
        })
        response.on('error', () => resolve(undefined))
        response.on('close', () => resolve(undefined))
      },
    )
    request.on('error', () => resolve(undefined))
  })
}
