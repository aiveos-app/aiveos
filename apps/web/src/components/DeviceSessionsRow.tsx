import { useCallback, useEffect, useState } from 'react'
import { LoaderCircle, Monitor, RefreshCw, Smartphone, Tv } from 'lucide-react'
import type { AuthSessionInfo, AuthSessionVia } from '@aiveos/protocol'
import { ApiError, useRunnerApi } from '../lib/api'
import Sheet from './Sheet'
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
    return <Tv aria-hidden="true" />
  }
  if (
    label.includes('android') ||
    label.includes('iphone') ||
    label.includes('ipad') ||
    label.includes('ios') ||
    label.includes('灵舵') ||
    session.via === 'pairing'
  ) {
    return <Smartphone aria-hidden="true" />
  }
  return <Monitor aria-hidden="true" />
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
  const [managing, setManaging] = useState(false)
  const [selected, setSelected] = useState<AuthSessionInfo | null>(null)
  const [revoking, setRevoking] = useState(false)
  const restricted = sessionVia === 'qr'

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
    if (loading || revoking || (restricted && !session.current)) return
    setRevoking(true)
    setError(null)
    try {
      const res = await api.revokeAuthSession(session.id)
      setSelected(null)
      if (res.self || session.current) {
        onSelfRevoked()
        return
      }
      setSessions((prev) => prev.filter((item) => item.id !== session.id))
    } catch (err) {
      setError(err instanceof Error ? err.message : '下线设备失败，请重试')
    } finally {
      setRevoking(false)
    }
  }

  return (
    <div className={embedded ? 'px-3 py-3' : 'not-first:mt-3'}>
      <div className="mb-1 flex items-center gap-1">
        <h2 className={`flex flex-1 items-center gap-2 font-semibold ${embedded ? 'text-[13px]' : 'pl-1 text-[16px]'}`}>
          登录设备
          {sessions.length > 0 && (
            <span className="rounded bg-secondary px-1.5 py-0.5 text-[11px] text-muted-foreground tabular-nums">
              {sessions.length} 台
            </span>
          )}
        </h2>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={loading || revoking}
          onClick={() => void load()}
          aria-label="刷新设备列表"
          className={`rounded-full text-muted-foreground ${embedded ? 'size-8' : 'size-11'}`}
        >
          <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
        </Button>
        {sessions.some((item) => !restricted || item.current) && (
          <Button
            type="button"
            variant="ghost"
            aria-pressed={managing}
            className={`px-2 font-medium text-success ${embedded ? 'h-8 text-xs' : 'h-11 text-sm'}`}
            onClick={() => setManaging(!managing)}
          >
            {managing ? '完成' : '管理'}
          </Button>
        )}
      </div>

      {restricted && (
        <p className="mt-1.5 text-xs text-muted-foreground">
          当前为扫码登录的受限设备，仅支持下线自身，无法踢出其他设备。
        </p>
      )}

      {error && !selected && (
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
        <ul
          className={
            embedded
              ? 'divide-y divide-border/60 overflow-hidden rounded-xl border border-border/70 bg-secondary/20'
              : 'overflow-hidden rounded-2xl border border-border/60 bg-card'
          }
        >
          {sessions.map((session) => {
            const canRevoke = !restricted || session.current
            return (
              <li
                key={session.id}
                className={`relative flex items-center gap-3 ${embedded ? 'px-3 py-2' : 'min-h-[70px] px-4 py-3 not-last:after:absolute not-last:after:inset-x-0 not-last:after:bottom-0 not-last:after:ml-16 not-last:after:border-b not-last:after:border-border/70'}`}
              >
                <div
                  className={`grid shrink-0 place-items-center rounded-xl ${embedded ? 'size-8 [&>svg]:size-4' : 'size-9 [&>svg]:size-[19px]'} ${session.current ? 'bg-success/15 text-success' : 'bg-secondary/75 text-foreground/75'}`}
                >
                  <DeviceIcon session={session} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span
                      className={`truncate font-medium ${embedded ? 'text-[13px]' : 'text-sm'}`}
                      title={session.label}
                    >
                      {session.label}
                    </span>
                    {session.current && (
                      <span className="shrink-0 rounded-md bg-success/12 px-1.5 py-0.5 text-[11px] font-medium text-success">
                        本机
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground tabular-nums">
                    {session.ip && <span className="break-all">{session.ip}</span>}
                    {session.ip && <span aria-hidden="true">·</span>}
                    <span>
                      <span className="sr-only">最后活跃：</span>
                      {formatRelativeTime(session.lastSeenAt)}
                    </span>
                  </div>
                </div>
                {managing && canRevoke ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={loading || revoking}
                    aria-label={`下线 ${session.label} ${session.ip ?? ''}`}
                    aria-haspopup="dialog"
                    onClick={() => {
                      setError(null)
                      setSelected(session)
                    }}
                    className="h-11 shrink-0 px-2.5 text-[13px] text-destructive hover:bg-destructive/10 hover:text-destructive"
                  >
                    下线
                  </Button>
                ) : (
                  <span className="shrink-0 text-xs text-muted-foreground">{VIA_LABEL[session.via]}</span>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {selected && (
        <Sheet
          title={selected.current ? '退出当前设备？' : '下线此设备？'}
          dismissable={!revoking}
          onClose={() => {
            setSelected(null)
            setError(null)
          }}
        >
          <div className="space-y-4 px-4 pt-2 pb-5 text-sm">
            <div className="break-all rounded-xl bg-secondary/60 p-3">
              {selected.label}
              <p className="mt-1 text-xs text-muted-foreground">
                {[selected.ip, VIA_LABEL[selected.via], formatRelativeTime(selected.lastSeenAt)]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>
            <p>
              {selected.current
                ? '本机将退出登录，需要重新验证身份。'
                : '该设备将立即退出登录，下次使用时需要重新验证身份。'}
            </p>
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
            <Button
              variant="destructive"
              className="h-11 w-full rounded-xl"
              disabled={revoking}
              onClick={() => void revoke(selected)}
            >
              {revoking && <LoaderCircle className="animate-spin" aria-hidden="true" />}
              {selected.current ? '确认退出' : '确认下线'}
            </Button>
          </div>
        </Sheet>
      )}
    </div>
  )
}
