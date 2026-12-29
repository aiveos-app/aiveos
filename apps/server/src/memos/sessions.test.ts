import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import cookie from '@fastify/cookie'
import Fastify from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'
import { signSession } from '../auth/jwt.js'
import type { Config } from '../config.js'
import { registerAuthRoutes } from '../routes/auth.js'
import { registerCommunityMemos } from './community.js'
import { memoProofMessage } from './routes.js'

const lan = '192.168.1.9:4600'
const local = '127.0.0.1:4600'
const encoded = (length: number) => randomBytes(length).toString('base64')

function credentials() {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const key = pair.publicKey.export({ format: 'jwk' })
  const envelope = {
    v: 1 as const,
    vaultId: encoded(16),
    salt: encoded(16),
    passWrap: encoded(92),
    recoveryWrap: encoded(92),
    publicKey: Buffer.concat([
      Buffer.from([4]),
      Buffer.from(key.x as string, 'base64url'),
      Buffer.from(key.y as string, 'base64url'),
    ]).toString('base64'),
  }
  return (nonce: string, setup = false) => {
    const next = setup ? envelope : undefined
    const signature = sign('sha256', Buffer.from(memoProofMessage(nonce, next)), {
      key: pair.privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64')
    return { nonce, signature, next }
  }
}

describe('community memo access', () => {
  const cleanups: (() => Promise<unknown>)[] = []
  afterEach(async () => {
    for (const close of cleanups.splice(0)) await close()
  })

  async function server(authDisabled = false, trustProxy = false) {
    const config = {
      authDisabled,
      trustProxy,
      secret: 'test-secret',
      sessionVersion: 1,
      sessionTtlMs: 60_000,
    } as Config
    const app = Fastify({ trustProxy })
    await app.register(cookie)
    cleanups.push(async () => app.close())
    const revoke = registerCommunityMemos(app, config)
    registerAuthRoutes(app, config, (_raw, all, sid) => revoke(all, sid))
    return { app, config }
  }

  it('uses one vault at LAN and localhost but authorizes each verified cookie or bearer login separately', async () => {
    const { app, config } = await server()
    const a = signSession(config).token
    const b = signSession(config).token
    const signProof = credentials()
    const url = '/api/memos/index'
    expect((await app.inject({ url })).statusCode).toBe(401)
    const index = async (host: string, token: string) =>
      (await app.inject({ url, headers: { host }, cookies: { aiveos_session: token } })).json()
    const post = (host: string, token: string, suffix: string, payload?: Record<string, unknown>) =>
      app.inject({
        method: 'POST',
        url: `/api/memos/${suffix}`,
        payload,
        headers: { host, authorization: `Bearer ${token}` },
      })
    expect((await index(lan, a)).vault).toMatchObject({ httpCompat: true, encryption: 'e2ee', state: 'uninitialized' })
    const challenge = (await post(lan, a, 'sealed/challenge')).json()
    const race = (await post(local, b, 'sealed/challenge')).json()
    expect((await post(lan, a, 'sealed/authorize', signProof(challenge.nonce, true))).statusCode).toBe(200)
    expect((await post(local, b, 'sealed/authorize', credentials()(race.nonce, true))).statusCode).toBe(403)
    const id = `memo_${randomBytes(16).toString('hex')}`
    const row = { id, version: 1, summary: encoded(100), body: encoded(160) }
    expect((await post(lan, a, 'sealed/write', { rows: [row] })).statusCode).toBe(200)
    expect((await index(local, b)).vault).toMatchObject({ httpCompat: false, encryption: 'e2ee', state: 'locked' })
    expect((await post(local, b, 'sealed/read', { ids: [id] })).statusCode).toBe(423)
    const second = (await post(local, b, 'sealed/challenge')).json()
    expect((await post(local, b, 'sealed/authorize', signProof(second.nonce))).statusCode).toBe(200)
    expect((await post(local, b, 'sealed/read', { ids: [id] })).json().rows).toMatchObject([row])
    expect((await post(lan, a, 'vault/enable', { passphrase: 'not accepted' })).statusCode).toBe(404)
    expect((await post(local, b, 'vault/lock')).statusCode).toBe(200)
    expect((await index(lan, b)).vault.locked).toBe(true)
    expect((await index(local, a)).vault.locked).toBe(false)
    await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { authorization: `Bearer ${a}` } })
    expect((await app.inject({ url, cookies: { aiveos_session: a } })).statusCode).toBe(401)
  })

  it('allows private and public HTTP without trusting spoofed proxy headers or remote localhost', async () => {
    const { app } = await server(true)
    const index = async (host: string, remoteAddress: string) =>
      (
        await app.inject({
          url: '/api/memos/index',
          remoteAddress,
          headers: { host, 'x-forwarded-proto': 'https', 'x-forwarded-for': '127.0.0.1' },
        })
      ).json().vault
    expect((await index(lan, '192.168.1.20')).httpCompat).toBe(true)
    expect((await index('[fd00::1]:4600', 'fd00::2')).httpCompat).toBe(true)
    expect((await index('192.168.1.9:4600', '::ffff:192.168.1.2')).httpCompat).toBe(true)
    expect((await index('[::1]:4600', '::1')).httpCompat).toBe(false)
    expect((await index('localhost:4600', '192.168.1.20')).blocked).toBe('untrusted_origin')
    expect((await index(lan, '198.51.100.20')).httpCompat).toBe(true)
    for (const host of ['memos.example.test', '203.0.113.15:4600', '[2001:db8::10]:4600']) {
      const remoteAddress = '198.51.100.20'
      expect(await index(host, remoteAddress)).toMatchObject({ encryption: 'e2ee', httpCompat: true, locked: true })
      const challenge = await app.inject({
        url: '/api/memos/sealed/challenge',
        method: 'POST',
        remoteAddress,
        headers: { host },
      })
      expect(challenge.statusCode).toBe(200)
    }
    const spoof = await app.inject({
      url: '/api/memos/sealed/challenge',
      method: 'POST',
      remoteAddress: '198.51.100.20',
      headers: { host: local },
    })
    expect(spoof.statusCode).toBe(403)
    const proxied = await server(true, true)
    const res = await proxied.app.inject({
      url: '/api/memos/index',
      headers: { host: 'example.org', 'x-forwarded-proto': 'https' },
    })
    expect(res.json().vault).toMatchObject({ encryption: 'e2ee', httpCompat: false })
  })

  it('issues independent HttpOnly sessions with the PIN disabled and revokes them at logout', async () => {
    const { app } = await server(true)
    const challenge = await app.inject({ method: 'POST', url: '/api/memos/sealed/challenge' })
    const device = challenge.cookies[0]
    expect(device.httpOnly).toBe(true)
    const cookies = { [device.name]: device.value }
    const enabled = await app.inject({
      method: 'POST',
      url: '/api/memos/sealed/authorize',
      cookies,
      payload: credentials()(challenge.json().nonce, true),
    })
    expect(enabled.statusCode).toBe(200)
    const url = '/api/memos/index'
    expect((await app.inject({ url, cookies })).json().vault.locked).toBe(false)
    expect((await app.inject({ url })).json().vault.locked).toBe(true)
    await app.inject({ method: 'POST', url: '/api/auth/logout', cookies })
    expect((await app.inject({ url, cookies })).json().vault.locked).toBe(true)
  })
})
