import type { MemoChallenge, MemoIndexResponse, MemoVaultPolicy, MemoVaultStatus } from '@aiveos/protocol'
import { ApiError, type RunnerRequestFn } from './apiClient/http'
import type { MemoKeyAction } from './memoCrypto'
import { memoSessionSignal } from './memoSession'
import { workbenchRuntime } from './runtime'
import type { createSealedMemos } from './sealedMemos'

type SealedApi = ReturnType<typeof createSealedMemos>
type Transfers = Pick<SealedApi, 'exportMemos' | 'importMemos' | 'exportJsonl'>
interface ActiveVault {
  epoch: string
  cacheKey?: string
  api: Omit<SealedApi, keyof Transfers>
  transfers: Transfers
  verify: (passphrase: string, signal: AbortSignal) => Promise<void>
}

let policy: MemoVaultPolicy = {}
let active: ActiveVault | undefined
let acknowledged = false

export function clearMemoSecrets(reset = false) {
  active?.api.dispose()
  active = undefined
  acknowledged = false
  if (reset) policy = {}
}

export function acknowledgeMemoHttp() {
  if (policy.httpCompat && !policy.blocked) acknowledged = true
}

function unlockedVault() {
  if (!active || policy.blocked) throw new ApiError('memo_vault_locked', 423, 'memo_vault_locked')
  return active
}

export function sealedApi() {
  return unlockedVault().api
}

/** Verify the current envelope for this operation only, without renewing the login grant or replacing live keys. */
export async function withMemoPassphrase<T>(
  passphrase: string,
  operation: (transfers: Transfers) => Promise<T> | T,
  cancel?: AbortSignal,
): Promise<T> {
  const vault = unlockedVault()
  const session = memoSessionSignal()
  const signal = cancel ? AbortSignal.any([session, cancel]) : session
  if (!passphrase?.trim()) throw new ApiError('invalid_passphrase', 403, 'invalid_passphrase')
  await vault.verify(passphrase, signal)
  signal.throwIfAborted()
  if (active !== vault) throw new DOMException('保险库已变更', 'AbortError')
  const result = await operation(vault.transfers)
  signal.throwIfAborted()
  if (active !== vault) throw new DOMException('保险库已变更', 'AbortError')
  return result
}

function remoteHttpPage() {
  if (typeof location === 'undefined' || location.protocol !== 'http:') return false
  const host = location.hostname.toLowerCase().replace(/\.$/, '')
  return host !== 'localhost' && host !== '[::1]' && !/^127(?:\.\d{1,3}){3}$/.test(host)
}

export function applyMemoPolicy(res: MemoIndexResponse): MemoIndexResponse {
  const { vault } = res
  const { encryption } = vault
  const remoteHttp = remoteHttpPage()
  const httpCompat = vault.httpCompat === true && remoteHttp && !workbenchRuntime().secureMemosOnly
  let blocked = vault.blocked
  if (encryption !== 'e2ee') blocked = 'untrusted_origin'
  if (
    (!httpCompat && (remoteHttp || !globalThis.isSecureContext || !globalThis.crypto?.subtle)) ||
    typeof globalThis.crypto?.getRandomValues !== 'function' ||
    typeof Worker === 'undefined' ||
    typeof WebAssembly === 'undefined'
  )
    blocked ??= 'secure_context_required'
  if (httpCompat !== policy.httpCompat) clearMemoSecrets()
  policy = { encryption, blocked, httpCompat }
  if (blocked || vault.locked || vault.vaultEpoch !== active?.epoch) clearMemoSecrets()
  if (!active) {
    return {
      byTargetKey: {},
      total: 0,
      trashed: 0,
      latestSeq: 0,
      vault: {
        ...policy,
        state: vault.initialized ? 'locked' : 'uninitialized',
        initialized: vault.initialized,
        locked: true,
        hasRecoveryKey: vault.hasRecoveryKey,
      },
    }
  }
  return { ...res, vault: { ...vault, ...policy, cacheKey: active.cacheKey } }
}

export async function authorizeMemo(request: RunnerRequestFn, action: MemoKeyAction, secret: string, next = '') {
  const signal = memoSessionSignal()
  const { httpCompat } = policy
  if (
    policy.blocked ||
    policy.encryption !== 'e2ee' ||
    (httpCompat && (!acknowledged || workbenchRuntime().secureMemosOnly))
  )
    throw new ApiError('当前连接不能解锁备忘录', 403, 'memo_encryption_mismatch')
  const [cryptoModule, clientModule, cipher, challenge] = await Promise.all([
    import('./memoCrypto'),
    import('./sealedMemos'),
    httpCompat ? import('./memoHttpCipher').then((m) => m.httpCipher) : import('./memoCipher').then((m) => m.webCipher),
    request<MemoChallenge>('/api/memos/sealed/challenge', { method: 'POST' }),
  ])
  signal.throwIfAborted()
  const { keys, proof, recoveryKey } = await cryptoModule.prepareMemoProof(
    cipher,
    challenge,
    action,
    secret,
    next,
    signal,
  )
  try {
    signal.throwIfAborted()
    const { status } = await request<{ status: MemoVaultStatus }>('/api/memos/sealed/authorize', {
      method: 'POST',
      body: JSON.stringify(proof),
    })
    signal.throwIfAborted()
    if (status.encryption !== 'e2ee' || !status.vaultEpoch || status.locked) throw new Error('memo_encryption_mismatch')
    const epoch = status.vaultEpoch
    const bound: RunnerRequestFn = (path, init) => {
      if (active?.epoch !== epoch) throw new DOMException('登录会话已变更', 'AbortError')
      return request(path, init)
    }
    const cacheKey = httpCompat ? undefined : btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    const envelope = proof.next ?? challenge.envelope
    if (!envelope) throw new Error('invalid_memo_envelope')
    const { exportMemos, importMemos, exportJsonl, ...api } = clientModule.createSealedMemos(bound, keys, epoch)
    active?.api.dispose()
    active = {
      epoch,
      cacheKey,
      api,
      transfers: { exportMemos, importMemos, exportJsonl },
      verify: (password, signal) => cryptoModule.verifyMemoPassphrase(cipher, envelope, password, signal),
    }
    return { status: { ...status, httpCompat }, recoveryKey }
  } catch (err) {
    keys.data.dispose()
    throw err
  }
}
