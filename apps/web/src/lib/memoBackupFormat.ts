import type { MemoItem } from '@aiveos/protocol'

const MEMO_BACKUP_FORMAT = 'aiveos-memos-zip-v1'
export const MAX_BACKUP_BYTES = 256 * 1024 * 1024
export const BACKUP_TOO_LARGE = '备份解压后不能超过 256 MiB'
export const MAX_ITEMS = 50_000
export const MAX_LINE = 512 * 1024
const INVALID = '备份内容不完整或格式不正确'

async function* lines(blob: Blob, signal?: AbortSignal) {
  const reader = blob.stream().getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let pending = ''
  try {
    while (true) {
      signal?.throwIfAborted()
      const { value, done } = await reader.read()
      if (done) break
      const rows = (pending + decoder.decode(value, { stream: true })).split('\n')
      pending = rows.pop() ?? ''
      if (pending.length > MAX_LINE) throw new Error(INVALID)
      for (const row of rows) {
        if (!row || row.length > MAX_LINE) throw new Error(INVALID)
        yield row
      }
    }
    pending += decoder.decode()
    if (pending) yield pending
  } finally {
    await reader.cancel()
  }
}

export const validMemoId = (id: unknown): id is string => typeof id === 'string' && /^memo_[a-f0-9]{32}$/.test(id)

export type BackupStamp = { exportedAt: number; webVersion: string }

export function backupHeader(count: number, stamp?: BackupStamp) {
  return `${JSON.stringify({ format: MEMO_BACKUP_FORMAT, count, ...stamp })}\n`
}

export function backupTime(exportedAt: number) {
  const offset = -new Date(exportedAt).getTimezoneOffset()
  const local = new Date(exportedAt + offset * 60_000).toISOString().slice(0, 19).replace('T', ' ')
  const pad = (value: number) => String(value).padStart(2, '0')
  const minutes = Math.abs(offset)
  return `${local} UTC${offset < 0 ? '-' : '+'}${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`
}

// Only the encrypted index omits content. The worker and client exchange complete rows
// in an immutable Blob so large vaults can be consumed one bounded batch at a time.
export async function* memoBackupBatches(blob: Blob, signal?: AbortSignal, indexOnly = false) {
  let total: number | undefined
  let count = 0
  let bytes = 0
  let memos: (Partial<MemoItem> & { id: string; sha256?: string; path?: string })[] = []
  for await (const line of lines(blob, signal)) {
    const row = JSON.parse(line)
    if (total === undefined) {
      if (
        row?.format !== MEMO_BACKUP_FORMAT ||
        !Number.isSafeInteger(row.count) ||
        row.count < 0 ||
        row.count > MAX_ITEMS
      )
        throw new Error(INVALID)
      total = row.count as number
      continue
    }
    if (
      ++count > total ||
      !validMemoId(row?.id) ||
      !row.target ||
      typeof row.target.type !== 'string' ||
      (indexOnly ? 'content' in row : typeof row.content !== 'string')
    )
      throw new Error(INVALID)
    memos.push(row)
    bytes += line.length * 2
    if (memos.length >= 100 || bytes >= 384 * 1024) {
      yield { memos, total }
      bytes = 0
      memos = []
    }
  }
  if (total === undefined || count !== total) throw new Error(INVALID)
  if (memos.length || !total) yield { memos, total }
}
