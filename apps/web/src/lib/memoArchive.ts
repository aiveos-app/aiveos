import { validateSnapshot, validateTarget, validateTitle } from '@aiveos/protocol/memo-domain'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { BlobReader, BlobWriter, type FileEntry, ZipReader, ZipWriter } from '@zip.js/zip.js/lib/zip-core-native.js'
import {
  BACKUP_TOO_LARGE,
  MAX_BACKUP_BYTES,
  MAX_ITEMS,
  MAX_LINE,
  type BackupStamp,
  backupHeader,
  backupTime,
  memoBackupBatches,
  validMemoId,
} from './memoBackupFormat'

const INDEX = 'index.jsonl'
const README = 'README.txt'
const INVALID_ZIP = '请选择由备忘录导出的 AES-256 加密 ZIP 备份'
const INVALID_CONTENT = '备份口令不正确或文件已损坏，请检查导出时的口令和备份文件'
const MAX_ZIP_BYTES = MAX_BACKUP_BYTES + 32 * 1024 * 1024
const MAX_INDEX_BYTES = 64 * 1024 * 1024
const MAX_BODY_BYTES = 64 * 1024
const pathFor = (id: string) => `data/${id}.md`
function validPath(name: string) {
  return (
    name === INDEX ||
    name === README ||
    (name.startsWith('data/') && name.endsWith('.md') && validMemoId(name.slice('data/'.length, -'.md'.length)))
  )
}

type ExportJob = { kind: 'export'; blob: Blob; password: string; stamp: BackupStamp }
export type ArchiveJob = ExportJob | { kind: 'import'; blob: Blob; password: string }
export type ArchiveResult = { blob: Blob } | { error: string }
export type ArchiveProgress = { processed: number; total: number }
type Report = (progress: ArchiveProgress) => void

// The ZIP directory is visible without a password. Keep titles and other metadata in
// the encrypted index, and bind each body to its path there (ZIP AES authenticates data only).
async function pack({ blob, password, stamp }: ExportJob, report: Report): Promise<ArchiveResult> {
  if (blob.size > MAX_BACKUP_BYTES) return { error: BACKUP_TOO_LARGE }
  const writer = new ZipWriter(new BlobWriter('application/zip'), {
    useWebWorkers: false,
    password,
    encryptionStrength: 3,
    zipCrypto: false,
  })
  const index: Blob[] = []
  const encoder = new TextEncoder()
  let processed = 0
  let indexSize = 0
  let dataSize = 0
  for await (const { memos, total } of memoBackupBatches(blob)) {
    let lines = processed === 0 ? backupHeader(total, stamp) : ''
    for (const { content, ...meta } of memos) {
      const path = pathFor(meta.id)
      const data = encoder.encode(content)
      if (data.length > MAX_BODY_BYTES) return { error: '备忘录正文超过 64 KiB' }
      lines += `${JSON.stringify({ ...meta, path, sha256: bytesToHex(sha256(data)) })}\n`
      dataSize += data.length
      await writer.add(path, new BlobReader(new Blob([data])))
      report({ processed: ++processed, total })
    }
    const part = new Blob([lines])
    indexSize += part.size
    if (indexSize > MAX_INDEX_BYTES) return { error: '备份索引超过 64 MiB' }
    if (indexSize + dataSize > MAX_BACKUP_BYTES) return { error: BACKUP_TOO_LARGE }
    index.push(part)
  }
  const readme = new Blob([
    [
      'AiveOS 灵舵 · 备忘录备份',
      `导出时间  ${backupTime(stamp.exportedAt)}`,
      `Web 版本  ${stamp.webVersion}`,
      `备忘录    ${processed} 条`,
      '',
      '阅读时，打开 data/ 目录下的 Markdown 文件。可在 index.jsonl 中按标题查找对应路径。',
      '恢复时，在「备忘录安全与备份」中选择「从备份导入」，直接选择原始 ZIP 文件。',
      '解压需要导出时的保险库口令。解压后的文件是明文，请妥善保管。',
      '',
    ].join('\r\n'),
  ])
  if (indexSize + dataSize + readme.size > MAX_BACKUP_BYTES) return { error: BACKUP_TOO_LARGE }
  await writer.add(INDEX, new BlobReader(new Blob(index)))
  await writer.add(README, new BlobReader(readme))
  return { blob: await writer.close() }
}

async function readVerified(entry: FileEntry, password: string) {
  const parts: Blob[] = []
  let size = 0
  await entry.getData(
    new WritableStream<Uint8Array<ArrayBuffer>>({
      write(chunk) {
        size += chunk.byteLength
        if (size > entry.uncompressedSize) throw new Error(INVALID_CONTENT)
        parts.push(new Blob([chunk]))
      },
    }),
    { password },
  )
  if (size !== entry.uncompressedSize) throw new Error(INVALID_CONTENT)
  return new Blob(parts)
}

async function unpack({ blob, password }: ArchiveJob, report: Report): Promise<ArchiveResult> {
  if (blob.size > MAX_ZIP_BYTES) return { error: BACKUP_TOO_LARGE }
  const reader = new ZipReader(new BlobReader(blob), {
    useWebWorkers: false,
    strictness: 'strict',
    checkAuthenticationCode: true,
    checkSignature: true,
  })
  try {
    const entries = new Map<string, FileEntry>()
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    let size = 0
    for await (const item of reader.getEntriesGenerator()) {
      const name = item.filename
      if (
        entries.size >= MAX_ITEMS + 2 ||
        item.directory ||
        item.symlink ||
        entries.has(name) ||
        decoder.decode(item.rawFilename) !== name ||
        !item.encrypted ||
        item.zipCrypto ||
        item.extraFieldAES?.strength !== 3 ||
        item.compressionMethod !== 8 ||
        !validPath(name)
      )
        return { error: INVALID_ZIP }
      if (item.uncompressedSize > (name === INDEX ? MAX_INDEX_BYTES : MAX_BODY_BYTES)) return { error: INVALID_ZIP }
      size += item.uncompressedSize
      if (size > MAX_BACKUP_BYTES) return { error: BACKUP_TOO_LARGE }
      entries.set(name, item)
    }
    const index = entries.get(INDEX)
    if (!index) return { error: INVALID_ZIP }
    entries.delete(INDEX)
    const metadata = await readVerified(index, password)
    const readme = entries.get(README)
    if (readme) {
      await readVerified(readme, password)
      entries.delete(README)
    }
    const expectedCount = entries.size
    const parts = [new Blob([backupHeader(expectedCount)])]
    let payloadSize = parts[0].size
    let processed = 0
    // No batch is released for import until all files have passed authentication and the index matches.
    for await (const { memos, total } of memoBackupBatches(metadata, undefined, true)) {
      if (total !== expectedCount) return { error: INVALID_CONTENT }
      const rows: string[] = []
      for (const { path, sha256: digest, ...meta } of memos) {
        if (path !== pathFor(meta.id)) return { error: INVALID_CONTENT }
        validateTarget(meta.target)
        validateSnapshot(meta.targetSnapshot)
        validateTitle(meta.title)
        const entry = entries.get(path)
        if (!entry) return { error: INVALID_CONTENT }
        entries.delete(path)
        const body = new Uint8Array(await (await readVerified(entry, password)).arrayBuffer())
        if (digest !== bytesToHex(sha256(body))) return { error: INVALID_CONTENT }
        const row = JSON.stringify({ ...meta, content: decoder.decode(body) })
        if (row.length > MAX_LINE) return { error: INVALID_CONTENT }
        rows.push(`${row}\n`)
        report({ processed: ++processed, total })
      }
      const part = new Blob(rows)
      payloadSize += part.size
      if (payloadSize > MAX_BACKUP_BYTES) return { error: BACKUP_TOO_LARGE }
      parts.push(part)
    }
    if (entries.size) return { error: INVALID_CONTENT }
    return { blob: new Blob(parts) }
  } catch {
    return { error: INVALID_CONTENT }
  } finally {
    await reader.close()
  }
}

export async function processMemoArchive(job: ArchiveJob, report: Report = () => {}): Promise<ArchiveResult> {
  if (!job.password.trim()) return { error: '请输入备份口令' }
  return job.kind === 'import' ? unpack(job, report) : pack(job, report)
}
