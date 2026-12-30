import { type ArchiveJob, processMemoArchive } from './memoArchive'

self.onmessage = async ({ data }: MessageEvent<ArchiveJob>) => {
  try {
    let last = 0
    const result = await processMemoArchive(data, (progress) => {
      const now = Date.now()
      if (now - last >= 150 || progress.processed === progress.total) {
        self.postMessage(progress)
        last = now
      }
    })
    self.postMessage(result)
  } catch {
    self.postMessage({ error: '无法处理加密 ZIP 备份，请检查文件及浏览器可用内存' })
  }
}
