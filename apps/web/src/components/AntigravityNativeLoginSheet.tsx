import { useCallback, useEffect, useId, useState, type FormEvent } from 'react'
import { CheckCircle2, ExternalLink, LoaderCircle, LogOut, RefreshCw } from 'lucide-react'
import type { AntigravityNativeLoginStatus } from '@aiveos/protocol'
import { ApiError, useRunnerApi } from '../lib/api'
import CopyButton from './CopyButton'
import Sheet from './Sheet'
import { Button } from './ui/button'
import { Input } from './ui/input'

function loginErrorMessage(error: unknown, fallback: string) {
  if (!(error instanceof ApiError)) return fallback
  if (error.status === 404) return '请更新当前执行机以使用原生 Google 登录。'
  switch (error.code) {
    case 'antigravity_cli_unavailable':
      return '当前执行机找不到 Antigravity CLI（agy），请先安装后再登录。'
    case 'antigravity_login_url_failed':
      return '无法从 agy 获取授权链接，请检查执行机的 agy 版本与网络代理。'
    case 'antigravity_login_not_found':
      return '当前登录会话已过期或已取消，请重新获取授权链接。'
    case 'antigravity_login_busy':
      return '另一项登录操作正在进行，请稍候。'
    case 'invalid_antigravity_login_code':
      return '请输入有效的单行授权码或完整回调链接。'
    case 'antigravity_login_exchange_failed':
      return '授权码验证失败，请确认授权码无误、未过期，并检查执行机的网络代理。'
    case 'antigravity_login_timeout':
      return '授权验证超时，请检查执行机的网络代理后重新获取链接。'
    case 'antigravity_logout_failed':
      return '退出登录失败，请稍后重试。'
    case 'antigravity_turn_running':
      return 'Antigravity 正在处理一个回合，请在结束后再提交授权码或退出登录。'
    default:
      return fallback
  }
}

function formatExpiry(expiresAt: number) {
  return new Date(expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

export default function AntigravityNativeLoginSheet({
  title,
  nativeActive,
  onClose,
  onAuthChanged,
}: {
  title: string
  nativeActive: boolean
  onClose: () => void
  onAuthChanged: () => void
}) {
  const api = useRunnerApi()
  const codeId = useId()
  const [status, setStatus] = useState<AntigravityNativeLoginStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<'start' | 'submit' | 'cancel' | 'logout' | null>(null)
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setStatus(await api.antigravityNativeLogin())
    } catch (err) {
      setError(loginErrorMessage(err, '无法读取 agy 登录状态，请重试。'))
    } finally {
      setLoading(false)
    }
  }, [api])

  useEffect(() => {
    void load()
  }, [load])

  async function startLogin() {
    if (busy || !status?.available) return
    setBusy('start')
    setError(null)
    setNotice(null)
    setCode('')
    try {
      const pending = await api.startAntigravityNativeLogin()
      setStatus({ ...status, pending })
    } catch (err) {
      setStatus({ ...status, pending: null })
      setError(loginErrorMessage(err, '获取授权链接失败，请重试。'))
    } finally {
      setBusy(null)
    }
  }

  async function submitCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !status?.pending) return
    const trimmed = code.trim()
    if (!trimmed) {
      setError('请粘贴浏览器授权后生成的授权码或回调链接。')
      return
    }
    setBusy('submit')
    setError(null)
    setNotice(null)
    try {
      const next = await api.submitAntigravityNativeLogin({ loginId: status.pending.loginId, code: trimmed })
      setStatus(next)
      setCode('')
      if (next.authenticated) setNotice('已完成 Google 登录。')
      else setError('agy 已处理授权码，但暂时无法确认 Google 登录状态。请检查执行机的网络代理。')
      onAuthChanged()
    } catch (err) {
      setError(loginErrorMessage(err, '授权码提交失败，请重试。'))
      if (
        err instanceof ApiError &&
        (err.code === 'antigravity_login_not_found' ||
          err.code === 'antigravity_login_exchange_failed' ||
          err.code === 'antigravity_login_timeout')
      ) {
        setStatus({ ...status, pending: null })
        setCode('')
      }
    } finally {
      setBusy(null)
    }
  }

  async function cancelLogin() {
    if (busy || !status?.pending) return
    setBusy('cancel')
    setError(null)
    try {
      await api.cancelAntigravityNativeLogin(status.pending.loginId)
      setStatus({ ...status, pending: null })
      setCode('')
    } catch (err) {
      setError(loginErrorMessage(err, '取消登录失败，请重试。'))
    } finally {
      setBusy(null)
    }
  }

  async function logout() {
    if (busy) return
    setBusy('logout')
    setError(null)
    setNotice(null)
    try {
      const next = await api.logoutAntigravityNativeLogin()
      setStatus(next)
      setCode('')
      setNotice('已清除执行机上的 Google 登录凭据。')
      onAuthChanged()
    } catch (err) {
      setError(loginErrorMessage(err, '退出登录失败，请重试。'))
    } finally {
      setBusy(null)
    }
  }

  const pending = status?.pending ?? null

  function close() {
    if (pending) void api.cancelAntigravityNativeLogin(pending.loginId).catch(() => undefined)
    onClose()
  }

  return (
    <Sheet
      title={title}
      closeLabel="关闭"
      onClose={close}
      dismissable={busy === null}
      className="sm:inset-x-6 sm:bottom-6 sm:rounded-2xl"
    >
      <div className="space-y-4 px-4 pt-3 pb-5 text-sm">
        <p className="text-xs leading-relaxed text-muted-foreground">
          使用当前执行机的原生 agy 完成 Google 授权。登录凭据由 agy 保存在执行机上。
        </p>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin" /> 读取登录状态中…
          </div>
        ) : !status ? (
          <div className="space-y-3 rounded-xl border border-border/70 p-3">
            {error && (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}
            <Button type="button" variant="secondary" size="sm" onClick={() => void load()}>
              重新读取
            </Button>
          </div>
        ) : !status.available ? (
          <div className="rounded-xl border border-warning/40 bg-warning/10 p-3 text-xs leading-relaxed text-warning">
            当前执行机未检测到 Antigravity CLI（<code>agy</code>）。请先在执行机安装 <code>agy</code>，或在{' '}
            <code>aiveos.env</code> 中配置 <code>ANTIGRAVITY_BIN</code>。
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-secondary/30 p-3">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                  {status.authenticated ? (
                    <>
                      <CheckCircle2 className="size-4 shrink-0 text-success" />
                      <span>已登录 Google 账号</span>
                    </>
                  ) : (
                    <span>
                      {status.authenticated === null ? '暂时无法验证 Google 登录状态' : '尚未登录 Google 账号'}
                    </span>
                  )}
                </div>
                {status.account && <p className="truncate font-mono text-xs text-muted-foreground">{status.account}</p>}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {status.authenticated && !pending && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={busy !== null}
                    onClick={() => void logout()}
                    className="text-muted-foreground hover:text-destructive"
                  >
                    {busy === 'logout' ? (
                      <LoaderCircle className="size-3.5 animate-spin" />
                    ) : (
                      <LogOut className="size-3.5" />
                    )}
                    退出登录
                  </Button>
                )}
                {!pending && (
                  <Button type="button" size="sm" disabled={busy !== null} onClick={() => void startLogin()}>
                    {busy === 'start' ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
                    {busy === 'start' ? '生成链接中…' : status.authenticated ? '重新登录' : '获取授权链接'}
                  </Button>
                )}
              </div>
            </div>

            {pending && (
              <div className="space-y-4 rounded-xl border border-border/80 bg-card p-3.5">
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-foreground">1. 复制链接并在浏览器完成 Google 授权</span>
                    {pending.expiresAt > 0 && (
                      <span className="text-[11px] text-muted-foreground">
                        有效至 {formatExpiry(pending.expiresAt)}
                      </span>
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
                      onClick={() => void startLogin()}
                      className="ml-auto h-9 px-2 text-xs text-muted-foreground"
                    >
                      <RefreshCw className={`size-3.5 ${busy === 'start' ? 'animate-spin' : ''}`} />
                      重新生成
                    </Button>
                  </div>
                </div>

                <form
                  className="space-y-2.5 border-t border-border/60 pt-3"
                  onSubmit={(event) => void submitCode(event)}
                >
                  <label htmlFor={codeId} className="block text-xs font-medium text-foreground">
                    2. 粘贴授权码（或完整回调链接）并提交
                  </label>
                  <Input
                    id={codeId}
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
                    placeholder="粘贴 Google 授权页生成的 code"
                    autoComplete="off"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    disabled={busy !== null}
                    className="h-11 rounded-xl font-mono text-sm"
                  />
                  <div className="flex items-center justify-end gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busy !== null}
                      onClick={() => void cancelLogin()}
                    >
                      {busy === 'cancel' ? '取消中…' : '取消'}
                    </Button>
                    <Button type="submit" size="sm" disabled={busy !== null || !code.trim()}>
                      {busy === 'submit' ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
                      {busy === 'submit' ? '验证中…' : '完成登录'}
                    </Button>
                  </div>
                </form>
              </div>
            )}

            {notice && (
              <div role="status" className="space-y-1 rounded-xl bg-success/10 p-3 text-xs text-success">
                <p>{notice}</p>
                {status.authenticated && !nativeActive && (
                  <p className="text-muted-foreground">
                    当前启用的是自定义供应商；如需使用该 Google 账号，请在上方启用「{title}」。
                  </p>
                )}
              </div>
            )}

            {error && (
              <p role="alert" className="text-xs leading-relaxed text-destructive">
                {error}
              </p>
            )}
          </>
        )}
      </div>
    </Sheet>
  )
}
