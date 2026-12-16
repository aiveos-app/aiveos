import type { AccountQuota } from '@aiveos/protocol'
import { cn } from 'cn'
import { RefreshCw } from 'lucide-react'
import { Popover } from 'radix-ui'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useRunnerApi } from '../lib/api'
import { Button } from './ui/button'

function quotaColor(remaining: number) {
  return remaining <= 20 ? 'text-destructive' : remaining <= 50 ? 'text-warning' : 'text-success'
}

function duration(minutes: number | undefined, index: number) {
  if (!minutes) return index ? '次要额度' : '主要额度'
  if (minutes === 10080) return '每周'
  if (minutes % 1440 === 0) return `${minutes / 1440} 天`
  return minutes % 60 === 0 ? `${minutes / 60} 小时` : `${minutes} 分钟`
}

function time(ms: number) {
  return new Date(ms).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

type Props = {
  provider: string
  name: string
  visible: boolean
  desktop: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
}

export default function AccountQuotaButton({ provider, name, visible, desktop, open, onOpenChange }: Props) {
  const api = useRunnerApi()
  const [quota, setQuota] = useState<AccountQuota | null>(null)
  const [loading, setLoading] = useState(false)
  const pending = useRef(false)
  const supported = provider === 'codex'
  const read = useCallback(
    async (refresh = false) => {
      if (!supported || pending.current || document.hidden) return
      pending.current = true
      setLoading(true)
      try {
        const { data } = await api.accountQuota(provider, refresh)
        setQuota(data)
      } catch {
        setQuota((last) => last && { ...last, stale: true })
      } finally {
        pending.current = false
        setLoading(false)
      }
    },
    [api, provider, supported],
  )

  useEffect(() => {
    if (!visible || !supported) return
    const check = () => void read()
    check()
    const timer = window.setInterval(check, 300_000)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('focus', check)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('focus', check)
    }
  }, [visible, supported, read])

  const remaining = quota?.windows.length ? Math.min(...quota.windows.map((w) => w.remaining)) : null
  const label = remaining === null ? '账号额度' : `账号剩余额度 ${remaining}%`
  return (
    <Popover.Root
      modal={!desktop}
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next)
        if (next) void read()
      }}
    >
      <Popover.Trigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={label}
          title={label}
          className={cn(
            'relative shrink-0 p-0 tabular-nums text-foreground data-[state=open]:bg-accent',
            desktop ? 'h-7 w-9 rounded-md' : 'size-11 rounded-lg',
            quota?.stale && 'opacity-60',
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              'shrink-0 rounded-full',
              desktop ? 'size-7' : 'size-9',
              remaining === null ? 'border-2 border-dashed border-muted-foreground/60' : quotaColor(remaining),
            )}
            style={
              remaining === null
                ? undefined
                : {
                    background: `conic-gradient(currentColor ${remaining}%, var(--color-border) 0)`,
                    maskImage: !desktop
                      ? 'radial-gradient(closest-side, transparent 82%, black 88%)'
                      : 'radial-gradient(closest-side, transparent 80%, black 87%)',
                  }
            }
          />
          <span
            className={cn(
              'absolute leading-none',
              desktop ? (remaining === 100 ? 'text-[8px]' : 'text-[9px]') : 'text-[10px]',
              remaining !== null && quotaColor(remaining),
            )}
          >
            {remaining === null ? '—' : `${remaining}%`}
          </span>
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="end"
          sideOffset={8}
          collisionPadding={8}
          aria-label="账号额度"
          className="z-50 w-72 max-w-[calc(100vw-1rem)] space-y-3 rounded-2xl border border-border bg-popover p-4 text-xs text-popover-foreground shadow-xl outline-none"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-sm font-medium">{name} · 账号剩余额度</span>
            {supported && (
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label="刷新额度"
                disabled={loading}
                className="-my-1 size-8"
                onClick={() => void read(true)}
              >
                <RefreshCw className={cn('size-3.5', loading && 'motion-safe:animate-spin')} />
              </Button>
            )}
          </div>
          {quota ? (
            <>
              {quota.windows.map(({ remaining, minutes, resetsAt }, index) => (
                <div key={duration(minutes, index)} className="space-y-1.5">
                  <div className="flex justify-between font-medium">
                    <span>{duration(minutes, index)}</span>
                    <span>{remaining}%</span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                    <div
                      className={cn('h-full rounded-full bg-current', quotaColor(remaining))}
                      style={{ width: `${remaining}%` }}
                    />
                  </div>
                  {resetsAt && <p className="text-muted-foreground">{time(resetsAt)} 重置</p>}
                </div>
              ))}
              <p className="border-t border-border pt-2 text-[11px] text-muted-foreground">
                {quota.stale ? '刷新失败，上次更新于 ' : '更新于 '}
                {time(quota.updatedAt)}
              </p>
            </>
          ) : (
            <p role="status" className="text-muted-foreground">
              {loading
                ? '正在读取额度…'
                : supported
                  ? '暂时无法获取额度，请检查 Codex 登录状态。API 密钥模式不提供订阅额度。'
                  : '当前 Agent 暂不支持查询账号额度。'}
            </p>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
