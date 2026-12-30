import type { ArchiveJob, ArchiveProgress, ArchiveResult } from './memoArchive'

export function runMemoArchive(
  job: ArchiveJob,
  signal: AbortSignal,
  progress?: (p: ArchiveProgress) => void,
): Promise<Blob> {
  signal.throwIfAborted()
  const worker = new Worker(new URL('./memoArchive.worker.ts', import.meta.url), { type: 'module' })
  let timer: ReturnType<typeof setTimeout>
  let abort: () => void
  return new Promise<Blob>((resolve, reject) => {
    const resetTimeout = () => {
      clearTimeout(timer)
      timer = setTimeout(() => reject(new Error('处理备份超时，请重试')), 120_000)
    }
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    worker.onerror = worker.onmessageerror = () => reject(new Error('浏览器无法处理加密 ZIP 备份'))
    worker.onmessage = ({ data }: MessageEvent<ArchiveResult | ArchiveProgress>) => {
      if ('processed' in data) {
        resetTimeout()
        progress?.(data)
      } else if ('error' in data) reject(new Error(data.error))
      else resolve(data.blob)
    }
    resetTimeout()
    worker.postMessage(job)
  }).finally(() => {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    worker.terminate()
  })
}
