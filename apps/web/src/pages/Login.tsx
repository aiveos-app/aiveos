import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { KeyRound, QrCode, RefreshCw } from 'lucide-react'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { LoginForm } from '../components/LoginForm'
import { api, ApiError } from '../lib/api'
import { encodeQr, qrSvgPath } from '../lib/qr'

type LoginTab = 'pin' | 'qr'

export function qrRemainingSeconds(challenge: { expiresAt: number } | null, now: number): number {
  return challenge ? Math.max(0, Math.ceil((challenge.expiresAt - now) / 1000)) : 0
}

export function isQrChallengeActive(challenge: { expiresAt: number } | null, now: number): boolean {
  return qrRemainingSeconds(challenge, now) > 0
}

export default function Login({ onSuccess }: { onSuccess: () => void }) {
  const [tab, setTab] = useState<LoginTab>('pin')
  const [pin, setPin] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  // Reverse QR login state (for TV / car / desktop browsers)
  const [qrChallenge, setQrChallenge] = useState<{ id: string; secret: string; expiresAt: number } | null>(null)
  const [qrLoading, setQrLoading] = useState(false)
  const [qrError, setQrError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (tab === 'pin' && window.matchMedia('(pointer: fine)').matches) inputRef.current?.focus()
  }, [tab])

  const startQrLogin = useCallback(async () => {
    setQrLoading(true)
    setQrError(null)
    try {
      const challenge = await api.createQrLogin()
      setQrChallenge(challenge)
      setNow(Date.now())
    } catch (err) {
      setQrChallenge(null)
      setQrError(err instanceof ApiError && err.status === 429 ? '请求过于频繁，请稍后再试' : '无法生成登录二维码')
    } finally {
      setQrLoading(false)
    }
  }, [])

  useEffect(() => {
    if (tab !== 'qr') return
    void startQrLogin()
  }, [tab, startQrLogin])

  const remainingSec = qrRemainingSeconds(qrChallenge, now)
  const qrActive = isQrChallengeActive(qrChallenge, now)

  useEffect(() => {
    if (tab !== 'qr' || !qrActive) return
    const tick = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(tick)
  }, [tab, qrActive])

  useEffect(() => {
    if (tab !== 'qr' || !qrChallenge || !qrActive) return
    let active = true
    const timer = window.setInterval(() => {
      void api
        .pollQrLogin(qrChallenge.id, qrChallenge.secret)
        .then((res) => {
          if (!active) return
          if (res.status === 'approved') {
            window.clearInterval(timer)
            onSuccess()
          } else if (res.status === 'expired') {
            window.clearInterval(timer)
            setQrChallenge(null)
          }
        })
        .catch(() => {
          // Transient network blip during polling; keep trying until expiry.
        })
    }, 2000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [tab, qrChallenge, qrActive, onSuccess])

  const qrData = useMemo(() => {
    if (!qrChallenge || !qrActive || typeof location === 'undefined') return null
    const params = new URLSearchParams({ url: location.origin, id: qrChallenge.id })
    const uri = `aiveos://authorize?${params.toString()}`
    try {
      const matrix = encodeQr(uri)
      return { size: matrix.size, path: qrSvgPath(matrix) }
    } catch {
      return null
    }
  }, [qrChallenge, qrActive])

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (tab !== 'pin' || busy || !pin) return
    setBusy(true)
    setError(null)
    try {
      await api.login(pin)
      onSuccess()
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        setError('尝试次数过多，请稍后再试')
      } else if (err instanceof ApiError && err.status === 401) {
        setError('PIN 不正确')
        setPin('')
      } else {
        setError('登录失败，请检查服务器状态')
      }
      inputRef.current?.focus()
    } finally {
      setBusy(false)
    }
  }

  return (
    <LoginForm
      description={
        tab === 'pin' ? '输入启动日志中的 PIN，连接你的开发机。' : '用已登录的手机 App 扫一扫，免输 PIN 直接登录。'
      }
      onSubmit={submit}
    >
      <div className="grid grid-cols-2 gap-1 rounded-xl border border-border/70 bg-secondary/40 p-1">
        <button
          type="button"
          onClick={() => setTab('pin')}
          className={`flex h-9 items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition-colors ${
            tab === 'pin' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          <KeyRound className="size-3.5" aria-hidden="true" />
          PIN 登录
        </button>
        <button
          type="button"
          onClick={() => setTab('qr')}
          className={`flex h-9 items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition-colors ${
            tab === 'qr' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          <QrCode className="size-3.5" aria-hidden="true" />
          手机扫码登录
        </button>
      </div>

      {tab === 'pin' ? (
        <>
          <label htmlFor="login-pin" className="block text-sm font-medium text-foreground">
            连接 PIN
          </label>
          <Input
            ref={inputRef}
            id="login-pin"
            type="password"
            autoComplete="current-password"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={pin}
            onChange={(event) => {
              setPin(event.target.value)
              setError(null)
            }}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? 'login-error' : undefined}
            placeholder="PIN"
            className="h-14 rounded-xl bg-secondary px-4 text-center text-xl tracking-[0.24em] md:text-xl dark:bg-secondary"
          />
          {error && (
            <p id="login-error" role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <Button type="submit" disabled={busy || !pin} className="tap h-12 w-full rounded-xl text-[15px] font-medium">
            {busy ? '验证中…' : '连接'}
          </Button>
        </>
      ) : (
        <div className="flex flex-col items-center py-2 text-center">
          {qrData ? (
            <div className="inline-flex rounded-xl bg-zinc-100 p-2 shadow-sm ring-1 ring-white/10">
              <svg
                role="img"
                aria-label="AiveOS 手机扫码登录二维码"
                viewBox={`-2 -2 ${qrData.size + 4} ${qrData.size + 4}`}
                className="size-44 shrink-0"
                shapeRendering="crispEdges"
              >
                <rect x={-2} y={-2} width={qrData.size + 4} height={qrData.size + 4} fill="#f4f4f5" />
                <path d={qrData.path} fill="#09090b" />
              </svg>
            </div>
          ) : (
            <div className="flex size-44 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-secondary/20 px-4 text-xs text-muted-foreground">
              <span>{qrLoading ? '正在生成二维码…' : (qrError ?? '二维码已过期')}</span>
              {!qrLoading && (
                <Button type="button" size="sm" variant="secondary" onClick={() => void startQrLogin()}>
                  刷新二维码
                </Button>
              )}
            </div>
          )}

          <p className="mt-3.5 text-xs text-muted-foreground">
            打开手机端「AiveOS 灵舵」→「设置 → 安全 → 扫码授权网页登录」或主页扫码
          </p>

          <div className="mt-3 flex items-center gap-2 rounded-full border border-border/70 bg-secondary/35 py-1 pr-1.5 pl-3 text-[11px]">
            <span
              aria-hidden="true"
              className={`size-1.5 rounded-full ${qrLoading ? 'bg-muted-foreground' : qrData ? 'bg-success' : 'bg-warning'}`}
            />
            <span className="text-foreground/85 tabular-nums">
              {qrLoading ? '生成中…' : qrData ? `等待手机确认 · ${remainingSec}s` : '已过期'}
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={qrLoading}
              onClick={() => void startQrLogin()}
              className="h-6 gap-1 rounded-full px-2 text-[11px] text-muted-foreground hover:text-foreground"
            >
              <RefreshCw className={`size-3 ${qrLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
              刷新
            </Button>
          </div>
        </div>
      )}
    </LoginForm>
  )
}
