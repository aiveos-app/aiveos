import { Check, LoaderCircle } from 'lucide-react'
import type { AgentProfile, AgentProfileId, ModelInfo, NativeAgentProfile } from '@aiveos/protocol'
import SelectField from '../SelectField'
import Sheet from '../Sheet'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { CodexNativeModelsList, ProfileEditorAdvanced, ProfileEditorModelsAccordion } from './ProfileEditorParts'

export function ProfileEditorSheet({
  selected,
  agentName,
  profile,
  nativeEditor,
  limitation,
  busy,
  fetchingModels,
  changed,
  error,
  name,
  baseUrl,
  apiKey,
  model,
  showKey,
  clearKey,
  editingKey,
  confirmClearKey,
  providerId,
  modelAliases,
  providerModels,
  newModel,
  modelFetchError,
  savedKey,
  keyEditable,
  canFetchModels,
  currentCodex,
  currentModels,
  refreshError,
  onClose,
  onSave,
  onSetName,
  onSetBaseUrl,
  onSetApiKey,
  onSetModel,
  onSetShowKey,
  onSetClearKey,
  onSetEditingKey,
  onSetConfirmClearKey,
  onSelectNativeProvider,
  onSetModelAliases,
  onSetProviderModels,
  onSetNewModel,
  onFetchCurrentModels,
  onFetchModels,
}: {
  selected: AgentProfileId
  agentName: string
  profile?: AgentProfile
  nativeEditor?: NativeAgentProfile
  limitation?: string
  busy: boolean
  fetchingModels: boolean
  changed: boolean
  error: string | null
  name: string
  baseUrl: string
  apiKey: string
  model: string
  showKey: boolean
  clearKey: boolean
  editingKey: boolean
  confirmClearKey: boolean
  providerId: string
  modelAliases: Record<string, string>
  providerModels: string[]
  newModel: string
  modelFetchError: string | null
  savedKey?: boolean
  keyEditable: boolean
  canFetchModels: boolean
  currentCodex: boolean
  currentModels: ModelInfo[]
  refreshError?: string
  onClose: () => void
  onSave: () => void
  onSetName: (value: string) => void
  onSetBaseUrl: (value: string) => void
  onSetApiKey: (value: string) => void
  onSetModel: (value: string) => void
  onSetShowKey: (value: boolean) => void
  onSetClearKey: (value: boolean) => void
  onSetEditingKey: (value: boolean) => void
  onSetConfirmClearKey: (value: boolean) => void
  onSelectNativeProvider: (id: string) => void
  onSetModelAliases: (next: Record<string, string>) => void
  onSetProviderModels: (updater: (current: string[]) => string[]) => void
  onSetNewModel: (value: string) => void
  onFetchCurrentModels: () => void
  onFetchModels: () => void
}) {
  const selectedProvider = nativeEditor?.providers.find((provider) => provider.id === providerId)
  return (
    <Sheet
      title={nativeEditor ? `${agentName} 配置` : `${profile ? '编辑' : '添加'} ${agentName} 供应商`}
      className="sm:inset-x-6 sm:bottom-6 sm:rounded-2xl"
      onClose={onClose}
      dismissable={!busy}
      footer={
        <div className="space-y-3">
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
          {profile?.active && changed && (
            <p className="text-xs leading-relaxed text-muted-foreground">
              {nativeEditor && limitation
                ? '保存后需在外部服务中重新加载配置。'
                : selected === 'claude'
                  ? '新配置从下一回合生效。'
                  : selected === 'antigravity'
                    ? '更改接口、密钥或模型会重新连接 CLI，请在当前回合结束后保存这些更改。'
                    : '保存将重启服务，中断正在进行的回合。'}
            </p>
          )}
          <Button
            type="submit"
            form="agent-profile-editor"
            disabled={
              busy ||
              fetchingModels ||
              !changed ||
              !name.trim() ||
              Boolean(!nativeEditor && profile?.active && limitation)
            }
            className="h-12 w-full rounded-xl text-sm"
          >
            {busy ? (
              <>
                <LoaderCircle className="size-4 animate-spin" /> 保存中…
              </>
            ) : profile ? (
              '保存'
            ) : (
              '添加供应商'
            )}
          </Button>
        </div>
      }
    >
      <form
        id="agent-profile-editor"
        onSubmit={(event) => {
          event.preventDefault()
          onSave()
        }}
        className="px-4 pt-3 pb-5"
      >
        <fieldset disabled={busy || fetchingModels} className="m-0 min-w-0 space-y-5 border-0 p-0">
          <label htmlFor="agent-profile-name" className="block space-y-2 text-xs text-muted-foreground">
            <span>
              配置名称 <span className="text-destructive">*</span>
            </span>
            <Input
              id="agent-profile-name"
              value={name}
              onChange={(event) => onSetName(event.target.value)}
              placeholder="例如：公司网关、个人 API"
              maxLength={100}
              required
              className="h-12 rounded-xl text-base md:text-base"
            />
          </label>
          {nativeEditor && nativeEditor.providers.length > 0 && (
            <div className="space-y-2 text-xs text-muted-foreground">
              <span>供应商</span>
              <SelectField
                value={providerId}
                onChange={onSelectNativeProvider}
                options={nativeEditor.providers.map((provider) => ({ value: provider.id, label: provider.name }))}
                ariaLabel="供应商"
                disabled={busy}
              />
            </div>
          )}
          <label htmlFor="agent-profile-model" className="block space-y-2 text-xs text-muted-foreground">
            <span>默认模型</span>
            <Input
              value={model}
              id="agent-profile-model"
              onChange={(event) => onSetModel(event.target.value)}
              placeholder="留空使用默认模型"
              list={selectedProvider ? 'agent-native-models' : undefined}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              className="h-12 rounded-xl font-mono text-base md:text-base"
            />
          </label>
          {nativeEditor && selected === 'codex' && (
            <CodexNativeModelsList
              nativeEditor={nativeEditor}
              currentCodex={currentCodex}
              currentModels={currentModels}
              model={model}
              fetchingModels={fetchingModels}
              busy={busy}
              refreshError={refreshError}
              onFetchCurrentModels={onFetchCurrentModels}
              onSelectModel={onSetModel}
            />
          )}
          <label htmlFor="agent-profile-base-url" className="block space-y-2 text-xs text-muted-foreground">
            <span>接口地址</span>
            <Input
              value={baseUrl}
              id="agent-profile-base-url"
              onChange={(event) => onSetBaseUrl(event.target.value)}
              placeholder={
                selected === 'antigravity'
                  ? 'https://generativelanguage.googleapis.com'
                  : selected === 'claude'
                    ? 'https://api.anthropic.com'
                    : 'https://api.example.com/v1'
              }
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              className="h-12 rounded-xl font-mono text-base md:text-base"
            />
            {selected === 'antigravity' && <span>留空使用 Google 官方 Gemini 接口</span>}
          </label>
          <div className="space-y-2">
            <div className="flex min-h-6 items-center justify-between gap-2">
              <label
                htmlFor={keyEditable && !clearKey && (!savedKey || editingKey) ? 'agent-profile-key' : undefined}
                className="text-xs text-muted-foreground"
              >
                API Key
              </label>
              {editingKey && savedKey && (
                <button
                  type="button"
                  className="min-h-11 px-2 text-xs text-muted-foreground"
                  onClick={() => {
                    onSetEditingKey(false)
                    onSetApiKey('')
                    onSetShowKey(false)
                  }}
                >
                  取消更换
                </button>
              )}
            </div>
            {clearKey ? (
              <div
                role="status"
                className="flex min-h-12 items-center justify-between gap-2 rounded-xl bg-secondary/50 px-3"
              >
                <span className="text-sm text-muted-foreground">保存后移除密钥</span>
                <button
                  type="button"
                  onClick={() => onSetClearKey(false)}
                  className="min-h-11 px-2 text-sm text-primary"
                >
                  撤销
                </button>
              </div>
            ) : !keyEditable || (savedKey && !editingKey) ? (
              <div className="flex min-h-12 items-center justify-between gap-2 rounded-xl bg-secondary/50 px-3">
                <span className="flex items-center gap-2 text-sm">
                  <Check className="size-4 text-muted-foreground" />
                  {!keyEditable ? '由环境变量管理' : '已配置密钥'}
                </span>
                {keyEditable && (
                  <button
                    type="button"
                    onClick={() => onSetEditingKey(true)}
                    className="min-h-11 px-2 text-sm text-primary"
                  >
                    更换
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="relative">
                  <Input
                    id="agent-profile-key"
                    type={showKey ? 'text' : 'password'}
                    value={apiKey}
                    onChange={(event) => onSetApiKey(event.target.value)}
                    placeholder={savedKey ? '输入新密钥' : '输入 API Key'}
                    autoComplete="new-password"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    className="h-12 rounded-xl pr-16 font-mono text-base md:text-base"
                  />
                  <button
                    type="button"
                    onClick={() => onSetShowKey(!showKey)}
                    aria-label={showKey ? '隐藏密钥' : '显示密钥'}
                    className="absolute inset-y-0 right-0 min-w-12 px-3 text-xs text-muted-foreground"
                  >
                    {showKey ? '隐藏' : '显示'}
                  </button>
                </div>
                <p className="text-xs text-muted-foreground">密钥仅保存在执行机器上。</p>
              </>
            )}
          </div>
          {(!nativeEditor || selected === 'opencode') && (
            <ProfileEditorModelsAccordion
              selected={selected}
              profile={profile}
              nativeEditor={nativeEditor}
              providerModels={providerModels}
              model={model}
              newModel={newModel}
              canFetchModels={canFetchModels}
              fetchingModels={fetchingModels}
              busy={busy}
              modelFetchError={modelFetchError}
              onSetModel={onSetModel}
              onSetProviderModels={onSetProviderModels}
              onSetNewModel={onSetNewModel}
              onFetchModels={onFetchModels}
            />
          )}
          {selectedProvider && (
            <datalist id="agent-native-models">
              {(currentCodex
                ? currentModels.map((item) => item.id)
                : selected === 'opencode'
                  ? providerModels
                  : selectedProvider.models
              ).map((value) => (
                <option key={value} value={value} />
              ))}
            </datalist>
          )}
          <ProfileEditorAdvanced
            selected={selected}
            nativeEditor={nativeEditor}
            providerId={providerId}
            keyEditable={keyEditable}
            savedKey={savedKey}
            clearKey={clearKey}
            confirmClearKey={confirmClearKey}
            modelAliases={modelAliases}
            onSetModelAliases={onSetModelAliases}
            onSetConfirmClearKey={onSetConfirmClearKey}
            onConfirmClearKey={() => {
              onSetClearKey(true)
              onSetApiKey('')
              onSetShowKey(false)
              onSetEditingKey(false)
              onSetConfirmClearKey(false)
            }}
          />
        </fieldset>
      </form>
    </Sheet>
  )
}
