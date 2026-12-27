import { Check, ChevronDown, ChevronRight, Copy, KeyRound, RotateCcw, Trash2 } from 'lucide-react'
import type { BotSummary } from '@aiveos/protocol'

export function BotAdvancedSection({
  editingBot,
  advancedOpen,
  formAllowCreate,
  resetting,
  revealedToken,
  copiedKey,
  confirmDelete,
  onToggleAdvanced,
  onAllowCreateChange,
  onResetConversation,
  onToggleEnabled,
  onRotateToken,
  onCopyText,
  onSetConfirmDelete,
  onDeleteBot,
}: {
  editingBot: BotSummary
  advancedOpen: boolean
  formAllowCreate: boolean
  resetting: boolean
  revealedToken: { token: string; url: string } | null
  copiedKey: string | null
  confirmDelete: boolean
  onToggleAdvanced: () => void
  onAllowCreateChange: (value: boolean) => void
  onResetConversation: () => void
  onToggleEnabled: () => void
  onRotateToken: () => void
  onCopyText: (key: string, value: string) => void
  onSetConfirmDelete: (value: boolean) => void
  onDeleteBot: () => void
}) {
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
          <label className="flex cursor-pointer items-center gap-2.5 text-sm text-foreground">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={formAllowCreate}
              onChange={(e) => onAllowCreateChange(e.target.checked)}
            />
            允许在授权项目目录新建会话
          </label>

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
            <button
              type="button"
              onClick={onRotateToken}
              className="flex h-8 items-center gap-1.5 rounded-lg border border-input bg-background px-3 text-xs text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <KeyRound className="size-3.5" />
              生成外部 MCP 密钥
            </button>
          </div>

          {revealedToken && (
            <div className="space-y-2 rounded-lg border border-primary/35 bg-primary/5 p-3 text-xs">
              <div className="text-muted-foreground">仅供外部 MCP 客户端接入，关闭后不再显示明文：</div>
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
