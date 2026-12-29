import { useState } from 'react'
import { Check, Copy, Download, ShieldAlert } from 'lucide-react'
import { downloadBlob } from '../../lib/download'

export function MemoVaultRecoveryCard({
  recoveryKey,
  title = '请立即保存恢复密钥',
  subtitle = '此密钥仅显示这一次。如果以后同时忘记口令和丢失此恢复密钥，所有加密备忘录将永久丢失且无法找回。',
  doneLabel = '完成并进入备忘录',
  requireConfirm = false,
  onDone,
}: {
  recoveryKey: string
  title?: string
  subtitle?: string
  doneLabel?: string
  requireConfirm?: boolean
  onDone?: () => void
}) {
  const [copied, setCopied] = useState(false)
  const [downloaded, setDownloaded] = useState(false)
  const [confirmed, setConfirmed] = useState(false)

  const handleCopy = () => {
    void navigator.clipboard?.writeText(recoveryKey)
    setCopied(true)
    setTimeout(() => setCopied(false), 1800)
  }

  const handleDownload = () => {
    const content = [
      'AiveOS 备忘录 — 恢复密钥',
      `生成时间: ${new Date().toISOString()}`,
      '',
      `恢复密钥: ${recoveryKey}`,
      '',
      '重要提示：若忘记备忘录口令，可使用此恢复密钥重设口令并恢复数据。',
      '请妥善保存此文件（如密码管理器或离线存储），若同时丢失口令与恢复密钥，数据将永久无法找回。',
    ].join('\n')
    downloadBlob('aiveos-memo-recovery-key.txt', new Blob([content], { type: 'text/plain;charset=utf-8' }))
    setDownloaded(true)
  }

  return (
    <div className="space-y-3.5 rounded-xl border border-amber-500/35 bg-amber-500/8 p-4">
      <div className="flex items-start gap-2.5">
        <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-400" strokeWidth={1.8} />
        <div className="min-w-0 space-y-1">
          <p className="text-xs font-semibold text-foreground">{title}</p>
          <p className="text-[11px] leading-relaxed text-amber-100/85">{subtitle}</p>
        </div>
      </div>

      <div className="rounded-lg border border-border/80 bg-background/90 px-3 py-3 text-center break-all font-mono text-xs font-semibold tracking-wider text-amber-200 select-all">
        {recoveryKey}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={handleDownload}
          className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/20 px-3 text-xs font-medium text-amber-100 transition-colors hover:bg-amber-500/30"
        >
          {downloaded ? <Check className="size-3.5 text-emerald-400" /> : <Download className="size-3.5" />}
          {downloaded ? '已下载 .txt' : '下载恢复密钥 (.txt)'}
        </button>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-border bg-secondary/80 px-3 text-xs font-medium text-foreground transition-colors hover:bg-secondary"
        >
          {copied ? <Check className="size-3.5 text-emerald-400" /> : <Copy className="size-3.5" />}
          {copied ? '已复制' : '复制密钥'}
        </button>
      </div>

      {requireConfirm && (
        <label className="flex cursor-pointer items-center gap-2 pt-0.5 text-[11px] text-muted-foreground select-none">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
            className="size-3.5 rounded border-border accent-primary"
          />
          <span>我已下载或保存好恢复密钥，并知晓丢失口令与密钥后数据无法找回</span>
        </label>
      )}

      {onDone && (
        <button
          type="button"
          disabled={requireConfirm && !confirmed}
          onClick={onDone}
          className="h-8 w-full rounded-md bg-primary text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
        >
          {doneLabel}
        </button>
      )}
    </div>
  )
}
