import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  KeyRound,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import type { BotSummary } from '@aiveos/protocol'
import { relativeTime } from '../../../lib/format'
import { EXTERNAL_TOKEN_TTL_OPTIONS, formatExpiryCountdown } from './botSidebarUtils'

export function BotAdvancedSection({
  editingBot,
  advancedOpen,
  resetting,
  revoking,
  externalTokenTtlDays,
  revealedToken,
  copiedKey,
  confirmDelete,
  onToggleAdvanced,
  onResetConversation,
  onToggleEnabled,
  onExternalTokenTtlDaysChange,
  onRotateToken,
  onRevokeToken,
  onCopyText,
  onSetConfirmDelete,
  onDeleteBot,
}: {
  editingBot: BotSummary
  advancedOpen: boolean
  resetting: boolean
  revoking: boolean
  externalTokenTtlDays: number
  revealedToken: { token: string; url: string; expiresAt?: number; graceUntil?: number } | null
  copiedKey: string | null
  confirmDelete: boolean
  onToggleAdvanced: () => void
  onResetConversation: () => void
  onToggleEnabled: () => void
  onExternalTokenTtlDaysChange: (days: number) => void
  onRotateToken: (opts?: { immediate?: boolean }) => void
  onRevokeToken: (revokeSessionTokens?: boolean) => void
  onCopyText: (key: string, value: string) => void
  onSetConfirmDelete: (value: boolean) => void
  onDeleteBot: () => void
}) {
  const now = Date.now()
  const isExpired = Boolean(editingBot.mcpTokenExpiresAt && editingBot.mcpTokenExpiresAt <= now)
  const hasGrace = Boolean(editingBot.mcpTokenGraceUntil && editingBot.mcpTokenGraceUntil > now)

  return (
    <div className="border-t border-border pt-3.5">
      <button
        type="button"
        onClick={onToggleAdvanced}
        className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
      >
        {advancedOpen ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
        高级设置
      </button>

      {advancedOpen && (
        <div className="mt-3 space-y-3.5 rounded-xl border border-input bg-secondary/35 p-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={resetting}
              onClick={onResetConversation}
              className="flex h-8 items-center gap-1.5 rounded-lg border border-input bg-background px-3 text-xs text-foreground hover:bg-secondary disabled:opacity-50"
            >
              <RotateCcw className={`size-3.5 ${resetting ? 'animate-spin' : ''}`} />
              {resetting ? '重置中…' : '重置对话'}
            </button>
            <button
              type="button"
              onClick={onToggleEnabled}
              className="h-8 rounded-lg border border-input bg-background px-3 text-xs text-foreground hover:bg-secondary"
            >
              {editingBot.enabled ? '停用此 Bot' : '重新启用'}
            </button>
          </div>

          {/* External MCP Access & TTL / Rotation controls */}
          <section
            aria-label="外部 MCP 密钥"
            className="space-y-2.5 rounded-lg border border-border/80 bg-background/70 p-3 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-medium text-foreground">
                {editingBot.externalMcpEnabled && !isExpired ? (
                  <ShieldAlert className="size-3.5 text-warning" />
                ) : (
                  <ShieldCheck className="size-3.5 text-success" />
                )}
                <span>外部 MCP 密钥</span>
              </div>
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] ${
                  editingBot.externalMcpEnabled
                    ? isExpired
                      ? 'bg-destructive/15 text-destructive'
                      : 'bg-warning/15 text-warning'
                    : 'bg-secondary text-muted-foreground'
                }`}
              >
                {editingBot.externalMcpEnabled
                  ? isExpired
                    ? '已过期'
                    : `已开启 · ${formatExpiryCountdown(editingBot.mcpTokenExpiresAt, now)}`
                  : '已关闭（仅本机回环可用）'}
              </span>
            </div>

            <p className="text-[11px] leading-relaxed text-muted-foreground">
              内置 Bot 对话自动使用短时本机回环凭证（2 小时自动续签），无需开启外部密钥。仅在 Cursor / Claude Desktop
              等外部客户端接入时生成限时密钥，支持客户端调用 <code className="font-mono">/api/bot-mcp/refresh</code>{' '}
              在到期前自动轮换。
            </p>

            {(editingBot.mcpLastUsedAt || hasGrace) && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                {editingBot.mcpLastUsedAt && (
                  <span>
                    最近外部调用：{relativeTime(editingBot.mcpLastUsedAt)}
                    {editingBot.mcpLastIp ? ` · ${editingBot.mcpLastIp}` : ''}
                  </span>
                )}
                {hasGrace && (
                  <span className="text-warning">
                    旧密钥宽限期{formatExpiryCountdown(editingBot.mcpTokenGraceUntil, now)}
                  </span>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-muted-foreground">有效期：</span>
              {EXTERNAL_TOKEN_TTL_OPTIONS.map((opt) => (
                <button
                  key={opt.days}
                  type="button"
                  onClick={() => onExternalTokenTtlDaysChange(opt.days)}
                  className={`h-6 rounded-md border px-2 text-[11px] transition-colors ${
                    externalTokenTtlDays === opt.days
                      ? 'border-primary bg-primary/12 font-medium text-foreground'
                      : 'border-input bg-secondary/40 text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <button
                type="button"
                onClick={() => onRotateToken({ immediate: false })}
                className="flex h-7 items-center gap-1.5 rounded-md border border-input bg-secondary/60 px-2.5 text-[11px] font-medium text-foreground hover:bg-secondary"
              >
                <KeyRound className="size-3" />
                {editingBot.externalMcpEnabled ? '平滑刷新密钥（10分钟宽限）' : '生成限时外部密钥'}
              </button>
              {editingBot.externalMcpEnabled && (
                <button
                  type="button"
                  disabled={revoking}
                  onClick={() => onRevokeToken(false)}
                  className="h-7 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 text-[11px] text-destructive hover:bg-destructive/15 disabled:opacity-50"
                >
                  {revoking ? '吊销中…' : '立即吊销外部密钥'}
                </button>
              )}
              <button
                type="button"
                disabled={revoking}
                onClick={() => onRevokeToken(true)}
                className="h-7 rounded-md px-2 text-[11px] text-muted-foreground hover:bg-secondary hover:text-destructive disabled:opacity-50"
                title="同时作废外部密钥与所有内置对话的临时凭证"
              >
                全部紧急吊销
              </button>
            </div>
          </section>

          {revealedToken && (
            <div className="space-y-2 rounded-lg border border-primary/35 bg-primary/5 p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
                <span>仅供外部 MCP 客户端接入，关闭后不再显示明文：</span>
                {revealedToken.expiresAt && (
                  <span className="font-mono text-[11px] text-foreground">
                    到期：{new Date(revealedToken.expiresAt).toLocaleString()}
                  </span>
                )}
              </div>
              {revealedToken.graceUntil && (
                <div className="text-[11px] text-warning">
                  旧密钥保留 10 分钟宽限期，新密钥首次调用后旧密钥即刻作废。
                </div>
              )}
              <div className="flex items-center justify-between gap-2 font-mono text-xs">
                <span className="truncate">{revealedToken.url}</span>
                <button
                  type="button"
                  onClick={() => onCopyText('url', revealedToken.url)}
                  className="shrink-0 text-primary hover:underline"
                >
                  {copiedKey === 'url' ? '已复制' : '复制地址'}
                </button>
              </div>
              <div className="flex items-center justify-between gap-2 font-mono text-xs">
                <span className="truncate">{revealedToken.token}</span>
                <button
                  type="button"
                  onClick={() => onCopyText('tok', revealedToken.token)}
                  className="flex shrink-0 items-center gap-1 text-primary hover:underline"
                >
                  {copiedKey === 'tok' ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                  {copiedKey === 'tok' ? '已复制' : '复制密钥'}
                </button>
              </div>
            </div>
          )}

          <div className="border-t border-border/60 pt-3">
            {!confirmDelete ? (
              <button
                type="button"
                onClick={() => onSetConfirmDelete(true)}
                className="flex items-center gap-1.5 text-xs text-destructive hover:underline"
              >
                <Trash2 className="size-3.5" />
                删除此 Bot
              </button>
            ) : (
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-destructive">删除后将吊销所有授权并移除对话</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onSetConfirmDelete(false)}
                    className="h-7 rounded-md px-2.5 text-xs text-muted-foreground hover:bg-secondary"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={onDeleteBot}
                    className="h-7 rounded-md bg-destructive px-2.5 text-xs font-medium text-destructive-foreground"
                  >
                    确认删除
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
