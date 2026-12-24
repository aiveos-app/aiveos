import { useCallback, useEffect, useState } from 'react'
import { LoaderCircle, Monitor, RefreshCw, Smartphone, Tv } from 'lucide-react'
import type { AuthSessionInfo, AuthSessionVia } from '@aiveos/protocol'
import { ApiError, useRunnerApi } from '../lib/api'
import { Button } from './ui/button'

const VIA_LABEL: Record<AuthSessionVia, string> = {
  pin: 'PIN 登录',
  pairing: '扫码配对',
  qr: '扫码登录',
}

function formatRelativeTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diffSec < 60) return '刚刚'
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)} 小时前`
  return `${Math.floor(diffSec / 86_400)} 天前`
}

function DeviceIcon({ session }: { session: AuthSessionInfo }) {
  const label = session.label.toLowerCase()
  if (label.includes('电视') || label.includes('车机') || label.includes('tesla') || session.via === 'qr') {
    return <Tv className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
  }
  if (
    label.includes('android') ||
    label.includes('iphone') ||
    label.includes('ipad') ||
    label.includes('ios') ||
    label.includes('灵舵') ||
    session.via === 'pairing'
  ) {
    return <Smartphone className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
  }
  return <Monitor className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
}

export default function DeviceSessionsRow({
  active,
  embedded = false,
  sessionVia,
  onSelfRevoked,
}: {
  active: boolean
  embedded?: boolean
  sessionVia?: AuthSessionVia
  onSelfRevoked: () => void
}) {
  const api = useRunnerApi()
  const [sessions, setSessions] = useState<AuthSessionInfo[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [revokingId, setRevokingId] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await api.authSessions()
      setSessions(res.data)
    } catch (err) {
      setError(err instanceof ApiError && err.status === 404 ? '当前服务端尚未升级设备管理接口' : '无法读取设备列表')
    } finally {
      setLoading(false)
    }
  }, [api])

  useEffect(() => {
    if (!active) return
    void load()
  }, [active, load])

  async function revoke(session: AuthSessionInfo) {
    if (revokingId) return
    setRevokingId(session.id)
    setError(null)
    try {
      const res = await api.revokeAuthSession(session.id)
      if (res.self || session.current) {
        onSelfRevoked()
        return
      }
      setSessions((prev) => prev.filter((item) => item.id !== session.id))
    } catch (err) {
      setError(err instanceof Error ? err.message : '下线设备失败，请重试')
    } finally {
      setRevokingId(null)
    }
  }

  const restricted = sessionVia === 'qr'

  return (
    <div className={embedded ? 'px-3 py-3' : 'px-4 py-3.5'}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            className={
              embedded ? 'text-[13px] font-medium text-foreground/95' : 'text-sm font-medium text-foreground/95'
            }
          >
            登录设备管理
          </span>
          {sessions.length > 0 && (
            <span className="rounded bg-secondary px-1.5 py-0.5 text-[11px] text-muted-foreground tabular-nums">
              {sessions.length} 台
            </span>
          )}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={loading}
          onClick={() => void load()}
          aria-label="刷新设备列表"
          className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
        >
          <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          刷新
        </Button>
      </div>

      {restricted && (
        <p className="mt-1.5 text-xs text-muted-foreground">
          当前为扫码登录的受限设备，仅支持下线自身，无法踢出其他设备。
        </p>
      )}

      {error && (
        <p
          role="alert"
          className="mt-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          {error}
        </p>
      )}

      {loading && sessions.length === 0 ? (
        <div className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
          <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
          正在读取已登录设备…
        </div>
      ) : sessions.length === 0 && !error ? (
        <p className="mt-2.5 text-xs text-muted-foreground">暂无可管理的设备记录（重新登录后自动纳入设备列表）。</p>
      ) : (
        <div className="mt-2.5 divide-y divide-border/50 overflow-hidden rounded-xl border border-border/70 bg-secondary/20">
          {sessions.map((session) => {
            const canRevoke = !restricted || session.current
            const busy = revokingId === session.id
            return (
              <div key={session.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <DeviceIcon session={session} />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-xs font-medium text-foreground/95">{session.label}</span>
                      {session.current && (
                        <span className="shrink-0 rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                          当前设备
                        </span>
                      )}
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${
                          session.via === 'qr' ? 'bg-warning/15 text-warning' : 'bg-secondary text-muted-foreground'
                        }`}
                      >
                        {VIA_LABEL[session.via]}
                      </span>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground">
                      {session.ip && <span className="font-mono">{session.ip}</span>}
                      <span>活跃：{formatRelativeTime(session.lastSeenAt)}</span>
                    </div>
                  </div>
                </div>
                {canRevoke && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={Boolean(revokingId)}
                    onClick={() => void revoke(session)}
                    className="h-7 shrink-0 px-2.5 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                  >
                    {busy ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" /> : '下线'}
                  </Button>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
