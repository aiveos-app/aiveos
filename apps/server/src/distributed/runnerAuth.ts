import crypto from 'node:crypto'
import type { WebSocket } from 'ws'
import type { ReconnectWindow } from './reconnectWindow.js'
import type { RunnerTunnel } from './tunnel.js'
import type { RunnerUploadTunnel } from './uploadTunnel.js'

export interface RunnerSpec {
  id: string
  name: string
  tokenHash: string
  workbenchEnabled?: boolean
}

export interface HubRunnerEntry {
  spec: RunnerSpec
  reconnect: ReconnectWindow
  tunnel: RunnerTunnel | undefined
  uploads: RunnerUploadTunnel | undefined
  lastSeen: number | null
}

export interface HubWorkbenchPeer {
  runner: string
  tunnel: RunnerTunnel
  session: string | undefined
  lease: boolean
  expires: number
}

export interface HubClientSocket {
  socket: WebSocket
  session: string | undefined
}

export const tokenHash = (token: string) => crypto.createHash('sha256').update(token).digest('hex')

export function validateRunners(value: unknown): RunnerSpec[] {
  if (!Array.isArray(value) || !value.length || value.length > 200)
    throw new Error('runner config must contain 1..200 runners')
  const ids = new Set<string>()
  for (const runner of value) {
    if (
      !runner ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(runner.id) ||
      typeof runner.name !== 'string' ||
      !runner.name.length ||
      runner.name.length > 100 ||
      !/^[a-f0-9]{64}$/.test(runner.tokenHash) ||
      (runner.workbenchEnabled !== undefined && typeof runner.workbenchEnabled !== 'boolean') ||
      ids.has(runner.id)
    )
      throw new Error('invalid or duplicate runner config')
    ids.add(runner.id)
  }
  return value as RunnerSpec[]
}

/** Comma-separated allowlist. Each entry must already be a normalized origin (lowercase, no trailing slash). */
export function parsePublicOrigins(value?: string): string[] {
  const origins = (value ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
  for (const origin of origins)
    if (new URL(origin).origin !== origin)
      throw new Error('PUBLIC_ORIGIN entries must be lowercase origins without trailing slashes')
  return origins
}
