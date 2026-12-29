import { gcm } from '@noble/ciphers/aes.js'
import { p256 } from '@noble/curves/nist.js'
import { sha256 } from '@noble/hashes/sha2.js'
import type { MemoCipher } from './memoCipher'

// Loaded only after the user acknowledges the risk of a remote HTTP page.
export const httpCipher: MemoCipher = {
  async aes(raw) {
    const key = raw.slice()
    return {
      async encrypt(iv, aad, plaintext) {
        return new Uint8Array(gcm(key, iv, aad).encrypt(plaintext))
      },
      async decrypt(iv, aad, ciphertext) {
        return new Uint8Array(gcm(key, iv, aad).decrypt(ciphertext))
      },
      dispose() {
        key.fill(0)
      },
    }
  },
  async generate() {
    const privateKey = p256.utils.randomSecretKey()
    return { privateKey, publicKey: p256.getPublicKey(privateKey, false) }
  },
  async sign(privateKey, _publicKey, message) {
    return p256.sign(message, privateKey, { prehash: true, format: 'compact' })
  },
  async digest(bytes) {
    return sha256(bytes)
  },
}
