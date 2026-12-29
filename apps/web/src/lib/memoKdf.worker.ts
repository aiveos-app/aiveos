import { argon2id } from 'hash-wasm'

self.onmessage = async ({ data }: MessageEvent<{ passphrase: string; salt: Uint8Array }>) => {
  try {
    const key = await argon2id({
      password: data.passphrase,
      salt: data.salt,
      parallelism: 4,
      iterations: 3,
      memorySize: 65536,
      hashLength: 32,
      outputType: 'binary',
    })
    self.postMessage(key)
    key.fill(0)
  } catch {
    self.postMessage(null)
  }
}
