import { useState } from 'react'
import type { CodexHooksChange } from '@aiveos/protocol'
import { useRunnerApi } from '../../lib/api'
import { Button } from '../ui/button'
import { type ExtensionProps, ExtensionSheet, JsonEditor, useExtensionSettings } from './shared'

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
