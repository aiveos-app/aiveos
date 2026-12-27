import { useCallback, useId, useState } from 'react'
import { Plus } from 'lucide-react'
import type { CodexMcpChange, CodexMcpStatus } from '@aiveos/protocol'
import { useRunnerApi } from '../../lib/api'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { ConfirmChange, type ExtensionProps, ExtensionSheet, JsonEditor, useExtensionSettings } from './shared'

const MCP_AUTH: Record<CodexMcpStatus['auth'], string> = {
  unknown: '认证状态未知',
  unsupported: '无 OAuth',
  notLoggedIn: '待授权',
  bearerToken: 'Bearer Token',
  oAuth: '已授权',
}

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
