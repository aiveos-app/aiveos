import { Download, HardDrive, LoaderCircle, MoreVertical, Plus, Server } from 'lucide-react'
import type { AgentProfile, AgentProfileId, ModelInfo, NativeAgentProfile } from '@aiveos/protocol'
import { agentProfileErrorLabel } from '../../lib/agentProfileErrors'
import { Button } from '../ui/button'

export function ProfileListView({
  selected,
  loading,
  loaded,
  busy,
  profiles,
  native,
  nativeLabel,
  limitation,
  error,
  hasPanel,
  fetchingModels,
  refreshResult,
  refreshError,
  currentModels,
  onEdit,
  onOpenNativeLogin,
  onActivate,
  onOpenMenu,
  onReload,
  onFetchCurrentModels,
}: {
  selected: AgentProfileId
  loading: boolean
  loaded: boolean
  busy: boolean
  profiles: AgentProfile[]
  native?: NativeAgentProfile
  nativeLabel: string
  limitation?: string
  error: string | null
  hasPanel: boolean
  fetchingModels: boolean
  refreshResult?: 'success' | 'failed'
  refreshError?: string
  currentModels: ModelInfo[]
  onEdit: (profile?: AgentProfile) => void
  onOpenNativeLogin: () => void
  onActivate: (profile?: AgentProfile) => void
  onOpenMenu: (profile: AgentProfile) => void
  onReload: () => void
  onFetchCurrentModels: () => void
}) {
  return (
    <>
      <div>
        {loading ? (
          <div className="flex items-center justify-center gap-2 px-4 py-7 text-xs text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin" /> 读取配置中…
          </div>
        ) : !loaded ? (
          <p className="px-4 py-6 text-center text-xs text-muted-foreground">配置读取失败，请重试。</p>
        ) : profiles.length || native ? (
          <div className="divide-y divide-border/50">
            {native && (
              <div className="flex min-w-0 items-center gap-3 py-3">
                <HardDrive aria-hidden="true" strokeWidth={1.5} className="size-5 shrink-0 text-muted-foreground" />
                <button
                  type="button"
                  onClick={() => (selected === 'antigravity' ? onOpenNativeLogin() : onEdit(native))}
                  disabled={busy || Boolean(native.error)}
                  className="min-h-11 min-w-0 flex-1 text-left focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
                  aria-label={`${selected === 'antigravity' ? '查看' : '编辑'} ${nativeLabel}`}
                  aria-describedby={selected === 'antigravity' ? 'antigravity-native-login-description' : undefined}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 truncate text-[15px] font-medium text-foreground">{nativeLabel}</span>
                    {native.active && !limitation && (
                      <span className="shrink-0 rounded-full bg-success/10 px-2 py-0.5 text-[10px] text-success">
                        当前使用
                      </span>
                    )}
                  </span>
                  {selected === 'antigravity' && (
                    <span
                      id="antigravity-native-login-description"
                      className="mt-1 block text-xs text-muted-foreground"
                    >
                      使用原生 agy 完成或复用 Google 账号登录
                    </span>
                  )}
                  {selected === 'codex' && (
                    <span className="mt-1 block text-xs text-muted-foreground">
                      使用原生 Codex 完成或复用 ChatGPT 账号登录
                    </span>
                  )}
                </button>
                {selected === 'antigravity' && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={onOpenNativeLogin}
                    className="h-11 px-3 text-[13px] text-primary"
                  >
                    Google 登录
                  </Button>
                )}
                {selected === 'codex' && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={onOpenNativeLogin}
                    className="h-11 px-3 text-[13px] text-primary"
                  >
                    ChatGPT 登录
                  </Button>
                )}
                {!native.active && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy || Boolean(limitation)}
                    onClick={() => onActivate(native)}
                    className="h-11 px-3 text-[13px] text-primary"
                  >
                    启用
                  </Button>
                )}
                {native.error && <span className="text-xs text-destructive">读取失败</span>}
              </div>
            )}
            {profiles.map((profile) => (
              <div key={profile.id} className="flex min-w-0 items-center gap-3 py-3">
                <Server aria-hidden="true" strokeWidth={1.5} className="size-5 shrink-0 text-muted-foreground" />
                <button
                  type="button"
                  onClick={() => onEdit(profile)}
                  className="min-h-11 min-w-0 flex-1 rounded-lg text-left focus-visible:outline-2 focus-visible:outline-ring"
                  aria-label={`编辑 ${profile.name}`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 truncate text-[15px] font-medium text-foreground">{profile.name}</span>
                    {profile.active && !limitation && (
                      <span className="shrink-0 rounded-full bg-success/10 px-2 py-0.5 text-[10px] text-success">
                        当前使用
                      </span>
                    )}
                  </span>
                </button>
                {!profile.active && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy || Boolean(limitation)}
                    onClick={() => onActivate(profile)}
                    className="h-11 px-3 text-[13px] text-primary"
                  >
                    启用
                  </Button>
                )}
                <button
                  type="button"
                  onClick={() => onOpenMenu(profile)}
                  className="tap min-h-11 w-11 shrink-0 rounded-xl text-muted-foreground"
                  aria-label={`${profile.name} 的操作`}
                >
                  <MoreVertical className="mx-auto size-4" />
                </button>
              </div>
            ))}
          </div>
        ) : null}

        <div className="py-2">
          <Button
            type="button"
            variant="ghost"
            onClick={() => onEdit()}
            disabled={loading || busy || !loaded}
            className="-ml-2 h-11 justify-start px-2 text-sm text-primary"
          >
            <Plus className="size-4" /> 添加供应商
          </Button>
          {limitation && <p className="mt-2 text-xs text-warning">{agentProfileErrorLabel(limitation)}</p>}
        </div>
        {error && !hasPanel && (
          <p role="alert" className="px-4 pb-3 text-xs text-destructive">
            {error}{' '}
            <button type="button" onClick={onReload} className="underline">
              重试
            </button>
          </p>
        )}
      </div>

      <div className="space-y-2 border-t border-border/50 pt-4">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <h3 className="text-[13px] text-foreground">模型与思考强度</h3>
            <p className="mt-1 text-xs text-muted-foreground">按当前配置拉取，结果缓存 2 小时。</p>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={fetchingModels || busy}
            onClick={onFetchCurrentModels}
          >
            {fetchingModels ? <LoaderCircle className="size-4 animate-spin" /> : <Download className="size-4" />}
            {fetchingModels ? '拉取中…' : '拉取模型'}
          </Button>
        </div>
        {refreshError ? (
          <p role="alert" className={currentModels.length ? 'text-xs text-warning' : 'text-xs text-destructive'}>
            {refreshError}
          </p>
        ) : refreshResult === 'success' && currentModels.length > 0 ? (
          <p role="status" className="text-xs text-success">
            已更新 {currentModels.length} 个模型。
          </p>
        ) : null}
      </div>
    </>
  )
}
