import { useRef, useState } from 'react'
import { fileUploadQueue, type LocalUploadSource, type UploadDestination } from '../lib/fileUploads'
import { useRunnerId } from '../lib/runnerScope'

function source(file: File, relativePath = file.name): LocalUploadSource {
  return { file, relativePath, type: 'file', size: file.size }
}

type DirectoryHandle = FileSystemDirectoryHandle & { values(): AsyncIterable<FileSystemHandle> }
type DirectoryPicker = Window & { showDirectoryPicker?: () => Promise<DirectoryHandle> }

async function readHandle(handle: FileSystemHandle, parent = ''): Promise<LocalUploadSource[]> {
  const relativePath = parent + handle.name
  if (handle.kind === 'file') return [source(await (handle as FileSystemFileHandle).getFile(), relativePath)]
  const entries: LocalUploadSource[] = []
  for await (const child of (handle as DirectoryHandle).values()) {
    for (const item of await readHandle(child, relativePath + '/')) entries.push(item)
  }
  return entries.length ? entries : [{ type: 'directory', relativePath, size: 0 }]
}

async function readEntry(entry: FileSystemEntry, parent = ''): Promise<LocalUploadSource[]> {
  const relativePath = parent + entry.name
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject))
    return [source(file, relativePath)]
  }
  if (!entry.isDirectory) return []
  const reader = (entry as FileSystemDirectoryEntry).createReader()
  const result: LocalUploadSource[] = []
  while (true) {
    const children = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject))
    if (!children.length) break
    for (const child of children) {
      for (const item of await readEntry(child, relativePath + '/')) result.push(item)
    }
  }
  return result.length ? result : [{ type: 'directory', relativePath, size: 0 }]
}

export function useFileUploadPicker(runnerName?: string) {
  const runnerId = useRunnerId()
  const files = useRef<HTMLInputElement>(null)
  const directories = useRef<HTMLInputElement>(null)
  const target = useRef<UploadDestination>(null)
  const [error, setError] = useState('')
  const [reading, setReading] = useState(false)
  const destination = (directory: string) => ({ directory, runnerId, runnerName: runnerName || runnerId || '本机' })

  function add(selected: FileList | null) {
    if (!selected?.length || !target.current) return
    const items = Array.from(selected, (file) => source(file, file.webkitRelativePath || file.name))
    fileUploadQueue().add(target.current, items)
  }

  async function pickDirectory(target: UploadDestination, select: () => Promise<DirectoryHandle>) {
    try {
      const handle = await select.call(window)
      setReading(true)
      fileUploadQueue().add(target, await readHandle(handle))
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      const fallback = directories.current
      if (fallback && navigator.userActivation?.isActive) fallback.click()
      else setError('无法读取所选文件夹。可以拖放文件夹，或选择其中的文件上传。')
    } finally {
      setReading(false)
    }
  }

  return {
    error,
    reading,
    pick(directory: string, folder = false) {
      if (!directory) return
      setError('')
      target.current = destination(directory)
      const field = folder ? directories.current : files.current
      const select = (window as DirectoryPicker).showDirectoryPicker
      if (folder && select) {
        void pickDirectory(target.current, select)
        return
      }
      if (field) {
        field.value = ''
        field.click()
      }
    },
    async drop(directory: string, transfer: DataTransfer) {
      if (!directory) return
      setError('')
      const target = destination(directory)
      // Capture File System Entries while the drop event still owns the data.
      const items = Array.from(transfer.items).flatMap((item) => {
        if (item.kind !== 'file') return []
        return [item.webkitGetAsEntry?.() ?? item.getAsFile()]
      })
      const fallback = Array.from(transfer.files, (file) => source(file, file.webkitRelativePath || file.name))
      setReading(true)
      try {
        const entries: LocalUploadSource[] = []
        for (const item of items) {
          if (item instanceof File) entries.push(source(item))
          else if (item) {
            for (const entry of await readEntry(item)) entries.push(entry)
          }
        }
        fileUploadQueue().add(target, entries.length ? entries : fallback)
      } catch {
        setError('无法读取拖入的文件或文件夹，请重新选择。')
      } finally {
        setReading(false)
      }
    },
    inputs: (
      <>
        <input
          ref={files}
          type="file"
          multiple
          hidden
          aria-label="选择要上传的文件"
          onChange={(e) => add(e.target.files)}
        />
        <input
          ref={(field) => {
            directories.current = field
            field?.setAttribute('webkitdirectory', '')
          }}
          type="file"
          multiple
          hidden
          aria-label="选择要上传的文件夹"
          onChange={(e) => add(e.target.files)}
        />
      </>
    ),
  }
}
