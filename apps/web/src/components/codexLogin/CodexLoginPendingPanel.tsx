import type { FormEvent } from 'react'
import { ExternalLink, LoaderCircle, RefreshCw } from 'lucide-react'
import type { CodexNativeLoginMode, CodexNativeLoginPending } from '@aiveos/protocol'
import CopyButton from '../CopyButton'
import { Button } from '../ui/button'
import { Input } from '../ui/input'

function formatExpiry(expiresAt: number) {
  return new Date(expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

export function CodexLoginPendingPanel({
  pending,
  busy,
  callbackId,
  callbackUrl,
  onCallbackUrlChange,
  onRestart,
  onSubmitCallback,
  onCancel,
}: {
  pending: CodexNativeLoginPending
  busy: 'start' | 'submit' | 'cancel' | 'logout' | null
  callbackId: string
  callbackUrl: string
  onCallbackUrlChange: (value: string) => void
  onRestart: (mode: CodexNativeLoginMode) => void
  onSubmitCallback: (event: FormEvent<HTMLFormElement>) => void
  onCancel: () => void
}) {
  if (pending.mode === 'chatgptDeviceCode') {
    return (
      <div className="space-y-4 rounded-xl border border-border/80 bg-card p-3.5">
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground">1. 复制一次性设备码</span>
            {pending.expiresAt > 0 && (
              <span className="text-[11px] text-muted-foreground">有效至 {formatExpiry(pending.expiresAt)}</span>
            )}
          </div>
          <div className="flex items-center justify-between gap-3 rounded-lg border border-border/70 bg-secondary/40 px-3 py-2.5">
            <span className="font-mono text-lg font-semibold tracking-widest select-all text-foreground">
              {pending.userCode}
            </span>
            <CopyButton
              getText={() => pending.userCode ?? ''}
              label="复制设备码"
              showLabel
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-xs font-medium text-foreground hover:bg-secondary"
            />
          </div>
        </div>

        <div className="space-y-2 border-t border-border/60 pt-3">
          <span className="block text-xs font-medium text-foreground">2. 打开 OpenAI 验证页并输入设备码完成授权</span>
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={pending.authUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-primary/10 px-3 text-xs font-medium text-primary hover:bg-primary/15"
            >
              <ExternalLink className="size-3.5" />
              打开验证页
            </a>
            <CopyButton
              getText={() => pending.authUrl}
              label="复制验证链接"
              showLabel
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-secondary/60 px-3 text-xs font-medium text-foreground hover:bg-secondary"
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy !== null}
              onClick={() => onRestart('chatgptDeviceCode')}
              className="ml-auto h-9 px-2 text-xs text-muted-foreground"
            >
              <RefreshCw className={`size-3.5 ${busy === 'start' ? 'animate-spin' : ''}`} />
              重新生成
            </Button>
          </div>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            设备码登录无需本地端口回调（需在 ChatGPT 安全设置中开启「设备码登录」）。
          </p>
          <div className="flex items-center justify-between pt-1">
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <LoaderCircle className="size-3.5 animate-spin" />
              等待授权完成中…
            </span>
            <Button type="button" variant="ghost" size="sm" disabled={busy !== null} onClick={onCancel}>
              {busy === 'cancel' ? '取消中…' : '取消'}
            </Button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-4 rounded-xl border border-border/80 bg-card p-3.5">
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-foreground">1. 在浏览器打开授权链接并登录 ChatGPT</span>
          {pending.expiresAt > 0 && (
            <span className="text-[11px] text-muted-foreground">有效至 {formatExpiry(pending.expiresAt)}</span>
          )}
        </div>
        <div className="max-h-24 overflow-y-auto rounded-lg border border-border/70 bg-secondary/40 p-2.5 font-mono text-[11px] leading-relaxed break-all select-all text-foreground/90">
          {pending.authUrl}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <CopyButton
            getText={() => pending.authUrl}
            label="复制授权链接"
            showLabel
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-secondary/60 px-3 text-xs font-medium text-foreground hover:bg-secondary"
          />
          <a
            href={pending.authUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-xs font-medium text-primary hover:bg-secondary/60"
          >
            <ExternalLink className="size-3.5" />
            打开授权页
          </a>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy !== null}
            onClick={() => onRestart('chatgpt')}
            className="ml-auto h-9 px-2 text-xs text-muted-foreground"
          >
            <RefreshCw className={`size-3.5 ${busy === 'start' ? 'animate-spin' : ''}`} />
            重新生成
          </Button>
        </div>
        <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <LoaderCircle className="size-3 shrink-0 animate-spin" />
          同机浏览器授权后将自动完成；若在手机或远程设备登录，请复制跳转失败后的回调链接粘贴到下方。
        </p>
      </div>

      <form className="space-y-2.5 border-t border-border/60 pt-3" onSubmit={onSubmitCallback}>
        <label htmlFor={callbackId} className="block text-xs font-medium text-foreground">
          2. 远程设备：粘贴回调链接（可选）
        </label>
        <Input
          id={callbackId}
          value={callbackUrl}
          onChange={(event) => onCallbackUrlChange(event.target.value)}
          placeholder="http://localhost:1455/auth/callback?code=...&state=..."
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          disabled={busy !== null}
          className="h-11 rounded-xl font-mono text-xs"
        />
        <div className="flex items-center justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={busy !== null} onClick={onCancel}>
            {busy === 'cancel' ? '取消中…' : '取消'}
          </Button>
          <Button type="submit" size="sm" disabled={busy !== null || !callbackUrl.trim()}>
            {busy === 'submit' ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
            {busy === 'submit' ? '验证中…' : '完成登录'}
          </Button>
        </div>
      </form>
    </div>
  )
}
