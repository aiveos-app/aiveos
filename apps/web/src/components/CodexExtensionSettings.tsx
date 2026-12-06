import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Check, Plus, RefreshCw } from 'lucide-react'
import type {
  CodexHooksChange,
  CodexMcpChange,
  CodexMcpStatus,
  CodexPluginChange,
  CodexPlugins,
  GlobalSettingsAgent,
} from '@aiveos/protocol'
import { useRunnerApi } from '../lib/api'
import Sheet from './Sheet'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from './ui/alert-dialog'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Textarea } from './ui/textarea'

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

function errorText(error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  return ERRORS[message] ?? message
}

function useExtensionSettings<T>(load: () => Promise<T>) {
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

function ExtensionSheet({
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

function ConfirmChange({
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

function JsonEditor({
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

const MCP_AUTH: Record<CodexMcpStatus['auth'], string> = {
  unknown: '认证状态未知',
  unsupported: '无 OAuth',
  notLoggedIn: '待授权',
  bearerToken: 'Bearer Token',
  oAuth: '已授权',
}

type ExtensionProps = { agent: GlobalSettingsAgent; onClose: () => void }

export function CodexMcpSettingsSheet({ agent, onClose }: ExtensionProps) {
  const api = useRunnerApi().globalSettings[agent]
  const [scope, setScope] = useState<string>()
  const load = useCallback(
    () => api.mcp(agent === 'claude' ? scope : undefined, agent === 'opencode' ? scope : undefined),
    [agent, api, scope],
  )
  const settings = useExtensionSettings(load)
  const { data, busy, loading, run } = settings
  const [draft, setDraft] = useState<{ name: string; text: string; revision: string; create: boolean }>()
  const [checked, setChecked] = useState<{ name: string; status: CodexMcpStatus }>()
  const [authorization, setAuthorization] = useState<{ name: string; url: string }>()
  const [removeName, setRemoveName] = useState<string>()
  const nameId = useId()
  const scopeId = useId()
  const scopes = data?.sources ?? data?.projects
  const activeScope = data?.source ?? data?.project
  const disabled = busy || loading || (scope !== undefined && scope !== activeScope)

  function create(transport: 'stdio' | 'http') {
    if (!data) return
    const definition = transport === 'stdio' ? { command: '', args: [] } : { url: 'https://' }
    let config: object = definition
    if (agent === 'claude') config = { type: transport, ...definition }
    if (agent === 'opencode')
      config = transport === 'stdio' ? { type: 'local', command: [''] } : { type: 'remote', url: 'https://' }
    if (agent === 'antigravity' && transport === 'http') config = { serverUrl: 'https://' }
    setDraft({ name: '', text: JSON.stringify(config, null, 2), revision: data.revision, create: true })
  }

  function update(change: CodexMcpChange) {
    void run(async () => {
      await api.changeMcp({ ...change, project: data?.project, source: data?.source })
      setDraft(undefined)
      setChecked(undefined)
      setAuthorization(undefined)
    })
  }

  return (
    <ExtensionSheet
      title="MCP 服务"
      onClose={onClose}
      {...settings}
      actions={
        data &&
        !draft && (
          <>
            <Button size="sm" variant="outline" onClick={() => create('stdio')} disabled={disabled}>
              <Plus /> 添加 STDIO
            </Button>
            <Button size="sm" variant="outline" onClick={() => create('http')} disabled={disabled}>
              <Plus /> 添加 HTTP
            </Button>
          </>
        )
      }
    >
      {!draft && Boolean(scopes?.length) && (
        <div className="space-y-1.5">
          <label htmlFor={scopeId} className="text-sm">
            {agent === 'opencode' ? '配置文件' : '项目'}
          </label>
          <select
            id={scopeId}
            className="block min-h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
            value={scope ?? activeScope}
            disabled={busy || loading}
            onChange={(event) => {
              setScope(event.target.value)
              setChecked(undefined)
              setAuthorization(undefined)
            }}
          >
            {scopes?.map((directory) => (
              <option key={directory} value={directory}>
                {directory}
              </option>
            ))}
          </select>
          <p className="text-xs text-muted-foreground">
            {agent === 'opencode'
              ? '编辑所选文件中的服务。连接状态来自执行机的 OpenCode 服务。'
              : '启停和连接检查作用于所选项目。'}
          </p>
        </div>
      )}
      {draft ? (
        <JsonEditor
          label="服务配置 JSON"
          value={draft.text}
          disabled={disabled}
          onChange={(text) => setDraft({ ...draft, text })}
          onCancel={() => setDraft(undefined)}
          onSave={() => update({ ...draft, name: draft.name.trim(), action: 'save' })}
        >
          <label htmlFor={nameId} className="block space-y-1.5 text-sm">
            <span>服务名称</span>
            <Input
              id={nameId}
              value={draft.name}
              readOnly={!draft.create}
              disabled={disabled}
              placeholder="project-docs"
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
          </label>
        </JsonEditor>
      ) : (
        data &&
        (data.servers.length === 0 ? (
          <p className="py-5 text-center text-sm text-muted-foreground">还没有配置 MCP 服务</p>
        ) : (
          <ul className="divide-y divide-border/60 border-y border-border/60">
            {data.servers.map((server) => (
              <li key={server.name} className="space-y-2 py-3">
                <div className="flex items-baseline justify-between gap-3">
                  <h3 className="min-w-0 break-all text-sm font-medium">{server.name}</h3>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {server.transport?.toUpperCase() ?? '未知类型'} · {server.enabled ? '已启用' : '已停用'}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {agent !== 'antigravity' && (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={disabled || !server.enabled}
                      onClick={() =>
                        void run(async () => {
                          setChecked({
                            name: server.name,
                            status: await api.mcpStatus(server.name, data.project, data.source),
                          })
                        }, false)
                      }
                    >
                      {agent === 'opencode' ? '连接状态' : '检查连接'}
                    </Button>
                  )}
                  {server.editable && (
                    <>
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={disabled}
                        onClick={() =>
                          void run(async () => {
                            setDraft({
                              name: server.name,
                              ...(await api.mcpDocument(server.name, data.project, data.source)),
                              create: false,
                            })
                          }, false)
                        }
                      >
                        编辑
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={disabled || (agent === 'claude' && !data.project)}
                        onClick={() =>
                          update({
                            action: 'toggle',
                            name: server.name,
                            revision: data.revision,
                            enabled: !server.enabled,
                          })
                        }
                      >
                        {server.enabled ? '停用' : '启用'}
                      </Button>
                      <Button size="xs" variant="ghost" disabled={disabled} onClick={() => setRemoveName(server.name)}>
                        移除
                      </Button>
                    </>
                  )}
                </div>
                {checked?.name === server.name && (
                  <div role="status" className="space-y-1 text-xs leading-5 text-muted-foreground">
                    <p>
                      {checked.status.connected ? '连接成功' : '连接未就绪'} · {MCP_AUTH[checked.status.auth]}
                    </p>
                    {checked.status.tools.length > 0 && <p className="break-all">{checked.status.tools.join(' · ')}</p>}
                    {checked.status.auth === 'notLoggedIn' && agent === 'codex' && (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={disabled}
                        onClick={() =>
                          void run(async () => {
                            const { authorizationUrl } = await api.mcpLogin(server.name, data.project)
                            setAuthorization({ name: server.name, url: authorizationUrl })
                          }, false)
                        }
                      >
                        获取授权链接
                      </Button>
                    )}
                    {checked.status.auth === 'notLoggedIn' && agent === 'claude' && (
                      <p className="break-all">
                        在执行机终端运行 <code>claude mcp login {server.name} --no-browser</code> 完成授权。
                      </p>
                    )}
                    {checked.status.auth === 'notLoggedIn' && agent === 'opencode' && (
                      <p className="break-all">
                        在执行机终端运行 <code>opencode mcp auth {server.name}</code> 完成授权。
                      </p>
                    )}
                  </div>
                )}
                {authorization?.name === server.name && (
                  <a
                    className="text-sm text-primary underline underline-offset-4"
                    href={authorization.url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    打开授权页面
                  </a>
                )}
              </li>
            ))}
          </ul>
        ))
      )}
      {data && removeName && (
        <ConfirmChange
          text="移除 MCP 服务"
          detail={removeName}
          onClose={() => setRemoveName(undefined)}
          onConfirm={() => update({ action: 'remove', name: removeName, revision: data.revision })}
        />
      )}
    </ExtensionSheet>
  )
}

export function CodexPluginsSettingsSheet({ agent, onClose }: ExtensionProps) {
  const api = useRunnerApi().globalSettings[agent]
  const [catalog, setCatalog] = useState(false)
  const load = useCallback(() => api.plugins(catalog), [api, catalog])
  const settings = useExtensionSettings(load)
  const { data, busy, loading, run } = settings
  const [query, setQuery] = useState('')
  const [source, setSource] = useState<string>()
  const [removing, setRemoving] = useState<{ id: string; name: string }>()
  const sourceId = useId()
  const disabled = busy || loading
  const search = query.trim().toLocaleLowerCase()
  const directInstall = agent === 'antigravity'
  const plugins = data?.plugins.filter(
    (plugin) =>
      (catalog || plugin.installed) &&
      [plugin.name, plugin.marketplace, plugin.id].some((name) => name.toLocaleLowerCase().includes(search)),
  )

  function update(change: CodexPluginChange) {
    void run(async () => {
      await api.changePlugin(change)
      if (change.action === 'addMarketplace' || change.action === 'installFromSource') setSource(undefined)
    })
  }

  return (
    <ExtensionSheet
      title="插件"
      onClose={onClose}
      {...settings}
      actions={
        <>
          <Button
            size="sm"
            variant={catalog ? 'ghost' : 'secondary'}
            aria-pressed={!catalog}
            disabled={disabled}
            onClick={() => setCatalog(false)}
          >
            已安装
          </Button>
          {!directInstall && (
            <Button
              size="sm"
              variant={catalog ? 'secondary' : 'ghost'}
              aria-pressed={catalog}
              disabled={disabled}
              onClick={() => setCatalog(true)}
            >
              插件目录
            </Button>
          )}
          <Button size="sm" variant="ghost" disabled={disabled} onClick={() => setSource('')}>
            <Plus /> {directInstall ? '安装插件' : '添加来源'}
          </Button>
        </>
      }
    >
      {source !== undefined && (
        <form
          className="space-y-2 rounded-lg border border-border/70 p-3"
          onSubmit={(event) => {
            event.preventDefault()
            update({ action: directInstall ? 'installFromSource' : 'addMarketplace', source: source.trim() })
          }}
        >
          <label htmlFor={sourceId} className="block space-y-1.5 text-sm">
            <span>插件来源</span>
            <Input
              id={sourceId}
              value={source}
              disabled={disabled}
              placeholder={directInstall ? '插件名、GitHub 地址或执行机路径' : 'Git 仓库地址或执行机路径'}
              onChange={(event) => setSource(event.target.value)}
            />
          </label>
          <div className="flex justify-end gap-2">
            <Button size="sm" type="button" variant="ghost" disabled={disabled} onClick={() => setSource(undefined)}>
              取消
            </Button>
            <Button size="sm" type="submit" disabled={disabled || !source.trim()}>
              {directInstall ? '安装' : '添加'}
            </Button>
          </div>
        </form>
      )}
      {data && (
        <>
          {data.loadErrors > 0 && (
            <p role="status" className="text-xs text-warning">
              有 {data.loadErrors} 个插件来源加载失败。
            </p>
          )}
          <Input
            type="search"
            aria-label="搜索插件"
            placeholder="搜索插件"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {plugins?.length ? (
            <ul className="divide-y divide-border/60 border-y border-border/60">
              {plugins.map((plugin) => (
                <li key={plugin.id} className="space-y-1.5 py-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <h3 className="min-w-0 break-words text-sm font-medium">{plugin.name}</h3>
                    {plugin.installed && (
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {plugin.enabled ? '已启用' : '已停用'}
                      </span>
                    )}
                  </div>
                  <p className="break-words text-xs text-muted-foreground">
                    {[plugin.marketplace, plugin.version].filter(Boolean).join(' · ')}
                  </p>
                  {plugin.description && (
                    <p className="break-words text-xs leading-5 text-muted-foreground">{plugin.description}</p>
                  )}
                  <div className="flex flex-wrap gap-1.5">
                    {plugin.installed ? (
                      <>
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={disabled || (!plugin.available && !plugin.enabled)}
                          onClick={() => update({ action: 'toggle', id: plugin.id, enabled: !plugin.enabled })}
                        >
                          {plugin.enabled ? '停用' : '启用'}
                        </Button>
                        {plugin.removable !== false && (
                          <Button size="xs" variant="ghost" disabled={disabled} onClick={() => setRemoving(plugin)}>
                            卸载
                          </Button>
                        )}
                      </>
                    ) : (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={disabled || !plugin.available}
                        onClick={() => update({ action: 'install', id: plugin.id })}
                      >
                        {plugin.available ? '安装' : '不可安装'}
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            !loading && (
              <p className="py-5 text-center text-sm text-muted-foreground">
                {search ? '没有匹配的插件' : catalog ? '当前目录没有可列出的插件' : '还没有安装插件'}
              </p>
            )
          )}
        </>
      )}
      {removing && (
        <ConfirmChange
          text="卸载插件"
          detail={removing.name}
          onClose={() => setRemoving(undefined)}
          onConfirm={() => update({ action: 'uninstall', id: removing.id })}
        />
      )}
    </ExtensionSheet>
  )
}

export function OpencodePluginsSettingsSheet({ onClose }: { onClose: () => void }) {
  const api = useRunnerApi().globalSettings.opencode
  const load = useCallback(() => api.plugins(false), [api])
  const settings = useExtensionSettings(load)
  const { data, busy, loading, run } = settings
  const [draft, setDraft] = useState<NonNullable<CodexPlugins['configurations']>[number]>()
  return (
    <ExtensionSheet title="插件" onClose={onClose} {...settings}>
      {draft ? (
        <JsonEditor
          label="OpenCode 插件配置"
          value={draft.text}
          disabled={busy || loading}
          onChange={(text) => setDraft({ ...draft, text })}
          onCancel={() => setDraft(undefined)}
          onSave={() =>
            void run(async () => {
              await api.changePlugin({ action: 'saveConfig', ...draft })
              setDraft(undefined)
            })
          }
        >
          <p className="break-all text-xs text-muted-foreground">{draft.path}</p>
        </JsonEditor>
      ) : (
        data?.configurations?.map((config) => (
          <div key={config.path} className="space-y-2 rounded-md border border-border/60 p-3">
            <p className="break-all text-xs text-muted-foreground">{config.path}</p>
            <Button size="sm" variant="outline" disabled={busy || loading} onClick={() => setDraft(config)}>
              编辑插件配置
            </Button>
          </div>
        ))
      )}
      {data && (
        <p className="text-xs leading-5 text-muted-foreground">
          在 <code>plugins</code> 中添加 npm 包、Git 来源或本地插件目录。用 <code>-插件ID</code>{' '}
          停用插件，移除对应条目可取消加载。
        </p>
      )}
    </ExtensionSheet>
  )
}

const HOOK_TRUST = { managed: '由管理员管理', untrusted: '待信任', trusted: '已信任', modified: '内容已修改' }

export function CodexHooksSettingsSheet({ agent, onClose }: ExtensionProps) {
  const api = useRunnerApi().globalSettings[agent]
  const settings = useExtensionSettings(api.hooks)
  const { data, busy, loading, run } = settings
  const [editor, setEditor] = useState<{ file: boolean; text: string; revision: string }>()
  const disabled = busy || loading
  const namedHooks = agent === 'antigravity'

  function update(change: CodexHooksChange) {
    void run(async () => {
      await api.changeHooks(change)
      setEditor(undefined)
    })
  }

  return (
    <ExtensionSheet
      title="Hooks"
      onClose={onClose}
      {...settings}
      actions={
        data &&
        !editor && (
          <>
            {!namedHooks && (
              <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => update({ action: 'toggle', revision: data.revision, enabled: !data.enabled })}
              >
                {data.enabled ? '停用 Hooks' : '启用 Hooks'}
              </Button>
            )}
            {data.file && (
              <Button
                size="sm"
                variant="ghost"
                disabled={disabled || !data.file.editable}
                onClick={() => {
                  const file = data.file
                  if (file)
                    setEditor({
                      file: true,
                      text: file.text || (namedHooks ? '{}' : '{\n  "hooks": {}\n}'),
                      revision: file.revision,
                    })
                }}
              >
                编辑 hooks.json
              </Button>
            )}
            {!namedHooks && (
              <Button
                size="sm"
                variant="ghost"
                disabled={disabled}
                onClick={() => setEditor({ file: false, text: data.inline, revision: data.revision })}
              >
                {agent === 'claude' ? '编辑 Hooks 配置' : '编辑内联配置'}
              </Button>
            )}
          </>
        )
      }
    >
      {editor ? (
        <JsonEditor
          label={
            editor.file
              ? 'hooks.json'
              : agent === 'claude'
                ? 'settings.json 中的 Hooks 定义'
                : 'config.toml 中的 Hooks 定义（JSON）'
          }
          value={editor.text}
          disabled={disabled}
          onChange={(text) => setEditor({ ...editor, text })}
          onCancel={() => setEditor(undefined)}
          onSave={() =>
            update({ action: editor.file ? 'saveFile' : 'saveInline', text: editor.text, revision: editor.revision })
          }
        />
      ) : (
        data && (
          <>
            {data.warnings.length > 0 && (
              <ul className="space-y-1 text-xs leading-5 text-warning">
                {data.warnings.map((warning) => (
                  <li key={warning} className="break-words">
                    {warning}
                  </li>
                ))}
              </ul>
            )}
            {data.hooks.length ? (
              <ul className="divide-y divide-border/60 border-y border-border/60">
                {data.hooks.map((hook) => (
                  <li key={hook.key} className="space-y-1.5 py-3">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <h3 className="text-sm font-medium">
                        {hook.group ? hook.group + ' · ' + hook.event : hook.event}
                      </h3>
                      <span className="text-xs text-muted-foreground">
                        {hook.trust && HOOK_TRUST[hook.trust] + ' · '}
                        {hook.enabled ? '已启用' : '已停用'}
                      </span>
                    </div>
                    <p className="break-all font-mono text-xs">{hook.command}</p>
                    <p className="break-all text-xs text-muted-foreground">
                      {[hook.path, hook.matcher].filter(Boolean).join(' · ')}
                    </p>
                    {(agent === 'codex' || namedHooks) && hook.source === 'user' && !hook.managed && (
                      <div className="flex flex-wrap gap-1.5">
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={disabled || (namedHooks && !data.file?.editable)}
                          onClick={() =>
                            update({ action: 'toggleHook', key: hook.key, hash: hook.hash, enabled: !hook.enabled })
                          }
                        >
                          {hook.enabled ? '停用' : '启用'}
                        </Button>
                        {(hook.trust === 'untrusted' || hook.trust === 'modified') && (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={disabled}
                            onClick={() => update({ action: 'trust', key: hook.key, hash: hook.hash })}
                          >
                            信任此版本
                          </Button>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="py-5 text-center text-sm text-muted-foreground">还没有配置全局 Hook</p>
            )}
          </>
        )
      )}
    </ExtensionSheet>
  )
}
