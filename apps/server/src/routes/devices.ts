import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import type { PushTokenRequest } from '@aiveos/protocol'
import type { Config } from '../config.js'
import { requireAuth } from './guards.js'

interface StoredPushDevice {
  platform: 'android' | 'ios'
  token: string
  deviceId?: string
  updatedAt: number
}

const MAX_DEVICES = 50
const MAX_TOKEN_LENGTH = 512

function readDevices(filePath: string): StoredPushDevice[] {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    if (!Array.isArray(raw)) return []
    return raw.filter(
      (item): item is StoredPushDevice =>
        item &&
        typeof item === 'object' &&
        (item.platform === 'android' || item.platform === 'ios') &&
        typeof item.token === 'string' &&
        item.token.length > 0 &&
        typeof item.updatedAt === 'number',
    )
  } catch {
    return []
  }
}

function writeDevices(filePath: string, devices: StoredPushDevice[]): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(devices, null, 2), { encoding: 'utf8', mode: 0o600 })
    fs.renameSync(tmp, filePath)
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true })
    } catch {
      /* ignore */
    }
    throw err
  }
}

export function registerDeviceRoutes(app: FastifyInstance, config: Config): void {
  const auth = { preHandler: requireAuth(config) }
  const storeFile = path.join(config.stateDir, 'push-tokens.json')

  app.post<{ Body: Partial<PushTokenRequest> }>('/api/devices/push-token', auth, async (req, reply) => {
    const { platform, token, deviceId } = req.body ?? {}
    if (
      (platform !== 'android' && platform !== 'ios') ||
      typeof token !== 'string' ||
      !token.trim() ||
      token.length > MAX_TOKEN_LENGTH
    ) {
      return reply.code(400).send({ error: 'valid platform and token are required' })
    }
    const cleanToken = token.trim()
    const cleanDeviceId = typeof deviceId === 'string' && deviceId.trim() ? deviceId.trim().slice(0, 128) : undefined
    const existing = readDevices(storeFile).filter(
      (item) => item.token !== cleanToken && (!cleanDeviceId || item.deviceId !== cleanDeviceId),
    )
    existing.unshift({
      platform,
      token: cleanToken,
      ...(cleanDeviceId ? { deviceId: cleanDeviceId } : {}),
      updatedAt: Date.now(),
    })
    writeDevices(storeFile, existing.slice(0, MAX_DEVICES))
    return { ok: true as const }
  })

  app.delete<{ Body: { token?: string } }>('/api/devices/push-token', auth, async (req, reply) => {
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : ''
    if (!token) return reply.code(400).send({ error: 'token is required' })
    const next = readDevices(storeFile).filter((item) => item.token !== token)
    writeDevices(storeFile, next)
    return { ok: true as const }
  })
}
