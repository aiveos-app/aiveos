import { useCallback, useId, useState } from 'react'
import { Plus } from 'lucide-react'
import type { CodexPluginChange, CodexPlugins } from '@aiveos/protocol'
import { useRunnerApi } from '../../lib/api'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { ConfirmChange, type ExtensionProps, ExtensionSheet, JsonEditor, useExtensionSettings } from './shared'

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
