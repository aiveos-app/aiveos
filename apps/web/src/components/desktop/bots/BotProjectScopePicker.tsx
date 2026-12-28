import { useState } from 'react'
import { FolderPlus } from 'lucide-react'
import { ALL_RUNNERS_FILTER, folderTail } from './botSidebarUtils'

export interface BotProjectOption {
  runnerId: string
  cwd: string
}

export function BotProjectScopePicker({
  allowCreate,
  runnerOptions,
  formRunnerFilter,
  defaultRunnerId,
  availableProjects,
  formProjectsByRunner,
  runnerName,
  onAllowCreateChange,
  onToggleProject,
  onAddCustomProject,
}: {
  allowCreate: boolean
  runnerOptions: { id: string; name: string; online: boolean }[]
  formRunnerFilter: string
  defaultRunnerId: string
  availableProjects: BotProjectOption[]
  formProjectsByRunner: Record<string, Set<string>>
  runnerName: (id?: string) => string | undefined
  onAllowCreateChange: (value: boolean) => void
  onToggleProject: (runnerId: string, cwd: string) => void
  onAddCustomProject: (runnerId: string, cwd: string) => void
}) {
  const [customPath, setCustomPath] = useState('')
  const targetRunnerForCustom = formRunnerFilter === ALL_RUNNERS_FILTER ? defaultRunnerId : formRunnerFilter

  const visibleProjects = availableProjects.filter(
    (item) => formRunnerFilter === ALL_RUNNERS_FILTER || item.runnerId === formRunnerFilter,
  )
  const totalSelected = Object.values(formProjectsByRunner).reduce((sum, set) => sum + set.size, 0)

  const handleAdd = () => {
    const trimmed = customPath.trim()
    if (!trimmed) return
    onAddCustomProject(targetRunnerForCustom, trimmed)
    setCustomPath('')
  }

  return (
    <div className="space-y-2.5 rounded-xl border border-input bg-secondary/25 p-3.5">
      <label className="flex cursor-pointer items-center justify-between gap-2 text-sm text-foreground">
        <span className="flex items-center gap-2.5">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={allowCreate}
            onChange={(e) => onAllowCreateChange(e.target.checked)}
          />
          <span>允许在授权项目目录新建会话</span>
        </span>
        {allowCreate && <span className="text-xs text-muted-foreground">已授权 {totalSelected} 个目录</span>}
      </label>

      {allowCreate && (
        <div className="space-y-2 pt-1">
          <p className="text-xs text-muted-foreground">
            Bot 仅可在勾选的项目目录中调用 <code className="font-mono">create_session</code> 创建新会话。
          </p>

          <div className="max-h-40 space-y-0.5 overflow-y-auto rounded-lg border border-input bg-background/60 p-1.5">
            {visibleProjects.length === 0 ? (
              <div className="py-3 text-center text-xs text-muted-foreground">
                暂无已发现项目目录，可在下方手动添加绝对路径
              </div>
            ) : (
              visibleProjects.map((item) => {
                const checked = Boolean(formProjectsByRunner[item.runnerId]?.has(item.cwd))
                return (
                  <label
                    key={`${item.runnerId}:${item.cwd}`}
                    className={`flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs transition-colors ${
                      checked ? 'bg-primary/12 text-foreground' : 'text-muted-foreground hover:bg-secondary/60'
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="size-3.5 shrink-0 accent-primary"
                      checked={checked}
                      onChange={() => onToggleProject(item.runnerId, item.cwd)}
                    />
                    <span className="shrink-0 font-medium text-foreground">{folderTail(item.cwd)}</span>
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground">
                      {item.cwd}
                    </span>
                    {runnerOptions.length > 1 && formRunnerFilter === ALL_RUNNERS_FILTER && (
                      <span className="max-w-[84px] shrink-0 truncate rounded bg-secondary px-1.5 py-0.5 text-[11px]">
                        {runnerName(item.runnerId) || item.runnerId}
                      </span>
                    )}
                  </label>
                )
              })
            )}
          </div>

          <div className="flex items-center gap-2">
            <input
              type="text"
              value={customPath}
              onChange={(e) => setCustomPath(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  handleAdd()
                }
              }}
              placeholder={`添加${runnerOptions.length > 1 ? `（${runnerName(targetRunnerForCustom) || targetRunnerForCustom}）` : ''}项目绝对路径…`}
              className="h-8 min-w-0 flex-1 rounded-lg border border-input bg-background px-2.5 font-mono text-xs text-foreground placeholder:font-sans placeholder:text-muted-foreground/70 outline-none focus:border-primary"
            />
            <button
              type="button"
              onClick={handleAdd}
              disabled={!customPath.trim()}
              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-input bg-secondary px-2.5 text-xs font-medium text-foreground hover:bg-secondary/80 disabled:opacity-45"
            >
              <FolderPlus className="size-3.5" />
              添加目录
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
