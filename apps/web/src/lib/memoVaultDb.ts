import type { MemoItem, MemoSummary } from '@aiveos/protocol'
import type { MemoOutboxOp } from './memoOutbox'
import { notifyMemoAccessLost } from './memoSession'
import { workbenchNamespace } from './runtime'

export function memoDatabaseName(namespace: string): string {
  return `aiveos-memos-encrypted-v1:${encodeURIComponent(namespace)}`
}
const DB_VERSION = 1
const MAX_CACHED_BODIES = 100

interface EncryptedRecord {
  id: string
  iv: Uint8Array
  ct: ArrayBuffer
  touchedAt: number
}

interface MetaRecord {
  key: 'state'
  vaultEpoch: string
  lastSeq: number
}

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

export function isEncryptedDbSupported(): boolean {
  return typeof indexedDB !== 'undefined' && typeof crypto !== 'undefined' && Boolean(crypto.subtle)
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64)
  const buf = new ArrayBuffer(binary.length)
  const bytes = new Uint8Array(buf)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('idb_request_failed'))
  })
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('idb_tx_failed'))
    tx.onabort = () => reject(tx.error ?? new Error('idb_tx_aborted'))
  })
}

async function openRawDatabase(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' })
      if (!db.objectStoreNames.contains('summaries')) db.createObjectStore('summaries', { keyPath: 'id' })
      if (!db.objectStoreNames.contains('bodies')) db.createObjectStore('bodies', { keyPath: 'id' })
      if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'id' })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('idb_open_failed'))
  })
}

/**
 * Zero-plaintext-on-disk encrypted IndexedDB replica.
 * - All summaries, cached bodies, and offline outbox entries are encrypted with AES-256-GCM
 *   using a per-unlock cache key generated locally in a secure context.
 * - The key lives ONLY in JS RAM; on remote HTTP or when Web Crypto is unavailable,
 *   this class refuses to write anything to disk (transparent pure-RAM fallback).
 */
export class MemoVaultDb {
  #db: IDBDatabase | null = null
  #key: CryptoKey | null = null
  #epoch = ''
  #name?: string
  #generation = 0

  get active(): boolean {
    return Boolean(this.#db && this.#key && this.#epoch)
  }

  get epoch(): string {
    return this.#epoch
  }

  async open(vaultEpoch: string, cacheKeyBase64: string): Promise<boolean> {
    if (!isEncryptedDbSupported() || !vaultEpoch || !cacheKeyBase64) {
      this.close()
      return false
    }
    const name = memoDatabaseName(workbenchNamespace())
    if (this.#db && this.#key && this.#epoch === vaultEpoch && this.#name === name) return true
    this.close()
    const generation = this.#generation
    this.#name = name
    let db: IDBDatabase | undefined

    try {
      const rawKey = base64ToBytes(cacheKeyBase64)
      const cryptoKey = await crypto.subtle.importKey('raw', rawKey, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
      if (generation !== this.#generation) return false
      db = await openRawDatabase(name)
      if (generation !== this.#generation) return false

      // Verify vaultEpoch; if server restarted / re-unlocked, wipe stale ciphertext
      const tx = db.transaction(['meta', 'summaries', 'bodies', 'outbox'], 'readwrite')
      const metaStore = tx.objectStore('meta')
      const meta = (await reqToPromise(metaStore.get('state'))) as MetaRecord | undefined
      if (!meta || meta.vaultEpoch !== vaultEpoch) {
        tx.objectStore('summaries').clear()
        tx.objectStore('bodies').clear()
        tx.objectStore('outbox').clear()
        metaStore.put({ key: 'state', vaultEpoch, lastSeq: 0 } satisfies MetaRecord)
      }
      await txDone(tx)

      if (generation !== this.#generation) return false
      db.onversionchange = () => {
        if (generation !== this.#generation) return
        this.close()
        notifyMemoAccessLost()
      }
      this.#db = db
      this.#key = cryptoKey
      this.#epoch = vaultEpoch
      return true
    } catch {
      if (generation === this.#generation) this.close()
      return false
    } finally {
      if (db && db !== this.#db) db.close()
    }
  }

  async wipe(): Promise<void> {
    const name = this.#name
    this.close()
    if (!name || typeof indexedDB === 'undefined') return
    await new Promise<void>((resolve) => {
      try {
        const req = indexedDB.deleteDatabase(name)
        req.onsuccess = req.onerror = req.onblocked = () => resolve()
      } catch {
        resolve()
      }
    })
  }

  close(): void {
    this.#generation++
    this.#name = undefined
    try {
      this.#db?.close()
    } catch {
      // Ignore close errors
    }
    this.#db = null
    this.#key = null
    this.#epoch = ''
  }

  async #encrypt(store: string, id: string, value: unknown): Promise<EncryptedRecord> {
    if (!this.#key) throw new Error('vault_db_closed')
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const aad = textEncoder.encode(`${this.#epoch}:${store}:${id}`)
    const plaintext = textEncoder.encode(JSON.stringify(value))
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, this.#key, plaintext)
    return { id, iv, ct, touchedAt: Date.now() }
  }

  async #decrypt<T>(store: string, rec: EncryptedRecord): Promise<T | null> {
    if (!this.#key) return null
    try {
      const aad = textEncoder.encode(`${this.#epoch}:${store}:${rec.id}`)
      const iv = new Uint8Array(rec.iv)
      const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, this.#key, rec.ct)
      return JSON.parse(textDecoder.decode(pt)) as T
    } catch {
      return null
    }
  }

  async readHydrationState(): Promise<{ lastSeq: number; summaries: MemoSummary[]; outbox: MemoOutboxOp[] }> {
    if (!this.#db || !this.#key) return { lastSeq: 0, summaries: [], outbox: [] }
    try {
      const generation = this.#generation
      const tx = this.#db.transaction(['meta', 'summaries', 'outbox'], 'readonly')
      const [meta, rawSummaries, rawOutbox] = await Promise.all([
        reqToPromise(tx.objectStore('meta').get('state')) as Promise<MetaRecord | undefined>,
        reqToPromise(tx.objectStore('summaries').getAll()) as Promise<EncryptedRecord[]>,
        reqToPromise(tx.objectStore('outbox').getAll()) as Promise<EncryptedRecord[]>,
      ])
      if (generation !== this.#generation || meta?.vaultEpoch !== this.#epoch)
        return { lastSeq: 0, summaries: [], outbox: [] }
      const [decodedSummaries, decodedOutbox] = await Promise.all([
        Promise.all(rawSummaries.map((rec) => this.#decrypt<MemoSummary>('summaries', rec))),
        Promise.all(rawOutbox.map((rec) => this.#decrypt<MemoOutboxOp>('outbox', rec))),
      ])
      if (generation !== this.#generation) return { lastSeq: 0, summaries: [], outbox: [] }
      return {
        lastSeq: meta.lastSeq ?? 0,
        summaries: decodedSummaries.filter((s): s is MemoSummary => Boolean(s)),
        outbox: decodedOutbox.filter((o): o is MemoOutboxOp => Boolean(o)),
      }
    } catch {
      return { lastSeq: 0, summaries: [], outbox: [] }
    }
  }

  async applySummaryDelta(lastSeq: number, upserts: MemoSummary[], deletedIds: string[]): Promise<void> {
    if (!this.#db || !this.#key) return
    try {
      const db = this.#db
      const encrypted = await Promise.all(upserts.map((s) => this.#encrypt('summaries', s.id, s)))
      if (this.#db !== db) return
      const tx = db.transaction(['meta', 'summaries', 'bodies'], 'readwrite')
      const summaryStore = tx.objectStore('summaries')
      const bodyStore = tx.objectStore('bodies')
      for (const rec of encrypted) summaryStore.put(rec)
      for (const id of deletedIds) {
        summaryStore.delete(id)
        bodyStore.delete(id)
      }
      tx.objectStore('meta').put({ key: 'state', vaultEpoch: this.#epoch, lastSeq } satisfies MetaRecord)
      await txDone(tx)
    } catch {
      // Non-fatal persistence error; memory remains source of truth
    }
  }

  async putBody(item: MemoItem): Promise<void> {
    if (!this.#db || !this.#key) return
    try {
      const db = this.#db
      const rec = await this.#encrypt('bodies', item.id, item)
      if (this.#db !== db) return
      const tx = db.transaction(['bodies'], 'readwrite')
      const store = tx.objectStore('bodies')
      store.put(rec)
      const all = (await reqToPromise(store.getAll())) as EncryptedRecord[]
      if (all.length > MAX_CACHED_BODIES) {
        all.sort((a, b) => a.touchedAt - b.touchedAt)
        for (const stale of all.slice(0, all.length - MAX_CACHED_BODIES)) {
          store.delete(stale.id)
        }
      }
      await txDone(tx)
    } catch {
      // Non-fatal
    }
  }

  async getBody(id: string): Promise<MemoItem | null> {
    if (!this.#db || !this.#key) return null
    try {
      const db = this.#db
      const tx = db.transaction(['bodies'], 'readonly')
      const rec = (await reqToPromise(tx.objectStore('bodies').get(id))) as EncryptedRecord | undefined
      if (!rec || db !== this.#db) return null
      const item = await this.#decrypt<MemoItem>('bodies', rec)
      return db === this.#db ? item : null
    } catch {
      return null
    }
  }

  async replaceOutbox(ops: MemoOutboxOp[]): Promise<void> {
    if (!this.#db || !this.#key) return
    try {
      const db = this.#db
      const encrypted = await Promise.all(ops.map((op) => this.#encrypt('outbox', op.opId, op)))
      if (this.#db !== db) return
      const tx = db.transaction(['outbox'], 'readwrite')
      const store = tx.objectStore('outbox')
      store.clear()
      for (const rec of encrypted) store.put(rec)
      await txDone(tx)
    } catch {
      // Non-fatal
    }
  }
}

export const memoVaultDb = new MemoVaultDb()

export const wipeMemoVaultDb = () => memoVaultDb.wipe()
