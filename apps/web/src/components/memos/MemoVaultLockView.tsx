import { type FormEvent, useState } from 'react'
import { evaluateMemoPassphrase } from '@aiveos/protocol'
import { AlertTriangle, Eye, EyeOff, KeyRound, Lock, ShieldCheck } from 'lucide-react'
import { acknowledgeMemoHttp } from '../../lib/memoProtection'
import { formatMemoError, useMemoStore } from '../../lib/memos'
import { describePassphraseIssue, MemoPassphraseStrength } from './MemoPassphraseStrength'

export function MemoVaultLockView({ compact = false }: { compact?: boolean }) {
  const vault = useMemoStore((s) => s.vault)
  const enableVault = useMemoStore((s) => s.enableVault)
  const unlockVault = useMemoStore((s) => s.unlockVault)
  const recoverVault = useMemoStore((s) => s.recoverVault)

  const [acknowledged, setAcknowledged] = useState(false)
  const [mode, setMode] = useState<'unlock' | 'recover'>('unlock')
  const [passphrase, setPassphrase] = useState('')
  const [confirmPassphrase, setConfirmPassphrase] = useState('')
  const [showPass, setShowPass] = useState(false)
  const [recoveryKey, setRecoveryKey] = useState('')
  const [newPassphrase, setNewPassphrase] = useState('')
  const [confirmNewPassphrase, setConfirmNewPassphrase] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const isSetup = vault.state === 'uninitialized'
  const setupCheck = evaluateMemoPassphrase(passphrase)
  const recoverCheck = evaluateMemoPassphrase(newPassphrase)

  const handleSetup = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    if (!setupCheck.ok) {
      setError(describePassphraseIssue(setupCheck.issue))
      return
    }
    if (passphrase !== confirmPassphrase) {
      setError('两次输入的口令不一致')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await enableVault(passphrase)
      setPassphrase('')
      setConfirmPassphrase('')
    } catch (err) {
      setError(formatMemoError(err, '设置口令失败'))
    } finally {
      setBusy(false)
    }
  }

  const handleUnlock = async (e: FormEvent) => {
    e.preventDefault()
    if (!passphrase || busy) return
    setBusy(true)
    setError(null)
    try {
      await unlockVault(passphrase)
      setPassphrase('')
    } catch (err) {
      setError(formatMemoError(err, '解锁失败'))
    } finally {
      setBusy(false)
    }
  }

  const handleRecover = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    if (!recoveryKey.trim()) {
      setError('请输入恢复密钥')
      return
    }
    if (!recoverCheck.ok) {
      setError(describePassphraseIssue(recoverCheck.issue))
      return
    }
    if (newPassphrase !== confirmNewPassphrase) {
      setError('两次输入的新口令不一致')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await recoverVault(recoveryKey.trim(), newPassphrase)
      setRecoveryKey('')
      setNewPassphrase('')
      setConfirmNewPassphrase('')
    } catch (err) {
      setError(formatMemoError(err, '恢复失败'))
    } finally {
      setBusy(false)
    }
  }

  if (vault.blocked) {
    return (
      <div role="alert" className="mx-auto max-w-xs space-y-2 px-4 py-6 text-xs leading-relaxed text-muted-foreground">
        <p className="font-semibold text-foreground">当前连接无法打开备忘录</p>
        <p>
          {vault.blocked === 'untrusted_origin'
            ? '请使用可信的 HTTPS 地址或在 Hub 本机打开 localhost。'
            : '请使用支持安全加密的浏览器，通过 HTTPS 或本机 localhost 打开。'}
        </p>
        <p>工作台的其他功能仍可使用。</p>
      </div>
    )
  }
  if (!vault.encryption) return <p className="px-4 py-6 text-xs text-muted-foreground">正在检查备忘录的连接环境…</p>
  if (vault.httpCompat && !acknowledged) {
    return (
      <div className="mx-auto max-w-xs space-y-3 px-4 py-6 text-xs leading-relaxed">
        <div role="alert" className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3">
          <p className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="size-4 shrink-0 text-amber-500" />
            当前连接使用 HTTP
          </p>
          <p>备忘录在本机加密。通过 HTTP 访问时，网络中的人可能截获登录凭据，或篡改网页来窃取口令和恢复密钥。</p>
          <p>这可能泄露此 Hub 的全部备忘录。建议使用 HTTPS，尤其是通过公网访问时。</p>
        </div>
        <button
          type="button"
          onClick={() => {
            acknowledgeMemoHttp()
            setAcknowledged(true)
          }}
          className="min-h-9 w-full rounded-lg border border-border bg-secondary px-2 py-1 font-medium text-foreground hover:bg-secondary/70"
        >
          我已了解风险，继续
        </button>
      </div>
    )
  }

  return (
    <div
      className={
        compact
          ? 'flex flex-col gap-3 px-3 py-5'
          : 'mx-auto flex h-full w-full max-w-xs flex-col items-center justify-center gap-4 px-6 py-10'
      }
    >
      <div className="flex flex-col items-center gap-2 text-center">
        <div
          className={`flex size-10 items-center justify-center rounded-xl border ${
            isSetup
              ? 'border-sky-500/35 bg-sky-500/12 text-sky-300'
              : 'border-amber-500/30 bg-amber-500/12 text-amber-300'
          }`}
        >
          {isSetup ? (
            <ShieldCheck className="size-4.5" strokeWidth={1.8} />
          ) : mode === 'unlock' ? (
            <Lock className="size-4" strokeWidth={1.8} />
          ) : (
            <KeyRound className="size-4" />
          )}
        </div>
        <div className="space-y-1">
          <p className="text-xs font-semibold text-foreground">
            {isSetup ? '设置备忘录口令' : mode === 'unlock' ? '备忘录已锁定' : '使用恢复密钥重设口令'}
          </p>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            {isSetup
              ? '备忘录在本机加密，Hub 只保存密文。每个登录会话都需要单独解锁。'
              : mode === 'unlock'
                ? '输入口令仅解锁当前登录会话，其他设备需单独解锁。'
                : '验证恢复密钥后即可重设新口令并解锁'}
          </p>
        </div>
      </div>

      {error && (
        <div role="alert" className="w-full rounded-md bg-destructive/12 px-2.5 py-1.5 text-[11px] text-destructive">
          {error}
        </div>
      )}

      {isSetup ? (
        <form onSubmit={(e) => void handleSetup(e)} className="w-full space-y-2">
          <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/8 px-2.5 py-2 text-[11px] leading-relaxed text-amber-200/90">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-400" strokeWidth={1.8} />
            <span>
              请牢记此口令并保存下一步生成的恢复密钥。若同时丢失，所有备忘录将<strong>永久丢失且无法找回</strong>。
            </span>
          </div>
          <div className="relative">
            <input
              type={showPass ? 'text' : 'password'}
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              placeholder="设置专属口令（至少 8 位）"
              autoComplete="new-password"
              aria-label="设置备忘录口令"
              className="h-8 w-full rounded-md border border-border bg-secondary/50 pr-8 pl-2.5 text-xs text-foreground placeholder:text-muted-foreground/65 focus:border-primary/70 focus:outline-none"
            />
            <button
              type="button"
              aria-label={showPass ? '隐藏口令' : '显示口令'}
              onClick={() => setShowPass((v) => !v)}
              className="absolute top-1/2 right-1.5 flex size-5 -translate-y-1/2 items-center justify-center rounded text-xs text-muted-foreground hover:text-foreground"
            >
              {showPass ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
            </button>
          </div>
          <MemoPassphraseStrength value={passphrase} />
          <input
            type={showPass ? 'text' : 'password'}
            value={confirmPassphrase}
            onChange={(e) => setConfirmPassphrase(e.target.value)}
            placeholder="再次确认口令"
            autoComplete="new-password"
            aria-label="确认备忘录口令"
            className="h-8 w-full rounded-md border border-border bg-secondary/50 px-2.5 text-xs text-foreground placeholder:text-muted-foreground/65 focus:border-primary/70 focus:outline-none"
          />
          <button
            type="submit"
            disabled={!setupCheck.ok || !confirmPassphrase || busy}
            className="h-8 w-full rounded-md bg-primary text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
          >
            {busy ? '正在开启保护…' : '开启保护并进入备忘录'}
          </button>
        </form>
      ) : mode === 'unlock' ? (
        <form onSubmit={(e) => void handleUnlock(e)} className="w-full space-y-2.5">
          <div className="relative">
            <input
              type={showPass ? 'text' : 'password'}
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              placeholder="输入备忘录口令"
              autoComplete="current-password"
              aria-label="备忘录口令"
              className="h-8 w-full rounded-md border border-border bg-secondary/50 pr-8 pl-2.5 text-xs text-foreground placeholder:text-muted-foreground/65 focus:border-primary/70 focus:outline-none"
            />
            <button
              type="button"
              aria-label={showPass ? '隐藏口令' : '显示口令'}
              onClick={() => setShowPass((v) => !v)}
              className="absolute top-1/2 right-1.5 flex size-5 -translate-y-1/2 items-center justify-center rounded text-xs text-muted-foreground hover:text-foreground"
            >
              {showPass ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
            </button>
          </div>
          <button
            type="submit"
            disabled={!passphrase || busy}
            className="h-8 w-full rounded-md bg-primary text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
          >
            {busy ? '正在解密…' : '解锁备忘录'}
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('recover')
              setError(null)
            }}
            className="w-full py-0.5 text-center text-[11px] text-muted-foreground transition-colors hover:text-foreground"
          >
            忘记口令？使用恢复密钥重设
          </button>
        </form>
      ) : (
        <form onSubmit={(e) => void handleRecover(e)} className="w-full space-y-2">
          <input
            type="text"
            value={recoveryKey}
            onChange={(e) => setRecoveryKey(e.target.value)}
            placeholder="AIVE-…（完整恢复密钥）"
            aria-label="恢复密钥"
            className="h-8 w-full rounded-md border border-border bg-secondary/50 px-2.5 font-mono text-[11px] text-foreground placeholder:text-muted-foreground/60 focus:border-primary/70 focus:outline-none"
          />
          <input
            type="password"
            value={newPassphrase}
            onChange={(e) => setNewPassphrase(e.target.value)}
            placeholder="设置新口令（至少 8 位）"
            autoComplete="new-password"
            aria-label="新口令"
            className="h-8 w-full rounded-md border border-border bg-secondary/50 px-2.5 text-xs text-foreground placeholder:text-muted-foreground/65 focus:border-primary/70 focus:outline-none"
          />
          <MemoPassphraseStrength value={newPassphrase} />
          <input
            type="password"
            value={confirmNewPassphrase}
            onChange={(e) => setConfirmNewPassphrase(e.target.value)}
            placeholder="再次确认新口令"
            autoComplete="new-password"
            aria-label="确认新口令"
            className="h-8 w-full rounded-md border border-border bg-secondary/50 px-2.5 text-xs text-foreground placeholder:text-muted-foreground/65 focus:border-primary/70 focus:outline-none"
          />
          <button
            type="submit"
            disabled={!recoveryKey.trim() || !recoverCheck.ok || !confirmNewPassphrase || busy}
            className="h-8 w-full rounded-md bg-primary text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
          >
            {busy ? '正在恢复…' : '验证并重设口令'}
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('unlock')
              setError(null)
            }}
            className="w-full py-0.5 text-center text-[11px] text-muted-foreground transition-colors hover:text-foreground"
          >
            返回口令解锁
          </button>
        </form>
      )}
    </div>
  )
}
