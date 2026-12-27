import { Check, ChevronRight, Download, LoaderCircle, Plus, X } from 'lucide-react'
import type { AgentProfile, AgentProfileId, ModelInfo, NativeAgentProfile } from '@aiveos/protocol'
import { Button } from '../ui/button'
import { Input } from '../ui/input'

export function ProfileEditorModelsAccordion({
  selected,
  profile,
  nativeEditor,
  providerModels,
  model,
  newModel,
  canFetchModels,
  fetchingModels,
  busy,
  modelFetchError,
  onSetModel,
  onSetProviderModels,
  onSetNewModel,
  onFetchModels,
}: {
  selected: AgentProfileId
  profile?: AgentProfile
  nativeEditor?: NativeAgentProfile
  providerModels: string[]
  model: string
  newModel: string
  canFetchModels: boolean
  fetchingModels: boolean
  busy: boolean
  modelFetchError: string | null
  onSetModel: (value: string) => void
  onSetProviderModels: (updater: (current: string[]) => string[]) => void
  onSetNewModel: (value: string) => void
  onFetchModels: () => void
}) {
  function addModel() {
    const value = newModel.trim()
    if (!value || providerModels.includes(value) || providerModels.length >= 100) return
    onSetProviderModels((current) => [...current, value])
    onSetModel(value)
    onSetNewModel('')
  }

  return (
    <details className="group rounded-xl border border-border/70">
      <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-3 text-sm [&::-webkit-details-marker]:hidden">
        <span className="flex-1">模型管理</span>
        <span className="text-xs text-muted-foreground">{providerModels.length} 个</span>
        <ChevronRight className="size-4 text-muted-foreground transition-transform group-open:rotate-90" />
      </summary>
      <div className="space-y-3 px-3 pb-3">
        {!nativeEditor && (
          <div className="flex items-center gap-2 rounded-xl bg-secondary/40 p-2">
            <Download className="size-4 shrink-0 text-primary" />
            <span className="min-w-0 flex-1 text-xs text-muted-foreground">
              {selected === 'antigravity' && !canFetchModels
                ? '填写接口地址或 API Key 后获取模型列表'
                : profile
                  ? '从供应商同步可用模型'
                  : '获取供应商的可用模型列表'}
            </span>
            <Button
              type="button"
              variant="secondary"
              className="h-10 shrink-0 rounded-lg px-3 text-xs"
              disabled={!canFetchModels || fetchingModels || busy}
              onClick={onFetchModels}
            >
              {fetchingModels ? <LoaderCircle className="size-4 animate-spin" /> : '获取模型列表'}
            </Button>
          </div>
        )}
        {modelFetchError && <p className="text-xs text-destructive">{modelFetchError}</p>}
        <p className="text-xs text-muted-foreground">点选模型设为默认，最多添加 100 个。</p>
        {providerModels.length > 0 ? (
          <div className="divide-y divide-border/60">
            {providerModels.map((value) => (
              <div key={value} className="flex min-w-0 items-center gap-1">
                <button
                  type="button"
                  className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left"
                  onClick={() => onSetModel(value)}
                  aria-label={`设为默认模型 ${value}`}
                  aria-pressed={model === value}
                >
                  <span
                    className={`min-w-0 flex-1 break-all font-mono text-sm ${model === value ? 'text-primary' : 'text-foreground/80'}`}
                  >
                    {value}
                  </span>
                  {model === value && <Check className="size-4 shrink-0 text-primary" />}
                </button>
                <button
                  type="button"
                  className="tap size-11 shrink-0 rounded-lg text-muted-foreground hover:text-destructive"
                  onClick={() => {
                    onSetProviderModels((current) => current.filter((item) => item !== value))
                    if (model === value) onSetModel('')
                  }}
                  aria-label={`移除模型 ${value}`}
                >
                  <X className="size-4" />
                </button>
              </div>
            ))}
          </div>
        ) : (
          <p className="py-3 text-center text-xs text-muted-foreground">暂无模型，获取列表或手动添加。</p>
        )}
        <div className="flex gap-2">
          <Input
            value={newModel}
            onChange={(event) => onSetNewModel(event.target.value)}
            placeholder="输入模型 ID"
            aria-label="新模型 ID"
            className="h-12 min-w-0 flex-1 rounded-xl font-mono text-base md:text-base"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              event.preventDefault()
              addModel()
            }}
          />
          <Button
            type="button"
            variant="secondary"
            className="h-12 shrink-0 rounded-xl px-3"
            disabled={!newModel.trim() || providerModels.includes(newModel.trim()) || providerModels.length >= 100}
            onClick={addModel}
            aria-label="添加模型"
          >
            <Plus className="size-4" />
          </Button>
        </div>
      </div>
    </details>
  )
}

export function ProfileEditorAdvanced({
  selected,
  nativeEditor,
  providerId,
  keyEditable,
  savedKey,
  clearKey,
  confirmClearKey,
  modelAliases,
  onSetModelAliases,
  onSetConfirmClearKey,
  onConfirmClearKey,
}: {
  selected: AgentProfileId
  nativeEditor?: NativeAgentProfile
  providerId: string
  keyEditable: boolean
  savedKey?: boolean
  clearKey: boolean
  confirmClearKey: boolean
  modelAliases: Record<string, string>
  onSetModelAliases: (next: Record<string, string>) => void
  onSetConfirmClearKey: (value: boolean) => void
  onConfirmClearKey: () => void
}) {
  return (
    <details className="group border-t border-border/70">
      <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between text-sm text-muted-foreground [&::-webkit-details-marker]:hidden">
        高级设置
        <ChevronRight className="size-4 transition-transform group-open:rotate-90" />
      </summary>
      <div className="space-y-4 pt-1 text-xs leading-relaxed text-muted-foreground">
        {nativeEditor ? (
          <p>保存会更新本机原始配置，并自动备份修改前的内容。</p>
        ) : (
          <p>
            {selected === 'opencode'
              ? '支持 OpenAI Chat Completions 兼容接口，启用前需填写接口地址和模型名称。'
              : selected === 'codex'
                ? '支持 OpenAI Responses 兼容接口。'
                : selected === 'antigravity'
                  ? '支持 Gemini 兼容接口，地址留空使用 Google 官方接口。'
                  : '使用此供应商连接 Claude。'}
          </p>
        )}
        {nativeEditor?.keySource && providerId === nativeEditor.providerId && (
          <p className="break-all">
            凭据来源：{nativeEditor.keySource}
            {!keyEditable ? '。请在执行机上修改环境变量。' : ''}
          </p>
        )}
        {nativeEditor && Object.keys(modelAliases).length > 0 && (
          <div className="space-y-3">
            <p className="font-medium text-foreground">模型别名</p>
            {Object.entries(modelAliases).map(([key, value]) => (
              <label key={key} htmlFor={`native-${key}`} className="block space-y-2">
                <span>{key.replace('ANTHROPIC_DEFAULT_', '')}</span>
                <Input
                  id={`native-${key}`}
                  value={value}
                  onChange={(event) => onSetModelAliases({ ...modelAliases, [key]: event.target.value })}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  className="h-12 rounded-xl font-mono text-base md:text-base"
                />
              </label>
            ))}
          </div>
        )}
        {savedKey &&
          keyEditable &&
          !clearKey &&
          (confirmClearKey ? (
            <div className="space-y-2 rounded-xl bg-secondary/40 p-3">
              <p className="text-foreground">移除密钥后可能无法使用此供应商，保存后生效。</p>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 flex-1 rounded-xl"
                  onClick={() => onSetConfirmClearKey(false)}
                >
                  保留密钥
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  className="min-h-11 flex-1 rounded-xl"
                  onClick={onConfirmClearKey}
                >
                  确认移除
                </Button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => onSetConfirmClearKey(true)}
              className="min-h-11 text-sm text-destructive"
            >
              移除已保存的密钥
            </button>
          ))}
      </div>
    </details>
  )
}

export function CodexNativeModelsList({
  nativeEditor,
  currentCodex,
  currentModels,
  model,
  fetchingModels,
  busy,
  refreshError,
  onFetchCurrentModels,
  onSelectModel,
}: {
  nativeEditor: NativeAgentProfile
  currentCodex: boolean
  currentModels: ModelInfo[]
  model: string
  fetchingModels: boolean
  busy: boolean
  refreshError?: string
  onFetchCurrentModels: () => void
  onSelectModel: (id: string) => void
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 text-xs text-muted-foreground">
          {!nativeEditor.active
            ? '启用此配置后可获取模型'
            : !currentCodex
              ? '保存供应商配置后可获取模型'
              : currentModels.length
                ? `共 ${currentModels.length} 个模型，点击设为默认`
                : '从当前 Codex 读取可用模型'}
        </span>
        <Button
          type="button"
          variant="secondary"
          disabled={!currentCodex || fetchingModels || busy}
          onClick={onFetchCurrentModels}
        >
          {fetchingModels ? '获取中…' : '获取模型列表'}
        </Button>
      </div>
      {currentCodex && refreshError && (
        <p role="alert" className={currentModels.length ? 'text-xs text-warning' : 'text-xs text-destructive'}>
          {refreshError}
        </p>
      )}
      {currentCodex && currentModels.length > 0 && (
        <div className="max-h-56 overflow-y-auto rounded-xl border border-border">
          {currentModels.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={model === item.id}
              onClick={() => onSelectModel(item.id)}
              className="block min-h-10 w-full break-all px-3 text-left font-mono text-xs hover:bg-secondary aria-pressed:bg-primary/10 aria-pressed:text-primary"
            >
              {item.id}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
