import { type FormEvent, useState } from 'react'
import { evaluateMemoPassphrase } from '@aiveos/protocol'
import { Database, Lock, ShieldCheck } from 'lucide-react'
import { formatMemoError, useMemoStore } from '../../lib/memos'
import { describePassphraseIssue, MemoPassphraseStrength } from './MemoPassphraseStrength'
import { MemoVaultLockView } from './MemoVaultLockView'

export function MemoSecurityVaultTab() {
  const vault = useMemoStore((s) => s.vault)
  const encryptedCacheActive = useMemoStore((s) => s.encryptedCacheActive)
  const lockVault = useMemoStore((s) => s.lockVault)
  const changePassphrase = useMemoStore((s) => s.changePassphrase)

  const [curPass, setCurPass] = useState('')
  const [nextPass, setNextPass] = useState('')
  const [nextConfirm, setNextConfirm] = useState('')
  const [showChangeForm, setShowChangeForm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const nextCheck = evaluateMemoPassphrase(nextPass)

  const handleChangePass = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    if (!nextCheck.ok) {
      setError(describePassphraseIssue(nextCheck.issue))
      return
    }
    if (nextPass !== nextConfirm) {
      setError('两次输入的新口令不一致')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await changePassphrase(curPass, nextPass)
      setCurPass('')
      setNextPass('')
      setNextConfirm('')
      setShowChangeForm(false)
    } catch (err) {
      setError(formatMemoError(err, '修改口令失败'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-3">
      {error && (
        <div role="alert" className="rounded-md bg-destructive/12 px-3 py-2 text-xs text-destructive">
          {error}
        </div>
      )}

      {vault.locked ? (
        <MemoVaultLockView compact />
      ) : (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/8 p-3">
            <div className="flex items-center gap-2.5">
              <ShieldCheck className="size-4 shrink-0 text-emerald-400" />
              <div>
                <p className="text-xs font-semibold text-foreground">
                  {vault.httpCompat ? '客户端加密 · HTTP 连接' : '端到端加密 · 已解锁'}
                </p>
                <p className="text-[11px] text-muted-foreground">当前登录会话已解锁。更换口令将锁定其他会话。</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void lockVault()}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-amber-500/35 bg-amber-500/15 px-2.5 text-xs font-medium text-amber-200 transition-colors hover:bg-amber-500/25"
            >
              <Lock className="size-3.5" />
              立即锁定
            </button>
          </div>

          <div className="flex items-start gap-2.5 rounded-xl border border-border/70 bg-secondary/30 p-3">
            <Database className="mt-0.5 size-4 shrink-0 text-sky-400" />
            <div className="space-y-0.5">
              <p className="text-xs font-medium text-foreground">
                {encryptedCacheActive ? '离线快速加载已开启' : '仅在当前页面缓存'}
              </p>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                {encryptedCacheActive
                  ? '备忘录内容在本地加密暂存，弱网环境也能秒开，锁定后自动清空。'
                  : '当前连接环境仅在页面内临时保存，关闭或锁定后自动清空，不留本地记录。'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              setShowChangeForm((cur) => !cur)
              setError(null)
            }}
            className={`w-full rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
              showChangeForm
                ? 'border-primary/60 bg-primary/12 text-foreground'
                : 'border-border bg-secondary/45 text-foreground hover:bg-secondary/80'
            }`}
          >
            {showChangeForm ? '收起修改口令' : '修改保险库口令'}
          </button>

          {showChangeForm && (
            <form
              onSubmit={(e) => void handleChangePass(e)}
              className="space-y-2 rounded-xl border border-border/70 bg-secondary/25 p-3"
            >
              <input
                type="password"
                value={curPass}
                onChange={(e) => setCurPass(e.target.value)}
                placeholder="当前口令"
                autoComplete="current-password"
                className="h-8 w-full rounded-md border border-border bg-background/70 px-2.5 text-xs text-foreground placeholder:text-muted-foreground/65 focus:border-primary/70 focus:outline-none"
              />
              <input
                type="password"
                value={nextPass}
                onChange={(e) => setNextPass(e.target.value)}
                placeholder="新口令（至少 8 位）"
                autoComplete="new-password"
                className="h-8 w-full rounded-md border border-border bg-background/70 px-2.5 text-xs text-foreground placeholder:text-muted-foreground/65 focus:border-primary/70 focus:outline-none"
              />
              <MemoPassphraseStrength value={nextPass} />
              <input
                type="password"
                value={nextConfirm}
                onChange={(e) => setNextConfirm(e.target.value)}
                placeholder="确认新口令"
                autoComplete="new-password"
                className="h-8 w-full rounded-md border border-border bg-background/70 px-2.5 text-xs text-foreground placeholder:text-muted-foreground/65 focus:border-primary/70 focus:outline-none"
              />
              <button
                type="submit"
                disabled={!curPass || !nextCheck.ok || !nextConfirm || busy}
                className="h-8 w-full rounded-md bg-primary text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40"
              >
                {busy ? '正在更新…' : '保存新口令并生成新恢复密钥'}
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  )
}
