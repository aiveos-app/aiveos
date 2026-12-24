import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import { ChevronRight, QrCode, RefreshCw, ShieldAlert } from 'lucide-react'
import type { AuthSessionVia } from '@aiveos/protocol'
import CopyButton from './CopyButton'
import { InfoRow } from './InfoRow'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { ApiError, useRunnerApi } from '../lib/api'
import { encodeQr, qrSvgPath } from '../lib/qr'

function normalizeOrigin(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : ''
  } catch {
    return ''
  }
}

function MobilePairingContent({ defaultName, restricted }: { defaultName?: string; restricted?: boolean }) {
  const api = useRunnerApi()
  const urlId = useId()
  const nameId = useId()
  const initialOrigin = typeof location !== 'undefined' ? location.origin : ''
  const [serverUrl, setServerUrl] = useState(initialOrigin)
  const [name, setName] = useState(defaultName || (typeof location !== 'undefined' ? location.hostname : 'AiveOS'))
  const [pairing, setPairing] = useState<{ code: string; expiresAt: number } | null>(null)
  const [issuing, setIssuing] = useState(false)
  const [issueError, setIssueError] = useState<string | null>(null)
  const [serverRestricted, setServerRestricted] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  const isRestricted = Boolean(restricted || serverRestricted)

  const issueCode = useCallback(async () => {
    if (isRestricted) return
    setIssuing(true)
    setIssueError(null)
    try {
      const res = await api.createPairingCode()
      setPairing(res)
      setNow(Date.now())
    } catch (err) {
      setPairing(null)
      if (err instanceof ApiError && (err.status === 403 || err.code === 'qr_session_cannot_pair')) {
        setServerRestricted(true)
      } else {
        setIssueError(err instanceof Error ? err.message : '无法生成免密授权码')
      }
    } finally {
      setIssuing(false)
    }
  }, [api, isRestricted])

  useEffect(() => {
    if (isRestricted) return
    void issueCode()
  }, [issueCode, isRestricted])

  const remainingSec = pairing ? Math.max(0, Math.ceil((pairing.expiresAt - now) / 1000)) : 0

  useEffect(() => {
    if (!pairing || remainingSec <= 0) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [pairing, remainingSec])

  const activeCode = pairing && remainingSec > 0 ? pairing.code : ''
  const normalizedUrl = normalizeOrigin(serverUrl)
  const pairingUri = useMemo(() => {
    if (!normalizedUrl) return ''
    const params = new URLSearchParams({ url: normalizedUrl })
    if (name.trim()) params.set('name', name.trim().slice(0, 40))
    if (activeCode) params.set('code', activeCode)
    return `aiveos://connect?${params.toString()}`
  }, [normalizedUrl, name, activeCode])

  const qr = useMemo(() => {
    if (!pairingUri) return null
    try {
      const matrix = encodeQr(pairingUri)
      return { size: matrix.size, path: qrSvgPath(matrix) }
    } catch {
      return null
    }
  }, [pairingUri])

  const isLoopback = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(normalizedUrl)
  const displayHost = useMemo(() => {
    if (!normalizedUrl) return ''
    try {
      return new URL(normalizedUrl).host
    } catch {
      return normalizedUrl
    }
  }, [normalizedUrl])

  if (isRestricted) {
    return (
      <div className="flex items-start gap-2.5 rounded-xl border border-border/70 bg-secondary/25 px-3.5 py-3 text-xs leading-5 text-muted-foreground">
        <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
        <p>
          当前设备通过手机扫码登录，为防止账号权限扩散，不支持生成手机免密配对码。如需配对新手机，请在 PIN
          登录的电脑端操作。
        </p>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col items-center rounded-2xl border border-border/70 bg-secondary/25 px-4 py-5 text-center">
        {qr ? (
          <div className="relative inline-flex rounded-xl bg-zinc-100 p-2 shadow-sm ring-1 ring-white/10">
            <svg
              role="img"
              aria-label="AiveOS 手机客户端配对二维码"
              viewBox={`-2 -2 ${qr.size + 4} ${qr.size + 4}`}
              className="size-44 shrink-0"
              shapeRendering="crispEdges"
            >
              <rect x={-2} y={-2} width={qr.size + 4} height={qr.size + 4} fill="#f4f4f5" />
              <path d={qr.path} fill="#09090b" />
            </svg>
          </div>
        ) : (
          <div className="flex size-44 items-center justify-center rounded-xl border border-dashed border-border text-xs text-destructive">
            服务器地址无效
          </div>
        )}

        <div className="mt-3.5 space-y-1">
          <div className="text-xs font-medium text-foreground/90">打开手机端「AiveOS 灵舵」扫码免密连接</div>
          {displayHost && <div className="font-mono text-[11px] text-muted-foreground">{displayHost}</div>}
        </div>

        <div className="mt-3 flex items-center gap-2 rounded-full border border-border/70 bg-background/60 py-1 pr-1.5 pl-3 text-[11px]">
          <span
            aria-hidden="true"
            className={`size-1.5 rounded-full ${issuing ? 'bg-muted-foreground' : activeCode ? 'bg-success' : 'bg-warning'}`}
          />
          {issuing ? (
            <span className="text-muted-foreground">正在签发授权码…</span>
          ) : activeCode ? (
            <span className="text-foreground/85 tabular-nums">60s 一次性免密 · 剩余 {remainingSec}s</span>
          ) : issueError ? (
            <span className="text-warning">仅地址模式</span>
          ) : (
            <span className="text-warning">授权码已过期</span>
          )}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={issuing}
            onClick={() => void issueCode()}
            aria-label="刷新授权码"
            className="h-6 gap-1 rounded-full px-2 text-[11px] text-muted-foreground hover:text-foreground"
          >
            <RefreshCw className={`size-3 ${issuing ? 'animate-spin' : ''}`} aria-hidden="true" />
            刷新
          </Button>
        </div>
      </div>

      {isLoopback && (
        <p className="rounded-xl border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
          当前地址为本机 localhost，手机无法访问；请在下方改为局域网 IP（如 http://192.168.x.x:3000）或公网域名。
        </p>
      )}

      {issueError && <p className="text-xs text-muted-foreground">提示：{issueError}（扫码后仍可输入 PIN 登录）。</p>}

      {pairingUri && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-border/70 bg-secondary/25 px-3 py-2">
          <code className="min-w-0 truncate text-[11px] text-muted-foreground">{pairingUri}</code>
          <CopyButton getText={() => pairingUri} label="复制配对链接" />
        </div>
      )}

      <details open={isLoopback || !qr} className="group border-t border-border/50 pt-3">
        <summary className="flex min-h-9 cursor-pointer list-none items-center justify-between text-xs text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
          <span>自定义服务器地址与名称</span>
          <ChevronRight
            aria-hidden="true"
            className="size-3.5 text-muted-foreground/60 transition-transform group-open:rotate-90"
          />
        </summary>
        <div className="mt-2.5 grid gap-2.5 sm:grid-cols-2">
          <div className="space-y-1 text-xs">
            <label htmlFor={urlId} className="block text-[11px] text-muted-foreground">
              服务器地址
            </label>
            <Input
              id={urlId}
              value={serverUrl}
              onChange={(event) => setServerUrl(event.target.value)}
              placeholder="http://192.168.1.10:3000"
              className="h-9 font-mono text-xs"
            />
          </div>
          <div className="space-y-1 text-xs">
            <label htmlFor={nameId} className="block text-[11px] text-muted-foreground">
              显示名称
            </label>
            <Input
              id={nameId}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="例如：办公室电脑"
              className="h-9 text-xs"
            />
          </div>
        </div>
      </details>
    </div>
  )
}

export default function MobilePairingRow({
  defaultName,
  sessionVia,
}: {
  defaultName?: string
  sessionVia?: AuthSessionVia
}) {
  const restricted = sessionVia === 'qr'
  return (
    <InfoRow
      label="手机客户端配对"
      value={
        restricted ? (
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <ShieldAlert className="size-3.5 text-warning" aria-hidden="true" />
            受限
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 text-foreground/80">
            <QrCode className="size-3.5 text-muted-foreground" aria-hidden="true" />
            扫码连接
          </span>
        )
      }
    >
      <MobilePairingContent defaultName={defaultName} restricted={restricted} />
    </InfoRow>
  )
}
