import { useState, type ReactNode } from 'react'
import { ArrowUpRight, Check, Globe, Pencil, RefreshCw, Star, X } from 'lucide-react'
import type { PreviewPortInfo } from '@aiveos/protocol'
import { previewAddress } from '../../lib/preview'
import { COMMON_DEV_PORTS, type PreviewServiceEntry, toolClass } from './shared'

export function PortPickerView({
  form,
  ports,
  list,
  pinned,
  named,
  suggested,
  previous,
  threadId,
  discovering,
  entryError,
  discoveryError,
  onDiscover,
  onOpen,
  onSaveService,
}: {
  form: ReactNode
  ports: PreviewPortInfo[]
  list: PreviewServiceEntry[]
  pinned: number[]
  named: number[]
  suggested: number[]
  previous: number[]
  threadId?: string
  discovering: boolean
  entryError: string
  discoveryError: string
  onDiscover: () => void
  onOpen: (address: string) => void
  onSaveService: (port: number, patch: { name?: string; pinned?: boolean; ipv6?: boolean }) => void
}) {
  const [renaming, setRenaming] = useState<number>()
  const [alias, setAlias] = useState('')

  const extra = ports.filter((p) => ![...pinned, ...suggested, ...previous, ...named].includes(p.port))
  const common = extra.filter((p) => COMMON_DEV_PORTS.includes(p.port))
  const other = extra.filter((p) => !common.includes(p))

  const renderRow = (port: number) => {
    const service = ports.find((p) => p.port === port)
    const entry = list.find((s) => s.port === port)
    const ipv6 = service ? service.address === '::1' : (entry?.ipv6 ?? false)
    if (renaming === port)
      return (
        <form
          key={port}
          className="flex min-h-14 items-center gap-1"
          onSubmit={(e) => {
            e.preventDefault()
            onSaveService(port, { name: alias.trim(), ipv6 })
            setRenaming(undefined)
          }}
        >
          <label className="flex min-w-0 flex-1 items-center gap-2 font-mono text-xs">
            :{port}
            <input
              aria-label="服务名称"
              maxLength={40}
              className="h-11 min-w-0 flex-1 rounded-lg border border-border bg-background px-2 text-base md:text-sm"
              placeholder="例如 订单前端"
              value={alias}
              onChange={(e) => setAlias(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault()
                  setRenaming(undefined)
                }
              }}
            />
          </label>
          <button type="submit" className={toolClass} aria-label="保存服务名称">
            <Check className="size-4" />
          </button>
          <button type="button" className={toolClass} aria-label="取消命名" onClick={() => setRenaming(undefined)}>
            <X className="size-4" />
          </button>
        </form>
      )
    return (
      <div key={port} className="flex items-center border-b border-border/60">
        <button
          type="button"
          className="flex min-h-14 min-w-0 flex-1 items-center gap-2 rounded-lg px-1 text-left hover:bg-secondary/70"
          onClick={() => onOpen(previewAddress({ port, ipv6 }))}
        >
          <Globe className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold">
              {entry?.name && entry.name + ' '}
              <span className="font-mono">:{port}</span>
            </span>
            {service?.process && (
              <span className="block truncate text-xs text-muted-foreground">{service.process}</span>
            )}
          </span>
          <span className="shrink-0 text-xs text-muted-foreground">{service ? '监听中' : '待验证'}</span>
          <ArrowUpRight className="size-4 shrink-0" />
        </button>
        <button
          type="button"
          className={toolClass}
          title={'命名服务 ' + port}
          onClick={() => {
            setAlias(entry?.name ?? '')
            setRenaming(port)
          }}
        >
          <Pencil className="size-4" />
        </button>
        <button
          type="button"
          className={toolClass}
          aria-pressed={!!entry?.pinned}
          title={(entry?.pinned ? '取消固定 ' : '固定服务 ') + port}
          onClick={() => onSaveService(port, { pinned: !entry?.pinned, ipv6 })}
        >
          <Star className={'size-4 ' + (entry?.pinned ? 'fill-amber-400 text-amber-500' : '')} />
        </button>
      </div>
    )
  }

  const renderGroup = (title: string, items: number[]) =>
    items.length > 0 && (
      <section className="mb-5">
        <h3 className="mb-1 text-xs font-medium text-muted-foreground">{title}</h3>
        {items.map(renderRow)}
      </section>
    )

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-xl px-4 py-5">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold">应用预览</h2>
          <button type="button" disabled={discovering} className={toolClass} title="刷新服务列表" onClick={onDiscover}>
            <RefreshCw className={'size-4 ' + (discovering ? 'animate-spin' : '')} />
          </button>
        </div>
        {form}
        <p className="mb-6 mt-2 text-xs text-muted-foreground">例如 5173 或 http://localhost:3000/orders</p>
        {(entryError || discoveryError) && (
          <p role="alert" className="mb-4 text-sm text-destructive">
            {entryError || discoveryError}
          </p>
        )}
        {renderGroup('已固定', pinned)}
        {renderGroup('已命名', named)}
        {renderGroup(threadId ? '当前会话' : '当前目录', suggested)}
        {renderGroup('最近使用', previous)}
        {renderGroup(
          '常用开发端口',
          common.map((p) => p.port),
        )}
        {other.length > 0 && (
          <details open={!suggested.length && !previous.length && !common.length}>
            <summary className="min-h-11 cursor-pointer py-3 text-sm">其他监听端口 ({other.length})</summary>
            {other.map((p) => renderRow(p.port))}
          </details>
        )}
        {!discovering && !ports.length && !list.length && !suggested.length && !previous.length && (
          <p className="text-sm text-muted-foreground">尚未检测到开发服务。请先在执行机启动应用，或输入端口。</p>
        )}
      </div>
    </div>
  )
}
