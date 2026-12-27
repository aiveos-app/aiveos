import { useState } from 'react'
import type { RunnerInfo } from '@aiveos/protocol'
import { api } from '../../../lib/api'
import type { WorkspaceSessionGroup } from '../../../lib/desktopSessions'
import { runnerAdminError } from '../../../lib/runnerAdmin'
import Sheet from '../../Sheet'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'

export function RenameProjectSheet({
  project,
  onClose,
  onRename,
}: {
  project: WorkspaceSessionGroup
  onClose: () => void
  onRename: (name: string) => Promise<void>
}) {
  const [name, setName] = useState(project.name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const trimmed = name.trim()
  const canSave = Boolean(trimmed && trimmed !== project.name && trimmed.length <= 100 && !busy)

  async function save() {
    if (!canSave) return
    setBusy(true)
    setError(undefined)
    try {
      await onRename(trimmed)
      onClose()
    } catch (error) {
      setError(error instanceof Error ? error.message : '项目更名失败')
      setBusy(false)
    }
  }

  return (
    <Sheet title="重命名项目" onClose={onClose} dismissable={!busy}>
      <form
        className="space-y-3 px-4 pt-2 pb-4"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <p className="break-all font-mono text-xs text-muted-foreground">{project.cwd}</p>
        <Input
          aria-label="项目名称"
          autoFocus
          maxLength={100}
          value={name}
          disabled={busy}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setName(event.target.value)}
        />
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" className="w-full" disabled={!canSave}>
          {busy ? '保存中…' : '保存'}
        </Button>
      </form>
    </Sheet>
  )
}

export function RenameRunnerSheet({
  runner,
  onClose,
  onRenamed,
}: {
  runner: RunnerInfo
  onClose: () => void
  onRenamed: (id: string, name: string) => void
}) {
  const [name, setName] = useState(runner.name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const trimmed = name.trim()
  const canSave = Boolean(trimmed && trimmed !== runner.name && trimmed.length <= 100 && !busy)

  async function save() {
    if (!canSave) return
    setBusy(true)
    setError(undefined)
    try {
      const renamed = await api.renameRunner(runner.id, trimmed)
      onRenamed(renamed.id, renamed.name)
      onClose()
    } catch (error) {
      setError(runnerAdminError(error))
      setBusy(false)
    }
  }

  return (
    <Sheet title="重命名 Runner" onClose={onClose} dismissable={!busy}>
      <form
        className="space-y-3 px-4 pt-2 pb-4"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <Input
          aria-label="Runner 名称"
          autoFocus
          maxLength={100}
          value={name}
          disabled={busy}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setName(event.target.value)}
        />
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" className="w-full" disabled={!canSave}>
          {busy ? '保存中…' : '保存'}
        </Button>
      </form>
    </Sheet>
  )
}
