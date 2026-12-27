/**
 * Zero-dependency Web Push cryptography:
 * - RFC 8292 VAPID (ES256 JWT with IEEE P1363 signature)
 * - RFC 8291 payload encryption (`aes128gcm` content coding)
 */
import crypto from 'node:crypto'

export interface VapidKeyPair {
  /** Uncompressed 65-byte P-256 public key, base64url encoded (no padding). */
  publicKey: string
  /** PKCS#8 PEM encoded P-256 private key. */
  privateKeyPem: string
}

export function base64urlEncode(input: Buffer | Uint8Array | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : Buffer.from(input)
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

export function base64urlDecode(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/')
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4))
  return Buffer.from(normalized + pad, 'base64')
}

/** Generate a new P-256 VAPID keypair. */
export function generateVapidKeys(): VapidKeyPair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const jwk = publicKey.export({ format: 'jwk' })
  if (!jwk.x || !jwk.y) throw new Error('failed to export P-256 public key')
  const rawPub = Buffer.concat([Buffer.from([0x04]), base64urlDecode(jwk.x), base64urlDecode(jwk.y)])
  return {
    publicKey: base64urlEncode(rawPub),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  }
}

/** Build the RFC 8292 `Authorization: vapid t=..., k=...` header value. */
export function buildVapidAuthorization(
  endpoint: string,
  subject: string,
  keys: VapidKeyPair,
  ttlSeconds = 12 * 3600,
): string {
  const audience = new URL(endpoint).origin
  const exp = Math.floor(Date.now() / 1000) + Math.min(Math.max(ttlSeconds, 60), 24 * 3600)
  const header = base64urlEncode(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))
  const payload = base64urlEncode(JSON.stringify({ aud: audience, exp, sub: subject }))
  const signingInput = `${header}.${payload}`
  const signature = crypto.sign('sha256', Buffer.from(signingInput, 'utf8'), {
    key: keys.privateKeyPem,
    dsaEncoding: 'ieee-p1363',
  })
  return `vapid t=${signingInput}.${base64urlEncode(signature)}, k=${keys.publicKey}`
}

const WEBPUSH_INFO_PREFIX = Buffer.from('WebPush: info\0', 'utf8')
const CEK_INFO = Buffer.from('Content-Encoding: aes128gcm\0', 'utf8')
const NONCE_INFO = Buffer.from('Content-Encoding: nonce\0', 'utf8')
/** RFC 8291 single-record payload ceiling (rs=4096 minus auth tag, delimiter, and safety margin). */
export const MAX_WEBPUSH_PLAINTEXT_BYTES = 3900

/**
 * Encrypt a Web Push message body using RFC 8291 (`aes128gcm`).
 * Returns the binary HTTP request body ready for `Content-Encoding: aes128gcm`.
 */
export function encryptWebPushPayload(
  plaintext: Buffer | string,
  uaPublicKeyB64Url: string,
  authSecretB64Url: string,
): Buffer {
  const data = typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf8') : plaintext
  if (data.length > MAX_WEBPUSH_PLAINTEXT_BYTES) {
    throw new Error(`web push payload exceeds ${MAX_WEBPUSH_PLAINTEXT_BYTES} bytes`)
  }
  const uaPublic = base64urlDecode(uaPublicKeyB64Url)
  const authSecret = base64urlDecode(authSecretB64Url)
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error('invalid p256dh public key')
  }
  if (authSecret.length < 16) {
    throw new Error('invalid auth secret')
  }

  const ecdh = crypto.createECDH('prime256v1')
  ecdh.generateKeys()
  const asPublic = ecdh.getPublicKey()
  const sharedSecret = ecdh.computeSecret(uaPublic)
  const salt = crypto.randomBytes(16)

  const keyInfo = Buffer.concat([WEBPUSH_INFO_PREFIX, uaPublic, asPublic])
  const ikm = Buffer.from(crypto.hkdfSync('sha256', sharedSecret, authSecret, keyInfo, 32))
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, CEK_INFO, 16))
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, NONCE_INFO, 12))

  // RFC 8188 single-record delimiter 0x02 marks the final record.
  const padded = Buffer.concat([data, Buffer.from([0x02])])

  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce)
  const encrypted = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()])

  const recordSize = Buffer.alloc(4)
  recordSize.writeUInt32BE(4096, 0)
  const keyIdLen = Buffer.from([asPublic.length])
  return Buffer.concat([salt, recordSize, keyIdLen, asPublic, encrypted])
}

/**
 * Decrypt an RFC 8291 `aes128gcm` payload (used by unit tests to verify crypto correctness).
 */
export function decryptWebPushPayload(body: Buffer, uaEcdh: crypto.ECDH, authSecret: Buffer): Buffer {
  if (body.length < 16 + 4 + 1 + 65 + 17) throw new Error('payload too short')
  const salt = body.subarray(0, 16)
  const idLen = body[20]
  const asPublic = body.subarray(21, 21 + idLen)
  const ciphertext = body.subarray(21 + idLen)
  const uaPublic = uaEcdh.getPublicKey()

  const sharedSecret = uaEcdh.computeSecret(asPublic)
  const keyInfo = Buffer.concat([WEBPUSH_INFO_PREFIX, uaPublic, asPublic])
  const ikm = Buffer.from(crypto.hkdfSync('sha256', sharedSecret, authSecret, keyInfo, 32))
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, CEK_INFO, 16))
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, NONCE_INFO, 12))

  const tag = ciphertext.subarray(ciphertext.length - 16)
  const enc = ciphertext.subarray(0, ciphertext.length - 16)
  const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce)
  decipher.setAuthTag(tag)
  const plain = Buffer.concat([decipher.update(enc), decipher.final()])

  // Strip trailing zero padding and 0x02 final-record delimiter.
  let end = plain.length - 1
  while (end >= 0 && plain[end] === 0) end--
  if (end < 0 || plain[end] !== 0x02) throw new Error('missing RFC 8188 delimiter')
  return plain.subarray(0, end)
}
