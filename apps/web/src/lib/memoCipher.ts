export type Bytes = Uint8Array<ArrayBuffer>
export interface MemoAes {
  encrypt(iv: Bytes, aad: Bytes, plaintext: Bytes): Promise<Bytes>
  decrypt(iv: Bytes, aad: Bytes, ciphertext: Bytes): Promise<Bytes>
  dispose(): void
}
export interface MemoCipher {
  aes(raw: Bytes): Promise<MemoAes>
  generate(): Promise<{ privateKey: Bytes; publicKey: Bytes }>
  sign(privateKey: Bytes, publicKey: Bytes, message: Bytes): Promise<Bytes>
  digest(bytes: Bytes): Promise<Bytes>
}

export function encode(bytes: Bytes) {
  let str = ''
  for (let i = 0; i < bytes.length; i += 8192) str += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(str)
}

export function decode(raw: string): Bytes {
  return Uint8Array.from(atob(raw), (ch) => ch.charCodeAt(0))
}

function urlEncoded(bytes: Bytes) {
  return encode(bytes).replace(/=+$/, '').replaceAll('+', '-').replaceAll('/', '_')
}

const signing = { name: 'ECDSA', namedCurve: 'P-256' }

export const webCipher: MemoCipher = {
  async aes(raw) {
    const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
    return {
      async encrypt(iv, additionalData, plaintext) {
        return new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, plaintext))
      },
      async decrypt(iv, additionalData, ciphertext) {
        return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData }, key, ciphertext))
      },
      dispose() {
        /* Web Crypto keys are non-extractable and released with the session. */
      },
    }
  },
  async generate() {
    const pair = await crypto.subtle.generateKey(signing, true, ['sign', 'verify'])
    const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey)
    if (!privateJwk.d) throw new Error('memo_signer_unavailable')
    return {
      privateKey: decode(privateJwk.d.replaceAll('-', '+').replaceAll('_', '/')),
      publicKey: new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)),
    }
  },
  async sign(privateKey, publicKey, message) {
    const signer = await crypto.subtle.importKey(
      'jwk',
      {
        kty: 'EC',
        crv: 'P-256',
        d: urlEncoded(privateKey),
        x: urlEncoded(publicKey.subarray(1, 33)),
        y: urlEncoded(publicKey.subarray(33)),
      },
      signing,
      false,
      ['sign'],
    )
    return new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signer, message))
  },
  async digest(bytes) {
    return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  },
}
