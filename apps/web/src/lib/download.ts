import { workbenchRuntime } from './runtime'

export function downloadBlob(filename: string, blob: Blob): void {
  const hostDownload = workbenchRuntime().download
  if (hostDownload) {
    void hostDownload({ blob, filename })
    return
  }
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1_000)
}
