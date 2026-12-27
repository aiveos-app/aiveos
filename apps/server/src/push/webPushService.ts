/**
 * Persistent VAPID keypair + browser Web Push subscription store and delivery service.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type {
  WebPushNotificationPayload,
  WebPushNotificationPrefs,
  WebPushSubscriptionInput,
  WebPushTestResponse,
} from '@aiveos/protocol'
import {
  buildVapidAuthorization,
  encryptWebPushPayload,
  generateVapidKeys,
  type VapidKeyPair,
} from './webPushCrypto.js'

interface StoredSubscription {
  endpoint: string
  keys: { p256dh: string; auth: string }
  deviceName?: string
  prefs?: WebPushNotificationPrefs
  createdAt: number
  updatedAt: number
}

function sanitizePrefs(raw: unknown): WebPushNotificationPrefs | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const out: WebPushNotificationPrefs = {}
  if (typeof r.onApproval === 'boolean') out.onApproval = r.onApproval
  if (typeof r.onCompleted === 'boolean') out.onCompleted = r.onCompleted
  if (typeof r.onError === 'boolean') out.onError = r.onError
  if (typeof r.minDurationSec === 'number' && Number.isFinite(r.minDurationSec) && r.minDurationSec >= 0) {
    out.minDurationSec = Math.min(300, Math.round(r.minDurationSec))
  }
  return Object.keys(out).length ? out : undefined
}

function allowsPayload(prefs: WebPushNotificationPrefs | undefined, payload: WebPushNotificationPayload): boolean {
  if (!prefs || payload.kind === 'test' || payload.kind === 'dismiss') return true
  if (payload.kind === 'approval') return prefs.onApproval !== false
  if (payload.kind === 'failed') return prefs.onError !== false
  if (payload.kind === 'completed') {
    if (prefs.onCompleted === false) return false
    const min = prefs.minDurationSec ?? 0
    if (min > 0 && typeof payload.durationSec === 'number' && payload.durationSec < min) return false
  }
  return true
}

const MAX_SUBSCRIPTIONS = 30
const MAX_ENDPOINT_LEN = 2048
const PUSH_TIMEOUT_MS = 10_000
const DEFAULT_SUBJECT = 'mailto:noreply@aiveos.local'

function writeAtomicJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 })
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

function validPushEndpoint(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ENDPOINT_LEN) return false
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:' || (parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1')
  } catch {
    return false
  }
}

function validKey(value: unknown, minLen: number, maxLen: number): value is string {
  return (
    typeof value === 'string' && value.length >= minLen && value.length <= maxLen && /^[A-Za-z0-9_-]+=*$/.test(value)
  )
}

export class WebPushService {
  readonly #vapidFile: string
  readonly #subsFile: string
  readonly #subject: string
  readonly #fetchImpl: typeof fetch
  #keys?: VapidKeyPair
  #subscriptions: StoredSubscription[] | null = null

  constructor(
    stateDir: string,
    opts?: {
      subject?: string
      fetchImpl?: typeof fetch
    },
  ) {
    this.#vapidFile = path.join(stateDir, 'web-push-vapid.json')
    this.#subsFile = path.join(stateDir, 'web-push-subscriptions.json')
    this.#subject = opts?.subject || process.env.AIVEOS_PUSH_SUBJECT?.trim() || DEFAULT_SUBJECT
    this.#fetchImpl = opts?.fetchImpl ?? fetch
  }

  getPublicKey(): string {
    return this.#ensureKeys().publicKey
  }

  subscriptionCount(): number {
    return this.#loadSubscriptions().length
  }

  subscribe(input: Partial<WebPushSubscriptionInput>): { ok: true; count: number } {
    if (!validPushEndpoint(input.endpoint)) {
      throw Object.assign(new Error('invalid_push_endpoint'), { statusCode: 400 })
    }
    const p256dh = input.keys?.p256dh
    const auth = input.keys?.auth
    if (!validKey(p256dh, 60, 140) || !validKey(auth, 16, 64)) {
      throw Object.assign(new Error('invalid_push_keys'), { statusCode: 400 })
    }
    // Validate cryptographic key dimensions upfront.
    encryptWebPushPayload('ok', p256dh, auth)

    const now = Date.now()
    const deviceName =
      typeof input.deviceName === 'string' && input.deviceName.trim()
        ? input.deviceName.trim().slice(0, 120)
        : undefined
    const current = this.#loadSubscriptions()
    const prior = current.find((item) => item.endpoint === input.endpoint)
    const prefs = sanitizePrefs(input.prefs) ?? prior?.prefs
    const next: StoredSubscription[] = [
      {
        endpoint: input.endpoint,
        keys: { p256dh, auth },
        ...(deviceName ? { deviceName } : {}),
        ...(prefs ? { prefs } : {}),
        createdAt: prior?.createdAt ?? now,
        updatedAt: now,
      },
      ...current.filter((item) => item.endpoint !== input.endpoint),
    ].slice(0, MAX_SUBSCRIPTIONS)
    this.#saveSubscriptions(next)
    return { ok: true, count: next.length }
  }

  updatePrefs(endpoint: string, rawPrefs: WebPushNotificationPrefs): { ok: true; updated: boolean } {
    if (typeof endpoint !== 'string' || !endpoint.trim()) {
      throw Object.assign(new Error('endpoint_required'), { statusCode: 400 })
    }
    const clean = endpoint.trim()
    const prefs = sanitizePrefs(rawPrefs)
    let updated = false
    const next = this.#loadSubscriptions().map((item) => {
      if (item.endpoint !== clean) return item
      updated = true
      return {
        ...item,
        ...(prefs ? { prefs: { ...item.prefs, ...prefs } } : {}),
        updatedAt: Date.now(),
      }
    })
    if (updated) this.#saveSubscriptions(next)
    return { ok: true, updated }
  }

  unsubscribe(endpoint: string): { ok: true; count: number } {
    if (typeof endpoint !== 'string' || !endpoint.trim()) {
      throw Object.assign(new Error('endpoint_required'), { statusCode: 400 })
    }
    const clean = endpoint.trim()
    const next = this.#loadSubscriptions().filter((item) => item.endpoint !== clean)
    this.#saveSubscriptions(next)
    return { ok: true, count: next.length }
  }

  clearAll(): void {
    this.#saveSubscriptions([])
  }

  async notify(payload: WebPushNotificationPayload): Promise<WebPushTestResponse> {
    const subs = this.#loadSubscriptions().filter((sub) => allowsPayload(sub.prefs, payload))
    if (subs.length === 0) return { ok: true, sent: 0, failed: 0, removed: 0 }

    const keys = this.#ensureKeys()
    const serialized = JSON.stringify({
      ...payload,
      title: payload.title.slice(0, 120),
      body: payload.body.slice(0, 280),
      tag: payload.tag.slice(0, 120),
    })
    const urgency = payload.kind === 'approval' || payload.kind === 'failed' ? 'high' : 'normal'
    const ttl = payload.kind === 'dismiss' ? '60' : '300'

    let sent = 0
    let failed = 0
    const staleEndpoints = new Set<string>()

    await Promise.all(
      subs.map(async (sub) => {
        try {
          const encrypted = encryptWebPushPayload(serialized, sub.keys.p256dh, sub.keys.auth)
          const authorization = buildVapidAuthorization(sub.endpoint, this.#subject, keys)
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), PUSH_TIMEOUT_MS)
          try {
            const response = await this.#fetchImpl(sub.endpoint, {
              method: 'POST',
              headers: {
                Authorization: authorization,
                'Content-Encoding': 'aes128gcm',
                'Content-Type': 'application/octet-stream',
                TTL: ttl,
                Urgency: urgency,
              },
              body: new Uint8Array(encrypted),
              signal: controller.signal,
            })
            if (response.status >= 200 && response.status < 300) {
              sent++
            } else if (response.status === 404 || response.status === 410) {
              staleEndpoints.add(sub.endpoint)
            } else {
              failed++
            }
          } finally {
            clearTimeout(timer)
          }
        } catch {
          failed++
        }
      }),
    )

    if (staleEndpoints.size > 0) {
      const remaining = this.#loadSubscriptions().filter((sub) => !staleEndpoints.has(sub.endpoint))
      this.#saveSubscriptions(remaining)
    }

    return { ok: true, sent, failed, removed: staleEndpoints.size }
  }

  #ensureKeys(): VapidKeyPair {
    if (this.#keys) return this.#keys
    try {
      const raw = JSON.parse(fs.readFileSync(this.#vapidFile, 'utf8')) as Partial<VapidKeyPair>
      if (typeof raw.publicKey === 'string' && typeof raw.privateKeyPem === 'string' && raw.publicKey.length > 40) {
        this.#keys = { publicKey: raw.publicKey, privateKeyPem: raw.privateKeyPem }
        return this.#keys
      }
    } catch {
      /* generate fresh VAPID keys below */
    }
    const generated = generateVapidKeys()
    writeAtomicJson(this.#vapidFile, generated)
    this.#keys = generated
    return generated
  }

  #loadSubscriptions(): StoredSubscription[] {
    if (this.#subscriptions) return this.#subscriptions
    try {
      const raw = JSON.parse(fs.readFileSync(this.#subsFile, 'utf8'))
      if (Array.isArray(raw)) {
        this.#subscriptions = raw.filter(
          (item): item is StoredSubscription =>
            item &&
            typeof item === 'object' &&
            validPushEndpoint(item.endpoint) &&
            validKey(item.keys?.p256dh, 60, 140) &&
            validKey(item.keys?.auth, 16, 64),
        )
        return this.#subscriptions
      }
    } catch {
      /* empty store */
    }
    this.#subscriptions = []
    return this.#subscriptions
  }

  #saveSubscriptions(next: StoredSubscription[]): void {
    this.#subscriptions = next
    writeAtomicJson(this.#subsFile, next)
  }
}
