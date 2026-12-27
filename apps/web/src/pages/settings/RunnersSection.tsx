import type { RunnerInfo } from '@aiveos/protocol'
import { MoreVertical, Plus } from 'lucide-react'
import { useState } from 'react'
import Field from '../../components/Field'
import Sheet from '../../components/Sheet'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { Hint } from '../../components/ui/tooltip'
import { runnerAdminError } from '../../lib/runnerAdmin'
import { setRunnerWorkbenchEnabled } from '../../lib/runnerSnapshot'
import { Section } from './common'

export type RunnerSheet =
  | { kind: 'create' }
  | { kind: 'menu'; runner: RunnerInfo }
  | { kind: 'rotate'; runner: RunnerInfo }
  | { kind: 'delete'; runner: RunnerInfo }

export type RunnerInstall = { id: string; name: string; token: string; rotated: boolean }

export function RunnersSection({
  embedded,
  runners,
  connectionLabel,
  onOpenCreate,
  onOpenMenu,
}: {
  embedded: boolean
  runners: readonly RunnerInfo[]
  connectionLabel: (id: string) => string | undefined
  onOpenCreate: () => void
  onOpenMenu: (runner: RunnerInfo) => void
}) {
  const configurableRunners = runners.filter((runner) => runner.workbenchEnabled !== undefined || runner.managed)
  return (
    <Section
      section="runners"
      action={
        <Hint content="添加执行机">
          <Button
            type="button"
            variant="ghost"
            size={embedded ? 'icon-sm' : 'sm'}
            aria-label="添加执行机"
            className={embedded ? 'text-primary' : 'min-h-11 gap-2 px-3 text-primary'}
            onClick={onOpenCreate}
          >
            <Plus aria-hidden="true" />
            {!embedded && '添加执行机'}
          </Button>
        </Hint>
      }
    >
      {!embedded && configurableRunners.length === 0 && (
        <p className="px-4 py-4 text-sm text-muted-foreground">暂无可管理的执行机</p>
      )}
      {configurableRunners.map((runner) => {
        const status = runner.online ? '在线' : '离线'
        const connection = runner.online && runner.workbenchEnabled !== false ? connectionLabel(runner.id) : undefined
        const statusHint = connection && connection !== status ? `${status} · ${connection}` : status
        return (
          <div
            key={runner.id}
            className={`flex min-w-0 flex-wrap items-center gap-1.5 ${embedded ? 'min-h-10 px-3 py-1' : 'min-h-14 px-3 py-2'}`}
          >
            <Hint content={statusHint}>
              <span role="img" aria-label={status} className="grid size-4 shrink-0 place-items-center">
                <span
                  aria-hidden="true"
                  className={`size-1.5 rounded-full ${runner.online ? 'bg-success' : 'bg-muted-foreground'}`}
                />
              </span>
            </Hint>
            <div className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-foreground/90" title={runner.name}>
                {runner.name}
              </span>
              {!embedded && (
                <span className="block text-xs text-muted-foreground">
                  {status}
                  {runner.workbenchEnabled !== undefined &&
                    (runner.workbenchEnabled ? ' · 工作台已启用' : ' · 工作台已停用')}
                </span>
              )}
            </div>
            {runner.workbenchEnabled !== undefined && <RunnerWorkbenchSwitch runner={runner} compact={embedded} />}
            {runner.managed && (
              <Hint content="更多操作">
                <Button
                  type="button"
                  variant="ghost"
                  size={embedded ? 'icon-sm' : 'icon'}
                  aria-label={`${runner.name} 的操作`}
                  className={embedded ? 'text-muted-foreground' : 'size-11 text-muted-foreground'}
                  onClick={() => onOpenMenu(runner)}
                >
                  <MoreVertical aria-hidden="true" />
                </Button>
              </Hint>
            )}
          </div>
        )
      })}
    </Section>
  )
}

export function RunnerAdminSheets({
  sheet,
  runnerName,
  busy,
  error,
  onNameChange,
  onClose,
  onSelectAction,
  onCreate,
  onRotate,
  onDelete,
}: {
  sheet: RunnerSheet | null
  runnerName: string
  busy: boolean
  error: string | null
  onNameChange: (name: string) => void
  onClose: () => void
  onSelectAction: (sheet: RunnerSheet) => void
  onCreate: () => void
  onRotate: (runner: RunnerInfo) => void
  onDelete: (runner: RunnerInfo) => void
}) {
  if (!sheet) return null

  if (sheet.kind === 'create') {
    return (
      <Sheet title="添加执行机" onClose={onClose}>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            onCreate()
          }}
          className="space-y-4 px-4 pt-2 pb-4"
        >
          <Field label="名称">
            <Input
              autoFocus
              value={runnerName}
              onChange={(event) => onNameChange(event.target.value)}
              placeholder="例如：办公室机器"
              className="h-auto py-3 text-[15px]"
            />
          </Field>
          {error && <p className="text-[12px] text-destructive">{error}</p>}
          <Button type="submit" disabled={busy || !runnerName.trim()} className="tap h-auto w-full py-3.5 text-[15px]">
            {busy ? '添加中…' : '添加并生成安装命令'}
          </Button>
        </form>
      </Sheet>
    )
  }

  if (sheet.kind === 'menu') {
    return (
      <Sheet title={sheet.runner.name} label="执行机操作" onClose={onClose}>
        <div className="space-y-2 px-4 pt-2 pb-4">
          <Button
            type="button"
            variant="secondary"
            onClick={() => onSelectAction({ kind: 'rotate', runner: sheet.runner })}
            className="tap h-auto w-full py-3.5 text-[15px]"
          >
            刷新令牌
          </Button>
          <Button
            type="button"
            variant="destructive"
            onClick={() => onSelectAction({ kind: 'delete', runner: sheet.runner })}
            className="tap h-auto w-full py-3.5 text-[15px]"
          >
            删除执行机
          </Button>
          <Button type="button" variant="ghost" onClick={onClose} className="tap h-auto w-full py-3.5 text-[15px]">
            取消
          </Button>
        </div>
      </Sheet>
    )
  }

  if (sheet.kind === 'rotate') {
    return (
      <Sheet title="刷新令牌" onClose={onClose}>
        <div className="space-y-4 px-4 pt-2 pb-4">
          <p className="text-[13px] text-foreground/85">
            「{sheet.runner.name}」的旧令牌会立即失效，正在连接的执行机会断开。需要在执行机上更新 AIVEOS_RUNNER_TOKEN
            并重启容器。
          </p>
          {error && <p className="text-[12px] text-destructive">{error}</p>}
          <Button
            type="button"
            variant="destructive"
            disabled={busy}
            onClick={() => onRotate(sheet.runner)}
            className="tap h-auto w-full py-3.5 text-[15px]"
          >
            {busy ? '刷新中…' : '确认刷新'}
          </Button>
          <Button type="button" variant="secondary" onClick={onClose} className="tap h-auto w-full py-3.5 text-[15px]">
            取消
          </Button>
        </div>
      </Sheet>
    )
  }

  return (
    <Sheet title="删除执行机" onClose={onClose} dismissable={false}>
      <div className="space-y-4 px-4 pt-2 pb-4">
        <p className="text-[13px] text-foreground/85">
          删除「{sheet.runner.name}」后，它的连接会立即断开，令牌同时作废。
        </p>
        {error && <p className="text-[12px] text-destructive">{error}</p>}
        <Button
          type="button"
          variant="destructive"
          disabled={busy}
          onClick={() => onDelete(sheet.runner)}
          className="tap h-auto w-full py-3.5 text-[15px]"
        >
          {busy ? '删除中…' : '确认删除'}
        </Button>
        <Button type="button" variant="secondary" onClick={onClose} className="tap h-auto w-full py-3.5 text-[15px]">
          取消
        </Button>
      </div>
    </Sheet>
  )
}

function RunnerWorkbenchSwitch({ runner, compact }: { runner: RunnerInfo; compact: boolean }) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const enabled = runner.workbenchEnabled !== false

  async function toggle() {
    setSaving(true)
    setError(undefined)
    try {
      await setRunnerWorkbenchEnabled(runner.id, !enabled)
    } catch (error) {
      setError(`保存失败：${runnerAdminError(error)}`)
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <Hint content="在工作台启用">
        <button
          type="button"
          role="switch"
          aria-label={`在工作台启用 ${runner.name}`}
          aria-checked={enabled}
          disabled={saving}
          onClick={() => void toggle()}
          className={`grid shrink-0 place-items-center rounded-md hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60 ${compact ? 'h-8 px-1.5' : 'size-11'}`}
        >
          <span
            aria-hidden="true"
            className={`relative h-4 w-7 rounded-full ${enabled ? 'bg-primary' : 'bg-muted-foreground/50'}`}
          >
            <span
              className={`absolute top-0.5 left-0.5 size-3 rounded-full bg-background shadow-sm transition-transform ${enabled ? 'translate-x-3' : ''}`}
            />
          </span>
        </button>
      </Hint>
      {error && (
        <p role="alert" className="basis-full pb-1 text-xs text-destructive">
          {error}
        </p>
      )}
    </>
  )
}
