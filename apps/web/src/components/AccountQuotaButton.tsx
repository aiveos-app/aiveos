import type { AccountQuota } from '@aiveos/protocol'
import { cn } from 'cn'
import { RefreshCw } from 'lucide-react'
import { Popover } from 'radix-ui'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, useRunnerApi } from '../lib/api'
import { onProviderChange } from '../lib/providerSnapshot'
import { useRunnerId } from '../lib/runnerScope'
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
  model: string
  provider: string
  name: string
  visible: boolean
  desktop: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
}

export default function AccountQuotaButton({ model, provider, name, visible, desktop, open, onOpenChange }: Props) {
  const api = useRunnerApi()
  const [quota, setQuota] = useState<AccountQuota | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const runner = useRunnerId()
  const generation = useRef(0)
  const pending = useRef(false)
  const supported = ['codex', 'antigravity', 'claude'].includes(provider)
  const read = useCallback(
    async (refresh = false) => {
      if (!supported || pending.current || document.hidden) return
      const request = ++generation.current
      pending.current = true
      setLoading(true)
      setError(null)
      try {
        const { data } = await api.accountQuota(provider, refresh)
        const normalized = data && typeof data === 'object' && Array.isArray(data.windows) ? data : null
        if (request === generation.current) setQuota(normalized)
      } catch (cause) {
        if (request !== generation.current) return
        const unavailable =
          (cause instanceof ApiError && (cause.status === 404 || cause.code === 'path_not_allowed')) ||
          (cause instanceof Error && cause.message.includes('path_not_allowed'))
        setError(
          unavailable
            ? '额度接口不可用，请检查 Hub 和 Runner 是否已更新。'
            : '额度请求失败，请检查 Runner 连接后重试。',
        )
        setQuota((last) => last && { ...last, stale: true })
      } finally {
        if (request === generation.current) {
          pending.current = false
          setLoading(false)
        }
      }
    },
    [api, provider, supported],
  )

  useEffect(
    () =>
      onProviderChange((scope) => {
        if (scope !== runner) return
        generation.current++
        pending.current = false
        setQuota(null)
        setError(null)
        setLoading(false)
        if (visible) void read(true)
      }),
    [read, runner, visible],
  )

  useEffect(() => {
    if (!visible || !supported) return
    const check = () => void read()
    let stopped = false
    let timer: number | undefined
    const poll = async () => {
      await read()
      if (!stopped) timer = window.setTimeout(poll, 15 * 60_000)
    }
    void poll()
    document.addEventListener('visibilitychange', check)
    window.addEventListener('focus', check)
    return () => {
      stopped = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('focus', check)
    }
  }, [visible, supported, read])

  const windows = quota?.windows ?? []
  const normalize = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '')
  const activeGroup = windows.find((w) => w.models?.some((m) => normalize(m) === normalize(model)))?.group
  const applicable = activeGroup ? windows.filter((w) => w.group === activeGroup) : windows
  const remaining = applicable.length ? Math.min(...applicable.map((w) => w.remaining)) : null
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
          title={open ? undefined : remaining === null ? (quota ? '查看账号用量' : '暂无账号额度数据') : label}
          className={cn(
            'shrink-0 p-0 data-[state=open]:bg-accent',
            desktop ? 'size-7 rounded-md' : 'size-11 rounded-lg',
            quota?.stale && 'opacity-60',
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              'shrink-0 rounded-full',
              desktop ? 'size-4' : 'size-[18px]',
              remaining === null ? 'border-[3px] border-muted-foreground/30' : quotaColor(remaining),
            )}
            style={
              remaining === null
                ? undefined
                : {
                    background: `conic-gradient(color-mix(in oklab, currentColor 80%, var(--color-muted-foreground)) ${remaining}%, color-mix(in oklab, var(--color-muted-foreground) 30%, transparent) 0)`,
                    maskImage: 'radial-gradient(closest-side, transparent 48%, black 56%)',
                  }
            }
          />
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="end"
          sideOffset={8}
          collisionPadding={8}
          aria-label="账号额度"
          className="z-50 max-h-[var(--radix-popover-content-available-height)] overflow-y-auto w-72 max-w-[calc(100vw-1rem)] space-y-3 rounded-2xl border border-border bg-popover p-4 text-xs text-popover-foreground shadow-xl outline-none"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-sm font-medium">
              {name} · {remaining === null && quota ? '账号用量' : '账号剩余额度'}
            </span>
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
              {quota.source && <p className="break-all text-muted-foreground">{quota.source}</p>}
              {windows.map(({ remaining, minutes, resetsAt, group, label, detail }, index) => (
                <div key={`${group ?? ''}-${label ?? duration(minutes, index)}`} className="space-y-1.5">
                  {group && group !== windows[index - 1]?.group && (
                    <p className="font-medium text-muted-foreground">
                      {group}
                      {activeGroup === group ? ' · 当前模型' : ''}
                    </p>
                  )}
                  <div className="flex justify-between font-medium">
                    <span>{label ?? duration(minutes, index)}</span>
                    <span>{remaining}%</span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                    <div
                      className={cn('h-full rounded-full bg-current', quotaColor(remaining))}
                      style={{ width: `${remaining}%` }}
                    />
                  </div>
                  {detail && <p className="text-muted-foreground">{detail}</p>}
                  {resetsAt && <p className="text-muted-foreground">{time(resetsAt)} 重置</p>}
                </div>
              ))}
              {quota.details?.map((text) => (
                <p key={text}>{text}</p>
              ))}
              {!windows.length && <p className="text-muted-foreground">供应商未返回额度上限，无法计算剩余比例。</p>}
              {quota.expiresAt && <p className="text-muted-foreground">{time(quota.expiresAt)} 到期</p>}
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
                  ? (error ?? '当前供应商未返回额度，请检查登录状态、代理或用量接口。')
                  : '当前 Agent 暂不支持查询账号额度。'}
            </p>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
