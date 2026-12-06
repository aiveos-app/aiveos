import { useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Check, FileCode2, Folder, LoaderCircle, X } from 'lucide-react'
import type { FileEntry } from '@aiveos/protocol'
import { ApiError, useRunnerApi } from '../lib/api'
import { useRunnerFileSnapshots } from '../lib/fileSnapshots'
import Sheet from './Sheet'
import { Button } from './ui/button'

function creationError(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 409) return '同名文件或文件夹已存在。'
    if (error.code === 'file_name_invalid') return '请输入有效的名称，名称中不能包含路径分隔符。'
    if (error.code === 'file_create_forbidden') return '当前目录没有写入权限。'
    if (error.status === 403) return '无法在此目录中创建。'
    if (error.status === 404) return '未找到目录，请刷新后重试。'
  }
  return '创建失败，请重试。'
}

export default function FileCreateForm({
  directory,
  type,
  inline = false,
  onCreated,
  onCancel,
}: {
  directory: string
  type: FileEntry['type']
  inline?: boolean
  onCreated: (entry: FileEntry) => void
  onCancel: () => void
}) {
  const api = useRunnerApi()
  const cache = useRunnerFileSnapshots()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const pending = useRef(false)
  const mounted = useRef(false)
  const errorId = useId()
  const label = type === 'directory' ? '文件夹名' : '文件名'
  const title = type === 'directory' ? '新建文件夹' : '新建文件'
  const Icon = type === 'directory' ? Folder : FileCode2

  useLayoutEffect(() => {
    mounted.current = true
    // Focus the name field after the new row or sheet is in the layout.
    const frame = requestAnimationFrame(() => input.current?.focus())
    return () => {
      mounted.current = false
      cancelAnimationFrame(frame)
    }
  }, [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending.current || !name.trim()) return
    pending.current = true
    setBusy(true)
    setError('')
    let entry: FileEntry
    try {
      entry = await api.createFile(directory, name, type)
    } catch (error) {
      if (mounted.current) {
        setError(creationError(error))
        input.current?.focus()
      }
      return
    } finally {
      pending.current = false
      if (mounted.current) setBusy(false)
    }
    cache.invalidateDirectorySnapshot(directory)
    if (entry.type === 'directory') cache.invalidateDirectorySnapshot(entry.path, true)
    else cache.invalidateFileSnapshot(entry.path)
    if (mounted.current) onCreated(entry)
  }

  function handleNameKey(event: KeyboardEvent<HTMLInputElement>) {
    const composing = event.nativeEvent.isComposing || event.keyCode === 229
    if (event.key === 'Enter' && composing) event.preventDefault()
    if (event.key !== 'Escape' || !inline || composing) return
    event.preventDefault()
    event.stopPropagation()
    if (!pending.current) onCancel()
  }

  const form = (
    <form
      aria-label={title}
      aria-busy={busy}
      className={inline ? 'min-w-0 space-y-1 pr-1.5' : 'space-y-3 px-4 pb-4'}
      onSubmit={(event) => void submit(event)}
    >
      {!inline && <p className="break-all font-mono text-xs text-muted-foreground">{directory}</p>}
      <div className="flex min-w-0 items-center gap-1.5">
        {inline && <Icon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />}
        <input
          ref={input}
          value={name}
          type="text"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          readOnly={busy}
          aria-label={label}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          placeholder={label}
          onChange={(event) => {
            setName(event.target.value)
            setError('')
          }}
          onKeyDown={handleNameKey}
          className={
            'min-w-0 flex-1 rounded-md border border-input bg-background text-foreground outline-none focus:border-ring aria-invalid:border-destructive ' +
            (inline ? 'h-7 px-1.5 text-xs' : 'h-11 px-3 text-[16px]')
          }
        />
        {inline && (
          <>
            <button
              type="submit"
              aria-label="创建"
              title="创建（Enter）"
              className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-40"
              disabled={busy || !name.trim()}
            >
              {busy ? <LoaderCircle className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
            </button>
            <button
              type="button"
              aria-label="取消"
              title="取消（Esc）"
              className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-40"
              disabled={busy}
              onClick={onCancel}
            >
              <X className="size-3.5" />
            </button>
          </>
        )}
      </div>
      {error && (
        <p id={errorId} role="alert" className="break-words text-xs text-destructive">
          {error}
        </p>
      )}
      {!inline && (
        <Button type="submit" disabled={busy || !name.trim()} className="min-h-11 w-full">
          {busy ? '创建中…' : '创建'}
        </Button>
      )}
    </form>
  )

  return inline ? (
    form
  ) : (
    <Sheet title={title} onClose={onCancel} dismissable={!busy}>
      {form}
    </Sheet>
  )
}
