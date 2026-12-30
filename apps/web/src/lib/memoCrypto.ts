import type { MemoChallenge, MemoEnvelope, MemoProof, SealedMemoChange } from '@aiveos/protocol'
import { evaluateMemoPassphrase, memoProofMessage } from '@aiveos/protocol/memos'
import { ApiError } from './apiClient/http'

import { encode, decode, type Bytes, type MemoCipher, type MemoAes } from './memoCipher'
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
const random = (length: number) => crypto.getRandomValues(new Uint8Array(length))

async function encrypt(key: MemoAes, aad: string, data: Bytes) {
  const iv = random(12)
  const ct = await key.encrypt(iv, encoder.encode(aad), data)
  const result = new Uint8Array(12 + ct.byteLength)
  result.set(iv)
  result.set(new Uint8Array(ct), 12)
  return encode(result)
}

async function decrypt(key: MemoAes, aad: string, encoded: string) {
  const data = decode(encoded)
  return key.decrypt(data.subarray(0, 12), encoder.encode(aad), data.subarray(12))
}

function derive(passphrase: string, salt: Bytes, signal: AbortSignal): Promise<Bytes> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./memoKdf.worker.ts', import.meta.url), { type: 'module' })
    const finish = (key?: Bytes) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      worker.terminate()
      if (key?.length === 32) resolve(key)
      else reject(signal.reason ?? new Error('本机无法完成口令计算，请检查浏览器的可用内存和 WebAssembly 支持'))
    }
    const abort = () => finish()
    const timer = setTimeout(abort, 30_000)
    signal.addEventListener('abort', abort, { once: true })
    worker.onmessage = (ev) => finish(ev.data)
    worker.onerror = abort
    worker.postMessage({ passphrase: passphrase.trim(), salt })
  })
}

async function passKey(cipher: MemoCipher, passphrase: string, salt: string, signal: AbortSignal) {
  const raw = await derive(passphrase, decode(salt), signal)
  try {
    return await cipher.aes(raw)
  } finally {
    raw.fill(0)
  }
}

function formatRecovery(bytes: Bytes) {
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()
  return `AIVE-${hex.match(/.{8}/g)?.join('-')}`
}

function recoveryBytes(raw: string) {
  const hex = raw.toUpperCase().replace(/[\s-]/g, '').replace(/^AIVE/, '')
  if (!/^[0-9A-F]{64}$/.test(hex)) throw new ApiError('invalid_recovery_key', 403, 'invalid_recovery_key')
  return Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16))
}

function wrapContext(meta: Pick<MemoEnvelope, 'vaultId' | 'publicKey'>, role: string) {
  return JSON.stringify(['aiveos-memos:key:v1', meta.vaultId, meta.publicKey, role])
}

async function openKeyBundle(
  cipher: MemoCipher,
  meta: MemoEnvelope,
  secret: string,
  recovery: boolean,
  signal: AbortSignal,
) {
  if (meta.v !== 1) throw new Error('不支持的备忘录加密版本')
  const raw = recovery ? recoveryBytes(secret) : undefined
  const key = raw ? await cipher.aes(raw) : await passKey(cipher, secret, meta.salt, signal)
  raw?.fill(0)
  try {
    const context = wrapContext(meta, recovery ? 'recovery' : 'password')
    const data = await decrypt(key, context, recovery ? meta.recoveryWrap : meta.passWrap)
    if (data.length !== 64) {
      data.fill(0)
      throw new Error('invalid_memo_envelope')
    }
    return data
  } catch {
    const code = recovery ? 'invalid_recovery_key' : 'invalid_passphrase'
    throw new ApiError(code, 403, code)
  } finally {
    key.dispose()
  }
}

export async function verifyMemoPassphrase(
  cipher: MemoCipher,
  meta: MemoEnvelope,
  secret: string,
  signal: AbortSignal,
) {
  const bundle = await openKeyBundle(cipher, meta, secret, false, signal)
  bundle.fill(0)
  signal.throwIfAborted()
}

async function unwrap(cipher: MemoCipher, meta: MemoEnvelope, secret: string, recovery: boolean, signal: AbortSignal) {
  const data = await openKeyBundle(cipher, meta, secret, recovery, signal)
  try {
    return { master: data.slice(0, 32), privateKey: data.slice(32), publicKey: decode(meta.publicKey) }
  } finally {
    data.fill(0)
  }
}

async function wrap(cipher: MemoCipher, vaultId: string, master: Bytes, passphrase: string, signal: AbortSignal) {
  const check = evaluateMemoPassphrase(passphrase)
  if (!check.ok) throw new ApiError('weak_passphrase', 400, `passphrase_${check.issue}`)
  const salt = encode(random(16))
  const pass = await passKey(cipher, passphrase, salt, signal)
  const pair = await cipher.generate()
  const publicKey = encode(pair.publicKey)
  const recovery = random(32)
  const recover = await cipher.aes(recovery)
  const bundle = new Uint8Array(64)
  bundle.set(master)
  bundle.set(pair.privateKey, 32)
  try {
    const context = { vaultId, publicKey }
    const passWrap = await encrypt(pass, wrapContext(context, 'password'), bundle)
    const recoveryWrap = await encrypt(recover, wrapContext(context, 'recovery'), bundle)
    const next: MemoEnvelope = { v: 1, vaultId, publicKey, salt, passWrap, recoveryWrap }
    return { next, recoveryKey: formatRecovery(recovery), pair }
  } finally {
    bundle.fill(0)
    recovery.fill(0)
    pass.dispose()
    recover.dispose()
  }
}

export interface MemoSecrets {
  vaultId: string
  data: MemoAes
  cipher: MemoCipher
}

export type MemoKeyAction = 'setup' | 'unlock' | 'change' | 'recover'

/** Only proof is sent to the host. Every rotation also replaces the signing key and recovery key. */
export async function prepareMemoProof(
  cipher: MemoCipher,
  challenge: MemoChallenge,
  action: MemoKeyAction,
  secret: string,
  newPassphrase: string,
  signal: AbortSignal,
) {
  const { nonce, envelope } = challenge
  if (action === 'setup' && envelope)
    throw new ApiError('memo_vault_already_enabled', 409, 'memo_vault_already_enabled')
  if (action !== 'setup' && !envelope) throw new ApiError('memo_vault_uninitialized', 423, 'memo_vault_uninitialized')
  const current = envelope ? await unwrap(cipher, envelope, secret, action === 'recover', signal) : undefined
  const vaultId = envelope?.vaultId ?? encode(random(16))
  const master = current?.master ?? random(32)
  let changed: Awaited<ReturnType<typeof wrap>> | undefined
  try {
    if (action !== 'unlock') changed = await wrap(cipher, vaultId, master, newPassphrase, signal)
    const signer = current ?? changed?.pair
    if (!signer) throw new Error('memo_signer_unavailable')
    signal.throwIfAborted()
    const message = encoder.encode(memoProofMessage(nonce, changed?.next))
    const signature = encode(await cipher.sign(signer.privateKey, signer.publicKey, message))
    const proof: MemoProof = { nonce, signature, next: changed?.next }
    const keys: MemoSecrets = { vaultId, data: await cipher.aes(master), cipher }
    return { proof, keys, recoveryKey: changed?.recoveryKey ?? '' }
  } finally {
    current?.privateKey.fill(0)
    changed?.pair.privateKey.fill(0)
    master.fill(0)
  }
}

type RecordRef = Pick<SealedMemoChange, 'id' | 'version'>
type Role = 'summary' | 'body'

function recordContext(vaultId: string, { id, version }: RecordRef, role: Role) {
  return JSON.stringify(['aiveos-memos:record:v1', vaultId, id, version, role])
}

export function sealMemo(keys: MemoSecrets, ref: RecordRef, role: Role, value: unknown) {
  return encrypt(keys.data, recordContext(keys.vaultId, ref, role), encoder.encode(JSON.stringify(value)))
}

export async function openMemo<T>(keys: MemoSecrets, ref: RecordRef, role: Role, ct: string): Promise<T> {
  try {
    const pt = await decrypt(keys.data, recordContext(keys.vaultId, ref, role), ct)
    return JSON.parse(decoder.decode(pt))
  } catch {
    throw new ApiError('备忘录完整性校验失败，无法解密', 422, 'invalid_memo_ciphertext')
  }
}
