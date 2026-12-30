import type { ImportMemosResponse, MemoItem } from '@aiveos/protocol'
import { withMemoPassphrase } from './memoProtection'
import { downloadBlob } from './download'
import { memoSessionSignal } from './memoSession'
import { isNetworkLikeError } from './memoOutbox'

const BATCH_MAX_ITEMS = 100
const BATCH_MAX_BYTES = 384 * 1024
const RETRY_DELAYS = [800, 2000]

export interface MemoImportProgress {
  processed: number
  total?: number
  imported: number
  skipped: number
  percent: number
}

export type MemoFileRequest = { kind: 'export' } | { kind: 'import'; file: File }

export async function transferMemoFile(
  request: MemoFileRequest,
  passphrase: string,
  signal: AbortSignal,
  onProgress?: (progress: MemoImportProgress) => void,
) {
  const session = memoSessionSignal()
  const result = await withMemoPassphrase(
    passphrase,
    async (backup) => {
      if (request.kind === 'import') {
        return importMemosFromFile(request.file, (memos) => backup.importMemos({ memos }), onProgress, signal)
      }
      return backup.exportJsonl(signal)
    },
    signal,
  )
  session.throwIfAborted()
  signal.throwIfAborted()
  if (result instanceof Blob) {
    const stamp = new Date().toISOString().slice(0, 10)
    downloadBlob(`aiveos-memos-${stamp}.jsonl`, result)
    return '已开始下载全部备忘录备份（.jsonl）'
  }
  return `导入完成：新增 ${result.imported} 条，跳过已存在/无效 ${result.skipped} 条`
}

async function sendBatchWithRetry(
  batch: Array<Partial<MemoItem>>,
  sendBatch: (memos: Array<Partial<MemoItem>>) => Promise<ImportMemosResponse>,
): Promise<ImportMemosResponse> {
  let lastErr: unknown
  for (let attempt = 0; attempt <= RETRY_DELAYS.length; attempt += 1) {
    try {
      return await sendBatch(batch)
    } catch (err) {
      lastErr = err
      if (!isNetworkLikeError(err) || attempt === RETRY_DELAYS.length) throw err
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS[attempt]))
    }
  }
  throw lastErr
}

function estimateBytes(item: Partial<MemoItem>): number {
  return (item.content?.length ?? 0) * 2 + (item.title?.length ?? 0) * 2 + 256
}

async function isJsonlFile(file: File): Promise<boolean> {
  const lower = file.name.toLowerCase()
  if (lower.endsWith('.jsonl') || lower.endsWith('.ndjson')) return true
  if (lower.endsWith('.json')) return false
  const head = (await file.slice(0, 512).text()).trimStart()
  return head.startsWith('{"format":"aiveos-memos-jsonl-v1"')
}

/**
 * Imports a `.jsonl` (streamed line-by-line) or legacy `.json` backup in
 * 4G-friendly batches (~100 items / <= 384 KB per request) with live progress.
 */
export async function importMemosFromFile(
  file: File,
  sendBatch: (memos: Array<Partial<MemoItem>>) => Promise<ImportMemosResponse>,
  onProgress?: (progress: MemoImportProgress) => void,
  cancel?: AbortSignal,
): Promise<ImportMemosResponse> {
  const session = cancel ? AbortSignal.any([memoSessionSignal(), cancel]) : memoSessionSignal()
  const send = async (items: Array<Partial<MemoItem>>) => {
    session.throwIfAborted()
    const result = await sendBatch(items)
    session.throwIfAborted()
    return result
  }
  const jsonl = await isJsonlFile(file)
  let imported = 0
  let skipped = 0
  let processed = 0
  let totalHint: number | undefined

  const emit = (percent: number) => {
    onProgress?.({ processed, total: totalHint, imported, skipped, percent: Math.min(100, Math.max(0, percent)) })
  }

  if (jsonl) {
    const reader = file.stream().getReader()
    const decoder = new TextDecoder('utf-8')
    let buffer = ''
    let bytesRead = 0
    let batch: Array<Partial<MemoItem>> = []
    let batchBytes = 0

    const flush = async () => {
      if (batch.length === 0) return
      const res = await sendBatchWithRetry(batch, send)
      imported += res.imported
      skipped += res.skipped
      processed += batch.length
      batch = []
      batchBytes = 0
      const pct =
        totalHint && totalHint > 0
          ? Math.round((processed / totalHint) * 100)
          : file.size > 0
            ? Math.min(99, Math.round((bytesRead / file.size) * 100))
            : 50
      emit(pct)
    }

    const consumeLine = async (rawLine: string) => {
      const line = rawLine.trim()
      if (!line) return
      let parsed: Record<string, unknown>
      try {
        parsed = JSON.parse(line) as Record<string, unknown>
      } catch {
        skipped += 1
        processed += 1
        return
      }
      if (parsed.format === 'aiveos-memos-jsonl-v1') {
        if (typeof parsed.count === 'number' && parsed.count >= 0) totalHint = parsed.count
        return
      }
      const item = parsed as Partial<MemoItem>
      batch.push(item)
      batchBytes += estimateBytes(item)
      if (batch.length >= BATCH_MAX_ITEMS || batchBytes >= BATCH_MAX_BYTES) {
        await flush()
      }
    }

    while (true) {
      session.throwIfAborted()
      const { value, done } = await reader.read()
      if (done) break
      if (value) {
        bytesRead += value.byteLength
        buffer += decoder.decode(value, { stream: true })
        let nl = buffer.indexOf('\n')
        while (nl >= 0) {
          const line = buffer.slice(0, nl)
          buffer = buffer.slice(nl + 1)
          await consumeLine(line)
          nl = buffer.indexOf('\n')
        }
      }
    }
    buffer += decoder.decode()
    if (buffer.trim()) await consumeLine(buffer)
    await flush()
    emit(100)
    return { imported, skipped }
  }

  // Legacy `.json` format (`{ memos: [...] }` or `[...]`) chunked into 4G-safe batches
  const raw = JSON.parse(await file.text()) as { memos?: Array<Partial<MemoItem>> } | Array<Partial<MemoItem>>
  const memos = Array.isArray(raw) ? raw : Array.isArray(raw?.memos) ? raw.memos : null
  if (!memos) throw new Error('无效的备份文件格式，请选择 .jsonl 或 .json 备份文件')

  totalHint = memos.length
  let batch: Array<Partial<MemoItem>> = []
  let batchBytes = 0

  const flushJson = async () => {
    if (batch.length === 0) return
    const res = await sendBatchWithRetry(batch, send)
    imported += res.imported
    skipped += res.skipped
    processed += batch.length
    batch = []
    batchBytes = 0
    emit(totalHint ? Math.round((processed / totalHint) * 100) : 100)
  }

  for (const item of memos) {
    batch.push(item)
    batchBytes += estimateBytes(item)
    if (batch.length >= BATCH_MAX_ITEMS || batchBytes >= BATCH_MAX_BYTES) {
      await flushJson()
    }
  }
  await flushJson()
  emit(100)
  return { imported, skipped }
}
