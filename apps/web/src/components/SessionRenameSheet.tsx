import { useState } from 'react'
import Sheet from './Sheet'
import { Button } from './ui/button'
import { Input } from './ui/input'

export default function SessionRenameSheet({
  title,
  onClose,
  onRename,
}: {
  title: string
  onClose: () => void
  onRename: (name: string) => void | Promise<void>
}) {
  const [name, setName] = useState(title)
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const nextName = name.trim()
  const canSave = !busy && !!nextName && nextName !== title

  return (
    <Sheet title="重命名会话" onClose={onClose} dismissable={!busy}>
      <form
        className="space-y-3 px-4 pt-2 pb-4"
        onSubmit={async (event) => {
          event.preventDefault()
          if (!canSave) return
          setBusy(true)
          setError(undefined)
          try {
            await onRename(nextName)
          } catch (error) {
            setError((error as Error).message)
          } finally {
            setBusy(false)
          }
        }}
      >
        <Input
          autoFocus
          aria-label="会话名称"
          value={name}
          disabled={busy}
          onChange={(event) => setName(event.target.value)}
          className="h-auto py-2.5"
        />
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" disabled={!canSave} className="tap h-auto w-full py-3 text-[15px]">
          {busy ? '保存中…' : '保存'}
        </Button>
      </form>
    </Sheet>
  )
}
