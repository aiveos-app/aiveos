import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  base64urlDecode,
  base64urlEncode,
  buildVapidAuthorization,
  decryptWebPushPayload,
  encryptWebPushPayload,
  generateVapidKeys,
} from './webPushCrypto.js'
import { WebPushService } from './webPushService.js'

const tempDirs: string[] = []
function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-push-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('webPushCrypto', () => {
  it('generates valid P-256 VAPID keys and signs verifiable ES256 JWTs', () => {
    const keys = generateVapidKeys()
    const rawPub = base64urlDecode(keys.publicKey)
    expect(rawPub.length).toBe(65)
    expect(rawPub[0]).toBe(0x04)

    const auth = buildVapidAuthorization('https://push.example.com/v1/abc', 'mailto:test@aiveos.local', keys)
    const match = /^vapid t=([^,]+), k=([^\s]+)$/.exec(auth)
    expect(match).not.toBeNull()
    expect(match![2]).toBe(keys.publicKey)

    const [h, p, s] = match![1].split('.')
    const header = JSON.parse(base64urlDecode(h).toString('utf8'))
    const payload = JSON.parse(base64urlDecode(p).toString('utf8'))
    expect(header).toEqual({ typ: 'JWT', alg: 'ES256' })
    expect(payload.aud).toBe('https://push.example.com')
    expect(payload.sub).toBe('mailto:test@aiveos.local')

    const pubObj = crypto.createPublicKey(keys.privateKeyPem)
    const verified = crypto.verify(
      'sha256',
      Buffer.from(`${h}.${p}`, 'utf8'),
      { key: pubObj, dsaEncoding: 'ieee-p1363' },
      base64urlDecode(s),
    )
    expect(verified).toBe(true)
  })

  it('encrypts and decrypts RFC 8291 aes128gcm payloads round-trip', () => {
    const ua = crypto.createECDH('prime256v1')
    ua.generateKeys()
    const authSecret = crypto.randomBytes(16)
    const message = JSON.stringify({ kind: 'approval', title: '等待审批', body: 'npm test', ts: 123456 })

    const encrypted = encryptWebPushPayload(message, base64urlEncode(ua.getPublicKey()), base64urlEncode(authSecret))
    const decrypted = decryptWebPushPayload(encrypted, ua, authSecret)
    expect(decrypted.toString('utf8')).toBe(message)

    expect(() =>
      encryptWebPushPayload('x'.repeat(4000), base64urlEncode(ua.getPublicKey()), base64urlEncode(authSecret)),
    ).toThrow(/exceeds/)
  })
})

describe('WebPushService', () => {
  it('persists VAPID keys and subscriptions, delivers encrypted push, and prunes 410 endpoints', async () => {
    const dir = makeTempDir()
    const ua1 = crypto.createECDH('prime256v1')
    ua1.generateKeys()
    const auth1 = crypto.randomBytes(16)
    const ua2 = crypto.createECDH('prime256v1')
    ua2.generateKeys()
    const auth2 = crypto.randomBytes(16)

    const received: Array<{ url: string; auth: string | null; decrypted: string }> = []
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.includes('/gone')) return new Response(null, { status: 410 })
      const headers = new Headers(init?.headers)
      const bodyBuf = Buffer.from(init?.body as Uint8Array)
      const decrypted = decryptWebPushPayload(bodyBuf, ua1, auth1).toString('utf8')
      received.push({ url, auth: headers.get('Authorization'), decrypted })
      return new Response(null, { status: 201 })
    }

    const svc = new WebPushService(dir, { fetchImpl: mockFetch })
    const key1 = svc.getPublicKey()
    expect(new WebPushService(dir).getPublicKey()).toBe(key1)

    svc.subscribe({
      endpoint: 'https://push.example.com/ok',
      keys: { p256dh: base64urlEncode(ua1.getPublicKey()), auth: base64urlEncode(auth1) },
    })
    svc.subscribe({
      endpoint: 'https://push.example.com/gone',
      keys: { p256dh: base64urlEncode(ua2.getPublicKey()), auth: base64urlEncode(auth2) },
    })
    expect(svc.subscriptionCount()).toBe(2)

    const result = await svc.notify({
      kind: 'approval',
      title: '需要审批',
      body: 'git push',
      tag: 'aiveos:approval:req-1',
      threadId: 'thread-1',
      ts: 1000,
    })
    expect(result).toEqual({ ok: true, sent: 1, failed: 0, removed: 1 })
    expect(svc.subscriptionCount()).toBe(1)
    expect(received).toHaveLength(1)
    expect(received[0].auth).toMatch(/^vapid t=/)
    expect(JSON.parse(received[0].decrypted)).toMatchObject({ kind: 'approval', title: '需要审批', body: 'git push' })

    svc.clearAll()
    expect(svc.subscriptionCount()).toBe(0)
  })

  it('filters notifications per subscription preferences and allows dismiss/test unconditionally', async () => {
    const dir = makeTempDir()
    const ua = crypto.createECDH('prime256v1')
    ua.generateKeys()
    const auth = crypto.randomBytes(16)
    let delivered = 0
    const svc = new WebPushService(dir, {
      fetchImpl: async () => {
        delivered++
        return new Response(null, { status: 201 })
      },
    })

    const endpoint = 'https://push.example.com/filtered'
    svc.subscribe({
      endpoint,
      keys: { p256dh: base64urlEncode(ua.getPublicKey()), auth: base64urlEncode(auth) },
      prefs: { onApproval: true, onCompleted: false, onError: true, minDurationSec: 30 },
    })

    // Completed event should be filtered out
    const r1 = await svc.notify({
      kind: 'completed',
      title: '完成',
      body: 'ok',
      tag: 'aiveos:local:turn:t1:1',
      durationSec: 60,
      ts: 1,
    })
    expect(r1.sent).toBe(0)
    expect(delivered).toBe(0)

    // Enable completed with 30s threshold: 10s skipped, 45s delivered
    svc.updatePrefs(endpoint, { onCompleted: true, minDurationSec: 30 })
    const r2 = await svc.notify({
      kind: 'completed',
      title: '短任务',
      body: 'ok',
      tag: 'aiveos:local:turn:t1:2',
      durationSec: 10,
      ts: 2,
    })
    expect(r2.sent).toBe(0)

    const r3 = await svc.notify({
      kind: 'completed',
      title: '长任务',
      body: 'ok',
      tag: 'aiveos:local:turn:t1:3',
      durationSec: 45,
      ts: 3,
    })
    expect(r3.sent).toBe(1)

    // Dismiss always delivers even if approval pref toggled off
    svc.updatePrefs(endpoint, { onApproval: false })
    const r4 = await svc.notify({
      kind: 'dismiss',
      title: '',
      body: '',
      tag: 'aiveos:local:approval:req-1',
      ts: 4,
    })
    expect(r4.sent).toBe(1)
  })
})
