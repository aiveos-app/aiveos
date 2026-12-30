import type { ImportMemosResponse, MemoItem } from '@aiveos/protocol'
import { withMemoPassphrase } from './memoProtection'
import { WEB_BUILD } from './build'
import { downloadBlob } from './download'
import { memoSessionSignal } from './memoSession'
import { isNetworkLikeError } from './memoOutbox'
import type { ArchiveProgress } from './memoArchive'
import { runMemoArchive } from './memoArchiveClient'
import { backupTime, memoBackupBatches } from './memoBackupFormat'

const RETRY_DELAYS = [800, 2000]

export type MemoTransferProgress = ArchiveProgress & { imported?: number; skipped?: number }

export type MemoFileRequest = { kind: 'export' } | { kind: 'import'; file: File }

export async function transferMemoFile(
  request: MemoFileRequest,
  passphrase: string,
  cancel: AbortSignal,
  onProgress?: (progress: MemoTransferProgress) => void,
  backupPassword?: string,
) {
  const signal = AbortSignal.any([memoSessionSignal(), cancel])
  const result = await withMemoPassphrase(
    passphrase,
    async (backup) => {
      if (request.kind === 'export') {
        const stamp = { exportedAt: Date.now(), webVersion: WEB_BUILD.version }
        const blob = await backup.exportJsonl(signal)
        const zip = await runMemoArchive(
          { kind: 'export', blob, password: passphrase.trim(), stamp },
          signal,
          onProgress,
        )
        return { zip, date: backupTime(stamp.exportedAt).slice(0, 10) }
      }
      if (!request.file.name.toLowerCase().endsWith('.zip')) throw new Error('请选择加密的 .zip 备份文件')
      const password = backupPassword?.trim() || passphrase.trim()
      const payload = await runMemoArchive({ kind: 'import', blob: request.file, password }, signal, onProgress)
      let imported = 0
      let skipped = 0
      for await (const { memos, total } of memoBackupBatches(payload, signal)) {
        if (!imported && !skipped) onProgress?.({ processed: 0, total, imported, skipped })
        if (memos.length) {
          const res = await sendBatchWithRetry(memos, (items) => {
            signal.throwIfAborted()
            return backup.importMemos({ memos: items }, signal)
          })
          signal.throwIfAborted()
          imported += res.imported
          skipped += res.skipped
        }
        const processed = imported + skipped
        onProgress?.({ imported, skipped, processed, total })
      }
      return { imported, skipped }
    },
    signal,
  )
  signal.throwIfAborted()
  if (result.zip) {
    downloadBlob(`aiveos-memos-${result.date}.zip`, result.zip)
    return '已开始下载全部备忘录的加密 ZIP 备份'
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
