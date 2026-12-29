import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ensureDailyMemoBackup, tightenFilePermissions } from './backup.js'
import type {
  MemoIndexResponse,
  SealedMemoRow,
  SealedMemoWrite,
  SealedMemoChange,
  SealedMemoSync,
} from '@aiveos/protocol'
import type { MemoSession } from './grants.js'
import { MemoStoreError } from '@aiveos/protocol/memo-domain'
import { isEncoded, SealedMemoVault } from './vault.js'

const MAX_MEMOS = 50_000
const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
const TOMBSTONE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000

function validId(id: unknown): id is string {
  return typeof id === 'string' && /^memo_[a-f0-9]{32}$/.test(id)
}

function validateWrite(value: SealedMemoWrite) {
  if (
    !validId(value?.id) ||
    !Number.isSafeInteger(value.version) ||
    value.version <= 0 ||
    !isEncoded(value.summary, 29, 48 * 1024) ||
    !isEncoded(value.body, 29, 448 * 1024) ||
    Object.keys(value).length !== 4
  )
    throw new MemoStoreError('invalid_sealed_memo')
}

const fields = 'id, version, sync_seq AS syncSeq, deleted_at AS deletedAt, summary'

/** Only the opaque record id, revision, synchronization order and trash state are visible to the Hub. */
export class MemoStore {
  readonly vault = new SealedMemoVault(
    () => this.#db,
    () => this.#backup(true),
  )
  #connection?: DatabaseSync
  #file?: string
  #closed = false
  #lastBackupDay = ''

  constructor(private readonly stateDir?: string) {
    if (stateDir) {
      mkdirSync(stateDir, { recursive: true })
      this.#file = join(stateDir, 'memos.sqlite')
    }
  }

  get #db() {
    if (this.#closed) throw new Error('memo_store_closed')
    if (this.#connection) return this.#connection
    const db = new DatabaseSync(this.#file ?? ':memory:')
    try {
      db.exec(`
        PRAGMA busy_timeout = 5000;
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA temp_store = MEMORY;
        CREATE TABLE IF NOT EXISTS sealed_vault (
          id INTEGER PRIMARY KEY CHECK (id=1), envelope TEXT NOT NULL, updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sealed_memos (
          id TEXT PRIMARY KEY, version INTEGER NOT NULL, sync_seq INTEGER NOT NULL UNIQUE,
          deleted_at INTEGER, summary TEXT, body TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_sealed_active ON sealed_memos(deleted_at) WHERE body IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_sealed_purged ON sealed_memos(deleted_at) WHERE body IS NULL;
      `)
      if (this.#file) tightenFilePermissions(this.#file)
      this.#connection = db
      return db
    } catch (err) {
      db.close()
      throw err
    }
  }

  #backup(force = false) {
    this.#lastBackupDay = ensureDailyMemoBackup(this.#db, this.stateDir, this.#lastBackupDay, force)
  }

  get hasGrants() {
    return this.vault.grants.active || this.vault.hasPending
  }

  revokeSession(id: string) {
    this.vault.revoke(id)
  }

  revokeAll() {
    this.vault.revoke()
  }

  suspend() {
    if (!this.#file || this.#closed) return false
    this.#connection?.close()
    this.#connection = undefined
    return true
  }

  close() {
    if (this.#closed) return
    this.#closed = true
    this.revokeAll()
    this.#connection?.close()
    this.#connection = undefined
  }

  #latest() {
    return Number(this.#db.prepare('SELECT COALESCE(MAX(sync_seq),0) AS seq FROM sealed_memos').get()?.seq)
  }

  #transaction<T>(run: (db: DatabaseSync) => T) {
    const db = this.#db
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = run(db)
      db.exec('COMMIT')
      return result
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }

  index(session: MemoSession): MemoIndexResponse {
    const db = this.#db
    const active = this.vault.grants.epoch(session)
    if (active) {
      const now = Date.now()
      const cutoff = now - TRASH_RETENTION_MS
      if (db.prepare('SELECT 1 FROM sealed_memos WHERE deleted_at < ? AND body IS NOT NULL LIMIT 1').get(cutoff))
        this.emptyTrash(session, cutoff)
      db.prepare('DELETE FROM sealed_memos WHERE body IS NULL AND deleted_at < ? AND sync_seq < ?').run(
        now - TOMBSTONE_RETENTION_MS,
        this.#latest(),
      )
    }
    const vault = this.vault.status(session)
    const total = active
      ? Number(
          db.prepare('SELECT COUNT(*) AS n FROM sealed_memos WHERE deleted_at IS NULL AND body IS NOT NULL').get()?.n,
        )
      : 0
    return {
      vault,
      byTargetKey: {},
      total,
      open: 0,
      trashed: vault.trashedCount,
      latestSeq: active ? this.#latest() : 0,
    }
  }

  sync(session: MemoSession, since: number, limit: number): SealedMemoSync {
    const vaultEpoch = this.vault.assertUnlocked(session)
    if (!Number.isSafeInteger(since) || since < 0 || !Number.isInteger(limit) || limit < 1 || limit > 500)
      throw new MemoStoreError('invalid_memo_cursor')
    const changes: SealedMemoChange[] = []
    let hasMore = false
    let bytes = 0
    const rows = this.#db
      .prepare(`SELECT ${fields} FROM sealed_memos WHERE sync_seq > ? ORDER BY sync_seq LIMIT ?`)
      .iterate(since, limit + 1)
    for (const row of rows) {
      if (changes.length >= limit || bytes >= 1024 * 1024) {
        hasMore = true
        break
      }
      const item = row as unknown as SealedMemoChange
      changes.push(item)
      bytes += item.summary?.length ?? 0
    }
    return { latestSeq: changes.at(-1)?.syncSeq ?? since, hasMore, vaultEpoch, changes }
  }

  read(session: MemoSession, ids: string[]): SealedMemoRow[] {
    this.vault.assertUnlocked(session)
    if (!Array.isArray(ids) || !ids.length || ids.length > 32 || !ids.every(validId))
      throw new MemoStoreError('invalid_memo_ids')
    return this.#db
      .prepare(
        `SELECT ${fields}, body FROM sealed_memos WHERE id IN (SELECT value FROM json_each(?)) AND body IS NOT NULL`,
      )
      .all(JSON.stringify(ids)) as unknown as SealedMemoRow[]
  }

  write(session: MemoSession, rows: SealedMemoWrite[]) {
    this.vault.assertUnlocked(session)
    if (!Array.isArray(rows) || !rows.length || rows.length > 100) throw new MemoStoreError('invalid_sealed_memo')
    for (const row of rows) validateWrite(row)
    const saved = this.#transaction((db) => {
      const add = rows.filter((row) => row.version === 1).length
      if (
        add &&
        Number(db.prepare('SELECT COUNT(*) AS n FROM sealed_memos WHERE body IS NOT NULL').get()?.n) + add > MAX_MEMOS
      )
        throw new MemoStoreError('memo_limit_reached', 409)
      let seq = this.#latest()
      const insert = db.prepare(
        'INSERT INTO sealed_memos(id,version,sync_seq,summary,body) VALUES(?,1,?,?,?) ON CONFLICT(id) DO NOTHING',
      )
      const update = db.prepare(
        'UPDATE sealed_memos SET version=?,sync_seq=?,summary=?,body=? WHERE id=? AND version=? AND deleted_at IS NULL',
      )
      return rows.map(({ id, version, summary, body }) => {
        seq += 1
        const result =
          version === 1 ? insert.run(id, seq, summary, body) : update.run(version, seq, summary, body, id, version - 1)
        if (!result.changes) {
          const [current] = this.read(session, [id])
          if (!current || current.deletedAt) throw new MemoStoreError('memo_not_found', 404)
          throw new MemoStoreError('memo_version_conflict', 409, { current })
        }
        return { id, syncSeq: seq }
      })
    })
    this.#backup()
    return { saved }
  }

  trash(session: MemoSession, id: string, action: 'delete' | 'restore' | 'purge') {
    this.vault.assertUnlocked(session)
    if (!validId(id)) throw new MemoStoreError('invalid_memo_id')
    const syncSeq = this.#latest() + 1
    const sql = action === 'purge' ? 'body=NULL, summary=NULL, ' : ''
    const result = this.#db
      .prepare(`UPDATE sealed_memos SET ${sql} deleted_at=?,sync_seq=? WHERE id=? AND body IS NOT NULL`)
      .run(action === 'restore' ? null : Date.now(), syncSeq, id)
    if (!result.changes) throw new MemoStoreError('memo_not_found', 404)
    this.#backup()
    return { ok: true }
  }

  emptyTrash(session: MemoSession, cutoff = Number.MAX_SAFE_INTEGER) {
    this.vault.assertUnlocked(session)
    const deleted = this.#transaction((db) => {
      const records = db.prepare('SELECT id FROM sealed_memos WHERE deleted_at < ? AND body IS NOT NULL').all(cutoff)
      const purge = db.prepare('UPDATE sealed_memos SET body=NULL,summary=NULL,deleted_at=?,sync_seq=? WHERE id=?')
      const now = Date.now()
      let seq = this.#latest()
      for (const row of records) purge.run(now, ++seq, row.id)
      return records.length
    })
    if (deleted) this.#backup()
    return { ok: true, deleted }
  }
}
