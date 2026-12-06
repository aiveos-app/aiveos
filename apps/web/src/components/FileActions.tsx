import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactElement } from 'react'
import { ContextMenu, Dialog, DropdownMenu } from 'radix-ui'
import { Copy, Download, Ellipsis, FilePlus2, FolderPlus, Pencil, Trash2, Upload } from 'lucide-react'
import type { FileEntry } from '@aiveos/protocol'
import { ApiError, useRunnerApi } from '../lib/api'
import { useRunnerFileSnapshots } from '../lib/fileSnapshots'
import { filePathKey } from '../lib/fileLink'
import { useRunnerId } from '../lib/runnerScope'
import { parentPath } from '../lib/workspace'
import { useWorkbenchStoreApi } from '../lib/workbench'
import { createPortal } from 'react-dom'

const menuClass = 'z-50 min-w-44 rounded-lg border border-border bg-popover p-1 text-foreground shadow-xl'
const itemClass =
  'flex min-h-8 cursor-default items-center gap-2 rounded-md px-2.5 py-1.5 text-xs outline-none data-[highlighted]:bg-accent'

function relativePath(root: string, path: string) {
  const base = filePathKey(root).replace(/\/+$/, '')
  const normalized = filePathKey(path)
  return normalized.startsWith(base + '/')
    ? path.replace(/\\/g, '/').slice(root.replace(/\\/g, '/').replace(/\/+$/, '').length + 1)
    : path
}

async function copyText(value: string) {
  if (navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(value)
      return
    } catch {
      /* fall back on LAN HTTP */
    }
  }
  const field = document.createElement('textarea')
  field.value = value
  field.style.position = 'fixed'
  field.style.opacity = '0'
  document.body.append(field)
  field.select()
  try {
    if (!document.execCommand('copy')) throw new Error('复制失败')
  } finally {
    field.remove()
  }
}

export default function FileActions({
  entry,
  root,
  onChanged,
  onFileChanged,
  onCreate,
  onUpload,
  children,
  mobile = false,
}: {
  entry: FileEntry
  root: string
  onChanged: (entry?: FileEntry) => void
  onFileChanged?: (path: string, replacement?: FileEntry) => void
  onCreate?: (type: FileEntry['type']) => void
  onUpload?: (folder: boolean) => void
  children?: ReactElement
  mobile?: boolean
}) {
  const runnerId = useRunnerId()
  const workbench = useWorkbenchStoreApi()
  const api = useRunnerApi()
  const cache = useRunnerFileSnapshots()
  const [operation, setOperation] = useState<'rename' | 'delete' | null>(null)
  const [name, setName] = useState(entry.name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState<{ text: string; x: number; y: number } | null>(null)
  const noticeRef = useRef<HTMLDivElement>(null)
  const copyRequest = useRef(0)
  const createAfterMenu = useRef<FileEntry['type'] | null>(null)
  const isDirectory = entry.type === 'directory'
  const entryLabel = isDirectory ? '文件夹' : '文件'
  const Menu = mobile ? DropdownMenu : ContextMenu
  useEffect(() => {
    if (!notice) return
    const timeout = window.setTimeout(() => setNotice(null), 1800)
    return () => window.clearTimeout(timeout)
  }, [notice])

  useLayoutEffect(() => {
    const element = noticeRef.current
    if (!notice || !element) return
    const { width, height } = element.getBoundingClientRect()
    const x = notice.x + 12
    const y = notice.y + 12
    element.style.left = `${Math.max(8, Math.min(x, window.innerWidth - width - 8))}px`
    element.style.top = `${Math.max(8, y + height <= window.innerHeight - 8 ? y : notice.y - height - 12)}px`
  }, [notice])

  function ask(action: 'rename' | 'delete') {
    setError('')
    setName(entry.name)
    setOperation(action)
  }
  async function perform() {
    if (!operation || busy) return
    if (cache.hasFileEdits(entry.path, isDirectory)) {
      setError(
        isDirectory
          ? '文件夹内有未保存的修改或正在保存的文件，请先完成编辑。'
          : '文件有未保存的修改或正在保存，请先完成编辑。',
      )
      return
    }
    setBusy(true)
    setError('')
    try {
      let replacement: FileEntry | undefined
      if (operation === 'rename') replacement = await api.renameFile(entry.path, name, entry.type)
      else await api.deleteFile(entry.path, entry.type)
      cache.invalidateFileSnapshot(entry.path, isDirectory)
      if (replacement) cache.invalidateFileSnapshot(replacement.path, isDirectory)
      if (isDirectory) {
        cache.invalidateDirectorySnapshot(entry.path, true)
        if (replacement) cache.invalidateDirectorySnapshot(replacement.path, true)
      }
      cache.invalidateDirectorySnapshot(parentPath(entry.path))
      if (onFileChanged) onFileChanged(entry.path, replacement)
      else workbench.getState().fileChanged(entry.path, replacement, runnerId, isDirectory)
      setOperation(null)
      onChanged(replacement)
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 409
          ? '该名称已存在，请使用其他名称。'
          : err instanceof Error
            ? err.message
            : `${entryLabel}操作失败`,
      )
    } finally {
      setBusy(false)
    }
  }
  function copy(value: string, event: MouseEvent<HTMLElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    const x = event.detail ? event.clientX : rect.left + rect.width / 2
    const y = event.detail ? event.clientY : rect.top + rect.height / 2
    const request = ++copyRequest.current
    const show = (text: string) => {
      if (copyRequest.current === request) setNotice({ text, x, y })
    }
    void copyText(value).then(
      () => show('已复制路径'),
      () => show('复制失败，请重试'),
    )
  }
  return (
    <>
      <Menu.Root>
        <Menu.Trigger asChild>
          {mobile ? (
            <button
              type="button"
              aria-label={`${entry.name} 的${entryLabel}操作`}
              className="tap shrink-0 rounded-lg text-muted-foreground"
            >
              <Ellipsis className="size-5" />
            </button>
          ) : (
            children
          )}
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Content
            collisionPadding={8}
            className={menuClass}
            aria-label={`${entryLabel}操作`}
            onCloseAutoFocus={(event) => {
              const type = createAfterMenu.current
              createAfterMenu.current = null
              if (type && onCreate) {
                event.preventDefault()
                onCreate(type)
              }
            }}
          >
            {onCreate && isDirectory && (
              <>
                <Menu.Item className={itemClass} onSelect={() => (createAfterMenu.current = 'file')}>
                  <FilePlus2 className="size-3.5" />
                  新建文件
                </Menu.Item>
                <Menu.Item className={itemClass} onSelect={() => (createAfterMenu.current = 'directory')}>
                  <FolderPlus className="size-3.5" />
                  新建文件夹
                </Menu.Item>
                <Menu.Separator className="my-1 h-px bg-border" />
              </>
            )}
            {onUpload && isDirectory && (
              <>
                <Menu.Item className={itemClass} onSelect={() => onUpload(false)}>
                  <Upload className="size-3.5" />
                  上传文件
                </Menu.Item>
                <Menu.Item className={itemClass} onSelect={() => onUpload(true)}>
                  <Upload className="size-3.5" />
                  上传文件夹
                </Menu.Item>
                <Menu.Separator className="my-1 h-px bg-border" />
              </>
            )}
            {!isDirectory && (
              <Menu.Item asChild className={itemClass}>
                <a href={api.fileDownloadUrl(entry.path)} download>
                  <Download className="size-3.5" />
                  下载
                </a>
              </Menu.Item>
            )}
            <Menu.Item className={itemClass} onSelect={() => ask('rename')}>
              <Pencil className="size-3.5" />
              更名
            </Menu.Item>
            <Menu.Item className={itemClass} onClick={(event) => copy(relativePath(root, entry.path), event)}>
              <Copy className="size-3.5" />
              复制相对路径
            </Menu.Item>
            <Menu.Item className={itemClass} onClick={(event) => copy(entry.path, event)}>
              <Copy className="size-3.5" />
              复制绝对路径
            </Menu.Item>
            <Menu.Separator className="my-1 h-px bg-border" />
            <Menu.Item className={itemClass + ' text-destructive'} onSelect={() => ask('delete')}>
              <Trash2 className="size-3.5" />
              删除
            </Menu.Item>
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
      <Dialog.Root
        open={operation !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setOperation(null)
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[80] bg-black/55" />
          <Dialog.Content
            className="fixed left-1/2 top-1/2 z-[81] w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-popover p-5 text-foreground shadow-2xl"
            onEscapeKeyDown={(event) => {
              if (busy) event.preventDefault()
            }}
            onPointerDownOutside={(event) => event.preventDefault()}
          >
            <Dialog.Title className="text-base font-semibold">
              {operation === 'delete' ? `确认删除${entryLabel}？` : `更名${entryLabel}`}
            </Dialog.Title>
            <Dialog.Description className="mt-2 break-all text-sm text-muted-foreground">
              {operation === 'delete'
                ? isDirectory
                  ? '此文件夹及其所有内容将被永久删除，操作无法撤销。'
                  : '此文件将被永久删除，操作无法撤销。'
                : `请输入新的${entryLabel}名。`}
              <span className="mt-2 block font-mono text-xs">{entry.path}</span>
            </Dialog.Description>
            {operation === 'rename' && (
              <input
                aria-label={`新${entryLabel}名`}
                value={name}
                onChange={(event) => setName(event.target.value)}
                disabled={busy}
                className="mt-4 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
              />
            )}
            {error && (
              <p role="alert" className="mt-3 text-sm text-destructive">
                {error}
              </p>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setOperation(null)}
                className="rounded-lg border px-4 py-2 text-sm"
              >
                取消
              </button>
              <button
                type="button"
                disabled={busy || (operation === 'rename' && (!name.trim() || name === entry.name))}
                onClick={() => void perform()}
                className={`rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50 ${operation === 'delete' ? 'bg-destructive text-background' : 'bg-primary text-primary-foreground'}`}
              >
                {busy ? '处理中…' : operation === 'delete' ? '确认删除' : '确认更名'}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      {notice &&
        createPortal(
          <div
            ref={noticeRef}
            role="status"
            className="pointer-events-none fixed z-[90] max-w-[calc(100vw-16px)] rounded-md border border-border bg-popover px-3 py-1.5 text-xs text-foreground shadow-lg"
          >
            {notice.text}
          </div>,
          document.body,
        )}
    </>
  )
}
