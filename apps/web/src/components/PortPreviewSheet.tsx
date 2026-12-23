import { useState, useEffect, useRef, useCallback } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  ExternalLink,
  Globe,
  LoaderCircle,
  Ellipsis,
  Star,
  Pencil,
  MessageSquarePlus,
  Check,
  RefreshCw,
  MonitorSmartphone,
  X,
  Maximize2,
  Minimize2,
  TriangleAlert,
} from 'lucide-react'
import { Dialog } from 'radix-ui'
import type { PreviewPortInfo } from '@aiveos/protocol'
import PreviewFeedback from './PreviewFeedback'
import { RecordingButton } from './WorkbenchRecording'
import { serviceKey, usePreviewServices } from '../lib/previewServices'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
} from './ui/dropdown-menu'
import { requestHub, useRunnerApi } from '../lib/api'
import { useRunnerId } from '../lib/runnerScope'
import { useRunnerSnapshot } from '../lib/runnerSnapshot'
import {
  previewPixelRatio,
  recent,
  previewAddress,
  previewTarget,
  services,
  previewKey,
  type PreviewSource,
} from '../lib/preview'

const tool =
  'inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary hover:text-foreground aria-pressed:bg-secondary aria-pressed:text-foreground disabled:opacity-35 md:size-8'
const button =
  'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-border px-3 text-sm hover:enabled:bg-secondary md:min-h-8 md:text-xs'
type Props = PreviewSource & { onAddress?: (value: string) => void; target?: string; onClose?: () => void }
type Page = { mount: string; port: number; address: string; start: string }
export function PreviewPane({ target: initial, mobile, threadId, cwd, onClose, onAddress }: Props) {
  const [target] = useState(initial)
  const runner = useRunnerId(),
    api = useRunnerApi()
  const name = useRunnerSnapshot()?.data.find((r) => r.id === runner)?.name || runner || '本机'
  const key = previewKey(runner, { threadId, cwd })
  const { list, save } = usePreviewServices(serviceKey(runner, { cwd, threadId }))
  const [renaming, rename] = useState<number>(),
    [alias, setAlias] = useState('')
  const [collapsed, setCollapsed] = useState(false),
    [editing, setEditing] = useState(false)
  const [feedback, setFeedback] = useState(false)
  const [ports, setPorts] = useState<PreviewPortInfo[]>([])
  const [discovering, setDiscovering] = useState(false),
    [discoveryError, setDiscoveryError] = useState('')
  const [input, setInput] = useState(target || ''),
    [page, setPage] = useState<Page>()
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [warning, setWarning] = useState('')
  const [picker, setPicker] = useState(!target),
    [size, setSize] = useState<0 | 390 | 768 | 'compare'>(0),
    [full, setFull] = useState(false)
  const [history, setHistory] = useState<string[]>([]),
    [index, setIndex] = useState(-1)
  const [revision, reload] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(0)
  const [entryError, setEntryError] = useState('')
  const frame = useRef<HTMLIFrameElement>(null),
    container = useRef<HTMLDivElement>(null),
    serial = useRef(0)
  const [width, setWidth] = useState(0)
  const [pixelRatio, setPixelRatio] = useState(1)
  const [viewport, setViewport] = useState(0)
  const current = history[index] || page?.start || '/'
  const last = useRef(target || '')
  const discover = useCallback(async () => {
    setDiscovering(true)
    setDiscoveryError('')
    try {
      const r = await api.previewPorts()
      setPorts(r.data)
    } catch {
      setDiscoveryError('未能获取监听端口，请检查执行机连接和版本。')
    } finally {
      setDiscovering(false)
    }
  }, [api])
  useEffect(() => {
    if (picker) void discover()
  }, [picker, discover])
  const open = useCallback(
    async (value: string, preserveHistory = false) => {
      const location = previewTarget(value)
      if (!location) {
        setEntryError('请输入 1024–65535 的端口或本机 HTTP 地址，例如 5173/orders')
        return
      }
      const id = ++serial.current
      const { port, path } = location
      const address = previewAddress(location)
      last.current = address + path
      setEntryError('')
      setCollapsed(false)
      setEditing(false)
      setViewportHeight(0)
      setPicker(false)
      setInput(last.current)
      setViewport(0)
      setPixelRatio(1)
      setPage(undefined)
      setBusy(true)
      setError('')
      setWarning('')
      if (!preserveHistory) {
        setHistory([path])
        setIndex(0)
      }
      onAddress?.(last.current)
      try {
        const res = await requestHub<{ mount: string }>('/api/preview-session', {
          method: 'POST',
          body: JSON.stringify({ runner, port, ipv6: location.ipv6 }),
          signal: AbortSignal.timeout(12000),
        })
        if (id !== serial.current) return
        if (!/^\/api\/preview-app\/[a-f0-9]{48}$/.test(res?.mount)) throw new Error('unsupported')
        setPage({ mount: res.mount, port, address, start: path })
      } catch (e) {
        if (id !== serial.current) return
        setBusy(false)
        setError(
          e instanceof Error && /offline|disconnect|timeout/i.test(e.message)
            ? '执行机连接不可用，请稍后重试'
            : '无法建立隔离预览，请检查登录状态及 Hub 和执行机版本。',
        )
      }
    },
    [runner, onAddress],
  )
  useEffect(() => {
    if (target) void open(target)
    return () => {
      serial.current++
    }
  }, [open, target])
  useEffect(() => {
    if (!container.current) return
    const observer = new ResizeObserver((entries) => setWidth(entries[0].contentRect.width))
    observer.observe(container.current)
    return () => observer.disconnect()
  }, [page])
  useEffect(() => {
    if (!page || !busy) return
    const timer = setTimeout(() => {
      setBusy(false)
      setError('加载超时，服务未响应或页面无法嵌入。')
    }, 18000)
    return () => clearTimeout(timer)
  }, [page, busy])
  useEffect(() => {
    if (!page) return
    const listen = (event: MessageEvent) => {
      if (
        event.source !== frame.current?.contentWindow ||
        event.origin !== 'null' ||
        event.data?.type !== 'aiveos-preview'
      )
        return
      const { kind, reason, path, width: measured } = event.data
      if (mobile && frame.current && pixelRatio === 1 && (kind === 'ready' || kind === 'resize')) {
        const el = frame.current
        setPixelRatio(
          previewPixelRatio(el.clientWidth, el.clientHeight, measured, event.data.height, window.devicePixelRatio),
        )
      }
      if (kind === 'scroll') {
        if (mobile && (reason === 'down' || reason === 'up')) setCollapsed(reason === 'down')
        return
      }
      if (Number.isInteger(event.data.height) && event.data.height > 0 && event.data.height < 32768)
        setViewportHeight(event.data.height)
      if (Number.isInteger(measured) && measured > 0 && measured < 16384) setViewport(measured)
      if (kind === 'error' || kind === 'warning') {
        const text = typeof reason === 'string' ? reason.slice(0, 180) : '页面加载异常'
        if (kind === 'error') {
          setBusy(false)
          setError(text)
        } else setWarning(text)
        return
      }
      if (kind !== 'ready' && kind !== 'navigate') return
      setBusy(false)
      if (recent.size >= 150 && !recent.has(key)) recent.delete(recent.keys().next().value!)
      recent.set(key, [page.port, ...(recent.get(key) ?? []).filter((p) => p !== page.port)].slice(0, 4))
      if (
        typeof path === 'string' &&
        path.startsWith('/') &&
        path.length < 4096 &&
        path !== current &&
        previewTarget(page.address + path)
      ) {
        setInput(page.address + path)
        last.current = page.address + path
        onAddress?.(last.current)
        setHistory([...history.slice(0, index + 1), path])
        setIndex(index + 1)
      }
    }
    window.addEventListener('message', listen)
    return () => window.removeEventListener('message', listen)
  }, [current, page, key, history, index, onAddress, mobile, pixelRatio])
  const jump = (next: number) => {
    if (!page || !history[next]) return
    const path = history[next]
    setIndex(next)
    setBusy(true)
    setError('')
    setWarning('')
    setPage({ ...page, start: path })
    setInput(page.address + path)
    last.current = page.address + path
    onAddress?.(last.current)
    reload((n) => n + 1)
  }
  useEffect(() => {
    if (!full) return
    const exitOnEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFull(false)
    }
    window.addEventListener('keydown', exitOnEscape)
    return () => window.removeEventListener('keydown', exitOnEscape)
  }, [full])
  const pinned = list.filter((p) => p.pinned).map((p) => p.port)
  const suggested = services(runner, { threadId, cwd }).filter((p) => !pinned.includes(p))
  const previous = (recent.get(key) ?? []).filter((p) => !pinned.includes(p) && !suggested.includes(p))
  const named = list
    .filter((s) => s.name && ![...pinned, ...suggested, ...previous].includes(s.port))
    .map((s) => s.port)
  const extra = ports.filter((p) => ![...pinned, ...suggested, ...previous, ...named].includes(p.port))
  const common = extra.filter((p) => [3000, 3001, 4173, 5173, 5174, 8000, 8080, 8081, 4200, 4321].includes(p.port))
  const other = extra.filter((p) => !common.includes(p))
  const row = (port: number) => {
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
            save(port, { name: alias.trim(), ipv6 })
            rename(undefined)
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
                  rename(undefined)
                }
              }}
            />
          </label>
          <button type="submit" className={tool} aria-label="保存服务名称">
            <Check className="size-4" />
          </button>
          <button type="button" className={tool} aria-label="取消命名" onClick={() => rename(undefined)}>
            <X className="size-4" />
          </button>
        </form>
      )
    return (
      <div key={port} className="flex items-center border-b border-border/60">
        <button
          type="button"
          className="flex min-h-14 min-w-0 flex-1 items-center gap-2 rounded-lg px-1 text-left hover:bg-secondary/70"
          onClick={() => void open(previewAddress({ port, ipv6 }))}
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
          className={tool}
          title={'命名服务 ' + port}
          onClick={() => {
            setAlias(entry?.name ?? '')
            rename(port)
          }}
        >
          <Pencil className="size-4" />
        </button>
        <button
          type="button"
          className={tool}
          aria-pressed={!!entry?.pinned}
          title={(entry?.pinned ? '取消固定 ' : '固定服务 ') + port}
          onClick={() => save(port, { pinned: !entry?.pinned, ipv6 })}
        >
          <Star className={'size-4 ' + (entry?.pinned ? 'fill-amber-400 text-amber-500' : '')} />
        </button>
      </div>
    )
  }
  const group = (title: string, items: number[]) =>
    items.length > 0 && (
      <section className="mb-5">
        <h3 className="mb-1 text-xs font-medium text-muted-foreground">{title}</h3>
        {items.map(row)}
      </section>
    )
  const toggle = () => {
    setPicker(!picker)
    setFull(false)
    setCollapsed(false)
    setEditing(false)
    setEntryError('')
    setInput(last.current)
  }
  const form = (
    <form
      className="flex min-w-0 items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        void open(input.startsWith('/') && page ? page.address + input : input)
      }}
    >
      <input
        aria-label="开发服务地址"
        ref={(el) => {
          if (el && editing && document.activeElement !== el) el.focus()
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && editing) {
            e.preventDefault()
            setInput(last.current)
            setEntryError('')
            setEditing(false)
          }
        }}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        value={input}
        onChange={(e) => setInput(e.target.value)}
        className="h-11 min-w-0 flex-1 rounded-lg border border-border bg-background px-3 font-mono text-base md:h-9 md:text-xs"
        placeholder="端口或 localhost 地址"
      />
      <button
        type="submit"
        disabled={!input.trim()}
        className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-40 md:min-h-9 md:text-xs"
      >
        打开
      </button>
    </form>
  )
  const compare = size === 'compare'
  const primaryWidth = compare ? 390 : size || width
  const scale =
    width > 0 && primaryWidth ? Math.min(1, (compare ? width - 10 : width) / (compare ? 1158 : primaryWidth)) : 1
  const hiddenTools = mobile && !picker && (full || collapsed) && !editing && !error && !feedback
  const active = !!(page || error || busy)
  const service = page && list.find((s) => s.port === page.port)
  const itemClass = 'min-h-11 md:min-h-9'
  const tools = (
    <DropdownMenu>
      <DropdownMenuTrigger className={tool} aria-label="预览选项">
        <Ellipsis className="size-5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48">
        {mobile && (
          <>
            <DropdownMenuItem className={itemClass} onSelect={toggle}>
              <Globe />
              切换开发服务
            </DropdownMenuItem>
            <DropdownMenuItem className={itemClass} disabled={!index || busy || !page} onSelect={() => jump(index - 1)}>
              <ArrowLeft />
              后退
            </DropdownMenuItem>
            <DropdownMenuItem
              className={itemClass}
              disabled={index === history.length - 1 || busy || !page}
              onSelect={() => jump(index + 1)}
            >
              <ArrowRight />
              前进
            </DropdownMenuItem>
            {page && (
              <DropdownMenuItem asChild className={itemClass}>
                <a href={page.mount + current} target="_blank" rel="noopener noreferrer">
                  <ExternalLink />
                  在新标签页打开
                </a>
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
          </>
        )}
        {([0, 390, 768, 'compare'] as const).map((value) =>
          value === 'compare' && mobile ? null : (
            <DropdownMenuItem key={value} className={itemClass} onSelect={() => setSize(value)}>
              {size === value ? <Check /> : <MonitorSmartphone />}
              {value === 'compare'
                ? '并排对比 390 / 768'
                : value === 390
                  ? '手机 390 px'
                  : value === 768
                    ? '平板 768 px'
                    : '自适应宽度'}
            </DropdownMenuItem>
          ),
        )}
        {page && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className={itemClass}
              onSelect={() => save(page.port, { pinned: !service?.pinned, ipv6: page.address.startsWith('[') })}
            >
              <Star />
              {service?.pinned ? '取消固定' : '固定当前服务'}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
  const header = hiddenTools ? (
    <button
      type="button"
      aria-label={full ? '退出全屏' : '显示预览工具栏'}
      onClick={() => {
        setFull(false)
        setCollapsed(false)
      }}
      className="absolute right-2 top-[max(0.5rem,env(safe-area-inset-top))] z-20 grid size-11 place-items-center rounded-full border border-border bg-card/90 shadow"
    >
      {full ? <Minimize2 className="size-4" /> : <ChevronDown className="size-4" />}
    </button>
  ) : (
    <div
      className={
        'flex min-w-0 shrink-0 items-center gap-0.5 border-border bg-card px-1 py-0.5 ' +
        (mobile && !picker ? 'order-last border-t [&>button]:min-h-11 [&>button]:min-w-11' : 'border-b')
      }
    >
      {picker ? (
        <>
          <span className="flex min-w-0 flex-1 items-center gap-2 px-2 text-sm">
            <Globe className="size-4 shrink-0" />
            <span className="truncate">{name}</span>
          </span>
          {active && (
            <button type="button" className={button} onClick={toggle}>
              返回预览
            </button>
          )}
          {onClose && (
            <button type="button" className={tool} aria-label="关闭应用预览" onClick={onClose}>
              <X className="size-5" />
            </button>
          )}
        </>
      ) : editing ? (
        <>
          <div className="min-w-0 flex-1">{form}</div>
          <button
            type="button"
            className={tool}
            aria-label="取消编辑地址"
            onClick={() => {
              setEditing(false)
              setInput(last.current)
              setEntryError('')
            }}
          >
            <X className="size-4" />
          </button>
        </>
      ) : (
        <>
          {mobile ? (
            <button
              type="button"
              className={tool}
              aria-label={onClose ? '关闭应用预览' : '返回服务列表'}
              onClick={onClose ?? toggle}
            >
              {onClose ? <X className="size-5" /> : <ArrowLeft className="size-5" />}
            </button>
          ) : (
            <>
              <button type="button" title="切换开发服务" className={tool} onClick={toggle}>
                <Globe className="size-4" />
              </button>
              <button
                type="button"
                className={tool}
                title="后退"
                disabled={!index || busy || !page}
                onClick={() => jump(index - 1)}
              >
                <ArrowLeft className="size-4" />
              </button>
              <button
                type="button"
                className={tool}
                title="前进"
                disabled={index === history.length - 1 || busy || !page}
                onClick={() => jump(index + 1)}
              >
                <ArrowRight className="size-4" />
              </button>
            </>
          )}
          <button
            type="button"
            aria-label="编辑开发服务地址"
            title={name + ' · ' + input.split(/[?#]/)[0]}
            className="mx-0.5 flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg bg-secondary/70 px-2 text-left text-xs md:min-h-8"
            onClick={() => setEditing(true)}
          >
            <span className="min-w-0 flex-1 truncate font-mono">
              {service?.name ? service.name + ' · ' : ''}
              {input.split(/[?#]/)[0]}
            </span>
          </button>
          <button
            type="button"
            className={tool}
            title="重新加载"
            disabled={busy}
            onClick={() => void open(last.current, true)}
          >
            <RefreshCw className="size-4" />
          </button>
          {(cwd || threadId) && (
            <button
              type="button"
              className={tool}
              title="反馈给 Agent"
              disabled={busy}
              onClick={() => setFeedback(true)}
            >
              <MessageSquarePlus className="size-4" />
            </button>
          )}
          {!mobile && page && !busy && !error && (
            <RecordingButton
              label="录制预览"
              name={service?.name || `端口 ${page.port} 预览`}
              getTarget={() => frame.current}
            />
          )}
          {page && !mobile && (
            <a
              title="在新标签页打开"
              href={page.mount + current}
              target="_blank"
              rel="noopener noreferrer"
              className={tool}
            >
              <ExternalLink className="size-4" />
            </a>
          )}
          <button type="button" className={tool} title={full ? '退出全屏' : '全屏预览'} onClick={() => setFull(!full)}>
            {full ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
          </button>
          {tools}
        </>
      )}
    </div>
  )
  return (
    <div
      className={
        (full || (mobile && !picker)
          ? 'fixed inset-0 z-50 safe-top pb-[env(safe-area-inset-bottom)] '
          : 'relative h-full ') + 'flex min-h-0 flex-col bg-background text-foreground'
      }
    >
      {header}
      {feedback && (
        <PreviewFeedback
          frame={frame.current}
          address={last.current}
          width={viewport || frame.current?.clientWidth || 0}
          height={viewportHeight || frame.current?.clientHeight || 0}
          issue={error ? '预览加载失败，请检查服务连接和日志。' : warning ? '预览出现脚本或资源加载异常。' : undefined}
          cwd={cwd}
          threadId={threadId}
          mobile={mobile}
          close={() => setFeedback(false)}
          onReturn={onClose}
        />
      )}
      {picker && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-xl px-4 py-5">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-lg font-semibold">应用预览</h2>
              <button
                type="button"
                disabled={discovering}
                className={tool}
                title="刷新服务列表"
                onClick={() => void discover()}
              >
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
            {group('已固定', pinned)}
            {group('已命名', named)}
            {group(threadId ? '当前会话' : '当前目录', suggested)}
            {group('最近使用', previous)}
            {group(
              '常用开发端口',
              common.map((p) => p.port),
            )}
            {other.length > 0 && (
              <details open={!suggested.length && !previous.length && !common.length}>
                <summary className="min-h-11 cursor-pointer py-3 text-sm">其他监听端口 ({other.length})</summary>
                {other.map((p) => row(p.port))}
              </details>
            )}
            {!discovering && !ports.length && !list.length && !suggested.length && !previous.length && (
              <p className="text-sm text-muted-foreground">尚未检测到开发服务。请先在执行机启动应用，或输入端口。</p>
            )}
          </div>
        </div>
      )}
      {!picker && !hiddenTools && (
        <div className="shrink-0 px-2">
          {mobile && !error && !busy && viewport > 0 && primaryWidth > 0 && viewport < primaryWidth * 0.8 && (
            <p className="mb-1 mt-1 text-xs text-muted-foreground">
              内页仅获得 {viewport} px 宽度，可在新标签页查看完整页面。
            </p>
          )}
          {(warning || entryError) && (
            <p role="status" className="mt-1 break-words text-xs text-amber-600 dark:text-amber-400">
              {entryError || warning}
            </p>
          )}
        </div>
      )}
      <div hidden={picker} ref={container} className="relative min-h-0 flex-1 overflow-hidden bg-secondary/30">
        {error ? (
          <div className="mx-auto flex h-full max-w-md flex-col items-center justify-center gap-4 px-5 text-center">
            <TriangleAlert className="size-7 text-muted-foreground" />
            <p role="alert" className="text-pretty break-words text-sm">
              {error}
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              <button type="button" className={button} onClick={() => void open(last.current, true)}>
                重试
              </button>
              <button type="button" className={button} onClick={toggle}>
                切换服务
              </button>
            </div>
            <details className="text-xs text-muted-foreground">
              <summary className="cursor-pointer py-3">查看诊断</summary>
              <p>
                {name} · HTTP · {last.current.split('/')[0]} · 隔离预览
              </p>
              <p>检查服务监听的回环地址和开发服务器日志。</p>
              {(cwd || threadId) && (
                <button type="button" className={button + ' mt-2'} onClick={() => setFeedback(true)}>
                  将诊断插入会话
                </button>
              )}
            </details>
          </div>
        ) : (
          page && (
            <>
              {size !== 0 && (
                <div className="pointer-events-none absolute bottom-2 right-2 z-10 rounded-md bg-card px-2 py-1 text-xs shadow">
                  {compare ? '390 / 768' : viewport || primaryWidth} px · {Math.round(scale * 100)}%
                </div>
              )}
              <iframe
                ref={frame}
                sandbox="allow-scripts allow-forms"
                referrerPolicy="no-referrer"
                key={revision + page.mount}
                src={page.mount + page.start}
                title={'端口 ' + page.port + ' 预览'}
                style={
                  size === 0
                    ? { width: 100 * pixelRatio + '%', height: 100 * pixelRatio + '%' }
                    : {
                        width: primaryWidth * pixelRatio,
                        height: (100 * pixelRatio) / scale + '%',
                        left: Math.max(0, (width - (compare ? 1158 * scale + 10 : primaryWidth * scale)) / 2),
                        transform: 'scale(' + scale + ')',
                      }
                }
                className="absolute top-0 isolate block h-full w-full origin-top-left border-none bg-white"
              />
              {compare && (
                <iframe
                  title="平板对比预览"
                  sandbox="allow-scripts allow-forms"
                  referrerPolicy="no-referrer"
                  src={page.mount + current}
                  className="absolute top-0 block origin-top-left border-none bg-white"
                  style={{
                    width: 768,
                    height: 100 / scale + '%',
                    left: Math.max(0, (width - 1158 * scale - 10) / 2) + 390 * scale + 10,
                    transform: 'scale(' + scale + ')',
                  }}
                />
              )}
            </>
          )
        )}
        {busy && (
          <div role="status" className="absolute inset-0 flex items-center justify-center gap-2 bg-background text-sm">
            <LoaderCircle className="size-4 animate-spin" />
            正在连接开发服务…
          </div>
        )}
      </div>
    </div>
  )
}

export default function MobilePreviewHost() {
  const runner = useRunnerId()
  const [preview, setPreview] = useState<Props>()
  useEffect(() => {
    const receive = (e: Event) => {
      const data = (e as CustomEvent<Props & { runner: string }>).detail
      if (data.runner === runner) setPreview(data)
    }
    window.addEventListener('aiveos-open-preview', receive)
    return () => window.removeEventListener('aiveos-open-preview', receive)
  }, [runner])
  return (
    <Dialog.Root
      open={!!preview}
      onOpenChange={(open) => {
        if (!open) setPreview(undefined)
      }}
    >
      <Dialog.Portal>
        <Dialog.Content aria-describedby={undefined} className="fixed inset-0 z-50 bg-background safe-top safe-bottom">
          <Dialog.Title className="sr-only">应用预览</Dialog.Title>
          {preview && <PreviewPane {...preview} mobile onClose={() => setPreview(undefined)} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
