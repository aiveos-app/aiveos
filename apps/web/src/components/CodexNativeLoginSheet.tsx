import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { CheckCircle2, KeyRound, LoaderCircle, LogOut, Smartphone } from 'lucide-react'
import type { CodexNativeLoginMode, CodexNativeLoginStatus } from '@aiveos/protocol'
import { ApiError, useRunnerApi } from '../lib/api'
import { CodexLoginPendingPanel } from './codexLogin/CodexLoginPendingPanel'
import Sheet from './Sheet'
import { Button } from './ui/button'

const POLL_INTERVAL_MS = 2_000

function loginErrorMessage(error: unknown, fallback: string) {
  if (!(error instanceof ApiError)) return fallback
  if (error.status === 404) return '请更新当前执行机以使用原生 Codex 授权登录。'
  return codeToMessage(error.code) ?? fallback
}

function codeToMessage(code?: string | null): string | null {
  switch (code) {
    case 'codex_cli_unavailable':
      return '当前执行机找不到 Codex CLI，请先安装或更新 Codex 运行时。'
    case 'codex_login_start_failed':
      return '无法从 Codex 启动授权流程，请检查 Codex 版本、端口 1455 占用情况与网络代理。'
    case 'codex_login_not_found':
      return '当前登录会话已过期或已取消，请重新发起登录。'
    case 'codex_login_busy':
      return '另一项登录操作正在进行，请稍候。'
    case 'invalid_codex_callback_url':
      return '请粘贴完整的 localhost 回调链接（例如 http://localhost:1455/auth/callback?code=...&state=...）。'
    case 'codex_login_exchange_failed':
      return '授权验证失败，请确认授权未过期、设备码开关已开启，并检查执行机的网络代理。'
    case 'codex_login_timeout':
      return '授权验证超时，请检查网络代理后重新发起登录。'
    case 'codex_logout_failed':
      return '退出登录失败，请稍后重试。'
    case 'codex_turn_running':
      return 'Codex 正在处理一个回合，请在结束后再登录或退出登录。'
    default:
      return code ? `授权失败：${code}` : null
  }
}

export default function CodexNativeLoginSheet({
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
  const callbackId = useId()
  const [status, setStatus] = useState<CodexNativeLoginStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<'start' | 'submit' | 'cancel' | 'logout' | null>(null)
  const [startingMode, setStartingMode] = useState<CodexNativeLoginMode | null>(null)
  const [callbackUrl, setCallbackUrl] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const onAuthChangedRef = useRef(onAuthChanged)
  onAuthChangedRef.current = onAuthChanged

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setStatus(await api.codexNativeLogin())
    } catch (err) {
      setError(loginErrorMessage(err, '无法读取 Codex 登录状态，请重试。'))
    } finally {
      setLoading(false)
    }
  }, [api])

  useEffect(() => {
    void load()
  }, [load])

  const pendingLoginId = status?.pending?.loginId ?? null

  useEffect(() => {
    if (!pendingLoginId || busy !== null) return
    let cancelled = false
    const timer = window.setInterval(() => {
      void api
        .codexNativeLogin()
        .then((next) => {
          if (cancelled) return
          setStatus(next)
          if (!next.pending) {
            if (next.authenticated) {
              setCallbackUrl('')
              setError(null)
              setNotice('已完成 ChatGPT 登录。')
              onAuthChangedRef.current()
            } else if (next.lastError) {
              setError(codeToMessage(next.lastError) ?? '授权未完成，请重试。')
            }
          }
        })
        .catch(() => undefined)
    }, POLL_INTERVAL_MS)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [api, busy, pendingLoginId])

  async function startLogin(mode: CodexNativeLoginMode) {
    if (busy || !status?.available) return
    setBusy('start')
    setStartingMode(mode)
    setError(null)
    setNotice(null)
    setCallbackUrl('')
    try {
      const pending = await api.startCodexNativeLogin(mode)
      setStatus({ ...status, pending, lastError: null })
    } catch (err) {
      setStatus({ ...status, pending: null })
      setError(loginErrorMessage(err, '启动 Codex 授权失败，请重试。'))
    } finally {
      setBusy(null)
      setStartingMode(null)
    }
  }

  async function submitCallback(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !status?.pending || status.pending.mode !== 'chatgpt') return
    const trimmed = callbackUrl.trim()
    if (!trimmed) {
      setError('请粘贴浏览器授权后跳转的回调链接。')
      return
    }
    setBusy('submit')
    setError(null)
    setNotice(null)
    try {
      const next = await api.submitCodexNativeLogin({ loginId: status.pending.loginId, callbackUrl: trimmed })
      setStatus(next)
      setCallbackUrl('')
      if (next.authenticated) setNotice('已完成 ChatGPT 登录。')
      else setError('Codex 已处理回调链接，但暂时无法确认登录状态。请检查执行机的网络代理。')
      onAuthChanged()
    } catch (err) {
      setError(loginErrorMessage(err, '提交回调链接失败，请重试。'))
      if (
        err instanceof ApiError &&
        (err.code === 'codex_login_not_found' ||
          err.code === 'codex_login_exchange_failed' ||
          err.code === 'codex_login_timeout')
      ) {
        setStatus({ ...status, pending: null })
        setCallbackUrl('')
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
      await api.cancelCodexNativeLogin(status.pending.loginId)
      setStatus({ ...status, pending: null })
      setCallbackUrl('')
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
      const next = await api.logoutCodexNativeLogin()
      setStatus(next)
      setCallbackUrl('')
      setNotice('已清除执行机上的 Codex 登录凭据。')
      onAuthChanged()
    } catch (err) {
      setError(loginErrorMessage(err, '退出登录失败，请重试。'))
    } finally {
      setBusy(null)
    }
  }

  const pending = status?.pending ?? null

  function close() {
    if (pending) void api.cancelCodexNativeLogin(pending.loginId).catch(() => undefined)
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
          使用当前执行机的原生 Codex 完成 ChatGPT OAuth 授权。支持浏览器回调登录（含远程粘贴回调链接）与设备码登录。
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
            当前执行机未检测到 Codex CLI。请先在「运行时」安装 Codex，或在环境中配置 <code>CODEX_BIN</code>。
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-secondary/30 p-3">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-foreground">
                  {status.authenticated ? (
                    <>
                      <CheckCircle2 className="size-4 shrink-0 text-success" />
                      <span>{status.authMode === 'apiKey' ? '已配置原生 API Key' : '已登录 ChatGPT 账号'}</span>
                      {status.planType && (
                        <span className="rounded-full bg-primary/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-primary">
                          {status.planType}
                        </span>
                      )}
                    </>
                  ) : (
                    <span>
                      {status.authenticated === null ? '暂时无法验证 Codex 登录状态' : '尚未登录 ChatGPT 账号'}
                    </span>
                  )}
                </div>
                {status.account && <p className="truncate font-mono text-xs text-muted-foreground">{status.account}</p>}
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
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
                  <>
                    <Button type="button" size="sm" disabled={busy !== null} onClick={() => void startLogin('chatgpt')}>
                      {busy === 'start' && startingMode === 'chatgpt' ? (
                        <LoaderCircle className="size-3.5 animate-spin" />
                      ) : (
                        <KeyRound className="size-3.5" />
                      )}
                      {busy === 'start' && startingMode === 'chatgpt'
                        ? '生成链接中…'
                        : status.authenticated
                          ? '重新登录'
                          : '浏览器登录'}
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={busy !== null}
                      onClick={() => void startLogin('chatgptDeviceCode')}
                    >
                      {busy === 'start' && startingMode === 'chatgptDeviceCode' ? (
                        <LoaderCircle className="size-3.5 animate-spin" />
                      ) : (
                        <Smartphone className="size-3.5" />
                      )}
                      {busy === 'start' && startingMode === 'chatgptDeviceCode' ? '生成设备码…' : '设备码登录'}
                    </Button>
                  </>
                )}
              </div>
            </div>

            {pending && (
              <CodexLoginPendingPanel
                pending={pending}
                busy={busy}
                callbackId={callbackId}
                callbackUrl={callbackUrl}
                onCallbackUrlChange={setCallbackUrl}
                onRestart={(mode) => void startLogin(mode)}
                onSubmitCallback={(event) => void submitCallback(event)}
                onCancel={() => void cancelLogin()}
              />
            )}

            {notice && (
              <div role="status" className="space-y-1 rounded-xl bg-success/10 p-3 text-xs text-success">
                <p>{notice}</p>
                {status.authenticated && !nativeActive && (
                  <p className="text-muted-foreground">
                    当前启用的是自定义供应商；如需使用该 ChatGPT 账号，请在上方启用「{title}」。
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
