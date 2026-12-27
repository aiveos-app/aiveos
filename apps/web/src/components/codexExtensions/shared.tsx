import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Check, RefreshCw } from 'lucide-react'
import type { GlobalSettingsAgent } from '@aiveos/protocol'
import Sheet from '../Sheet'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '../ui/alert-dialog'
import { Button } from '../ui/button'
import { Textarea } from '../ui/textarea'

const ERRORS: Record<string, string> = {
  runner_offline: '当前执行机离线。',
  path_not_allowed: '当前 Hub 或执行机的 AiveOS 版本还不支持这项设置。',
  codex_global_offline: '当前执行机上的 Codex 尚未就绪。',
  claude_global_offline: '找不到当前执行机上的 Claude Code。',
  claude_global_cli_failed: 'Claude Code 未能完成操作。请检查执行机上的配置后重试。',
  claude_global_config_invalid: '执行机上的 Claude Code 配置无法解析。请修复配置文件后刷新。',
  claude_global_invalid_project: '所选项目已不在当前执行机的工作区内。',
  antigravity_global_offline: '找不到当前执行机上的 Antigravity CLI。',
  antigravity_global_cli_failed: 'Antigravity CLI 未能完成插件操作。请检查执行机的 CLI 版本、登录状态和插件来源。',
  codex_global_unsupported: '当前执行机的 Codex 版本不支持这项操作。',
  codex_global_changed: '其他程序已修改配置。草稿已保留，可以复制草稿后查看最新配置。',
  codex_global_overridden: '设置已写入，当前有效值由更高优先级的配置决定。请刷新查看。',
  codex_global_reload_failed: '配置已写入。Codex 暂未完成重新加载，请刷新确认。',
  codex_global_rpc_failed: 'Codex 未能完成这项操作。请检查执行机上的配置后重试。',
  codex_global_invalid_json: '请输入有效的 JSON 对象。',
  codex_global_invalid_text: '配置必须是 512 KB 以内的文本。',
  codex_global_invalid_mcp_name: '服务名称可使用字母、数字、下划线和连字符。',
  codex_global_invalid_mcp: '请检查服务的传输类型、command 或 url。',
  codex_global_mcp_exists: '已有同名 MCP 服务。',
  codex_global_invalid_hooks: '请检查 Hook 事件名称、匹配规则和处理程序。',
  codex_global_invalid_plugins: '请检查 plugins 数组及其中的插件名称、路径或 options。',
  codex_global_invalid_source: '所选配置文件已不可用，请刷新设置。',
  codex_global_config_invalid: '执行机的配置文件无法解析。请修复文件后刷新。',
  codex_global_status_unavailable: 'OpenCode 暂未报告此 MCP 服务的连接状态。',
  codex_global_invalid_marketplace: '请输入有效的插件来源。',
  codex_global_not_found: '这项设置已不存在，请刷新列表。',
  codex_global_read_only: '此设置由其他配置来源管理。',
  codex_global_invalid_path: '配置文件超出了执行机的设置目录。',
  codex_global_io_error: '无法读写执行机配置。',
}

export type ExtensionProps = { agent: GlobalSettingsAgent; onClose: () => void }

export function errorText(error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  return ERRORS[message] ?? message
}

export function useExtensionSettings<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T>()
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const latest = useRef(0)
  const acting = useRef(false)
  const refresh = useCallback(async () => {
    const request = ++latest.current
    setLoading(true)
    setError(undefined)
    try {
      const result = await load()
      if (request === latest.current) setData(result)
    } catch (error) {
      if (request === latest.current) setError(errorText(error))
    } finally {
      if (request === latest.current) setLoading(false)
    }
  }, [load])

  useEffect(() => {
    void refresh()
    return () => {
      latest.current++
    }
  }, [refresh])

  async function run(action: () => Promise<void>, reload = true) {
    if (acting.current) return
    acting.current = true
    setBusy(true)
    setError(undefined)
    try {
      await action()
      if (reload) await refresh()
    } catch (error) {
      setError(errorText(error))
    } finally {
      acting.current = false
      setBusy(false)
    }
  }

  return { data, error, busy, loading, refresh, run }
}

export function ExtensionSheet({
  title,
  onClose,
  busy,
  loading,
  error,
  refresh,
  actions,
  children,
}: {
  title: string
  onClose: () => void
  busy: boolean
  loading: boolean
  error?: string
  refresh: () => void
  actions?: ReactNode
  children: ReactNode
}) {
  return (
    <Sheet title={title} closeLabel="关闭" onClose={onClose} dismissable={!busy}>
      <div className="min-w-0 space-y-3 px-4 pb-4 pt-2">
        <div className="flex flex-wrap items-center gap-2">
          {actions}
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto text-muted-foreground"
            disabled={loading || busy}
            onClick={refresh}
          >
            <RefreshCw />
            刷新
          </Button>
        </div>
        {loading && (
          <p role="status" className="text-xs text-muted-foreground">
            正在读取执行机设置…
          </p>
        )}
        {error && (
          <p role="alert" className="break-words text-sm text-destructive">
            {error}
          </p>
        )}
        {children}
      </div>
    </Sheet>
  )
}

export function ConfirmChange({
  text,
  detail,
  onClose,
  onConfirm,
}: {
  text: string
  detail: string
  onClose: () => void
  onConfirm: () => void
}) {
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <AlertDialogContent size="sm">
        <AlertDialogTitle>{text}</AlertDialogTitle>
        <AlertDialogDescription className="break-words">{detail}</AlertDialogDescription>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onConfirm}>
            {text}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function JsonEditor({
  label,
  value,
  disabled,
  onChange,
  onSave,
  onCancel,
  children,
}: {
  label: string
  value: string
  disabled: boolean
  onChange: (value: string) => void
  onSave: () => void
  onCancel: () => void
  children?: ReactNode
}) {
  const fieldId = useId()
  return (
    <div className="space-y-3 rounded-lg border border-border/70 p-3">
      {children}
      <label htmlFor={fieldId} className="block space-y-1.5 text-sm">
        <span>{label}</span>
        <Textarea
          id={fieldId}
          value={value}
          wrap="off"
          spellCheck={false}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          className="max-h-[45dvh] min-h-40 overflow-auto font-mono leading-6"
        />
      </label>
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onCancel} disabled={disabled}>
          取消
        </Button>
        <Button size="sm" onClick={onSave} disabled={disabled || !value.trim()}>
          <Check /> 保存
        </Button>
      </div>
    </div>
  )
}
