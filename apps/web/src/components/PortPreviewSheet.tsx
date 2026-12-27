import { useCallback, useEffect, useRef, useState } from 'react'
import { Dialog } from 'radix-ui'
import type { PreviewPortInfo } from '@aiveos/protocol'
import PreviewFeedback from './PreviewFeedback'
import { serviceKey, usePreviewServices } from '../lib/previewServices'
import { requestHub, useRunnerApi } from '../lib/api'
import { useRunnerId } from '../lib/runnerScope'
import { useRunnerSnapshot } from '../lib/runnerSnapshot'
import { previewAddress, previewKey, previewPixelRatio, previewTarget, recent, services } from '../lib/preview'
import { PortPickerView } from './portPreview/PortPickerView'
import { PreviewHeader } from './portPreview/PreviewToolbar'
import { PreviewViewport } from './portPreview/PreviewViewport'
import type { PreviewPage, PreviewPaneProps, PreviewSize } from './portPreview/shared'

export function PreviewPane({ target: initial, mobile, threadId, cwd, onClose, onAddress }: PreviewPaneProps) {
  const [target] = useState(initial)
  const runner = useRunnerId()
  const api = useRunnerApi()
  const name = useRunnerSnapshot()?.data.find((r) => r.id === runner)?.name || runner || '本机'
  const key = previewKey(runner, { threadId, cwd })
  const { list, save } = usePreviewServices(serviceKey(runner, { cwd, threadId }))
  const [collapsed, setCollapsed] = useState(false)
  const [editing, setEditing] = useState(false)
  const [feedback, setFeedback] = useState(false)
  const [ports, setPorts] = useState<PreviewPortInfo[]>([])
  const [discovering, setDiscovering] = useState(false)
  const [discoveryError, setDiscoveryError] = useState('')
  const [input, setInput] = useState(target || '')
  const [page, setPage] = useState<PreviewPage>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [warning, setWarning] = useState('')
  const [picker, setPicker] = useState(!target)
  const [size, setSize] = useState<PreviewSize>(0)
  const [full, setFull] = useState(false)
  const [history, setHistory] = useState<string[]>([])
  const [index, setIndex] = useState(-1)
  const [revision, reload] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(0)
  const [entryError, setEntryError] = useState('')
  const frame = useRef<HTMLIFrameElement>(null)
  const container = useRef<HTMLDivElement>(null)
  const serial = useRef(0)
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
  const hiddenTools = Boolean(mobile && !picker && (full || collapsed) && !editing && !error && !feedback)
  const active = !!(page || error || busy)
  const service = page ? list.find((s) => s.port === page.port) : undefined

  return (
    <div
      className={
        (full || (mobile && !picker)
          ? 'fixed inset-0 z-50 safe-top pb-[env(safe-area-inset-bottom)] '
          : 'relative h-full ') + 'flex min-h-0 flex-col bg-background text-foreground'
      }
    >
      <PreviewHeader
        hiddenTools={hiddenTools}
        mobile={mobile}
        picker={picker}
        editing={editing}
        full={full}
        active={active}
        busy={busy}
        error={error}
        name={name}
        input={input}
        current={current}
        index={index}
        historyLength={history.length}
        page={page}
        service={service}
        size={size}
        cwd={cwd}
        threadId={threadId}
        frame={frame}
        form={form}
        onClose={onClose}
        onTogglePicker={toggle}
        onExitHidden={() => {
          setFull(false)
          setCollapsed(false)
        }}
        onStartEditing={() => setEditing(true)}
        onCancelEditing={() => {
          setEditing(false)
          setInput(last.current)
          setEntryError('')
        }}
        onJump={jump}
        onReload={() => void open(last.current, true)}
        onToggleFull={() => setFull(!full)}
        onOpenFeedback={() => setFeedback(true)}
        onChangeSize={setSize}
        onTogglePin={() => {
          if (page) save(page.port, { pinned: !service?.pinned, ipv6: page.address.startsWith('[') })
        }}
      />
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
        <PortPickerView
          form={form}
          ports={ports}
          list={list}
          pinned={pinned}
          named={named}
          suggested={suggested}
          previous={previous}
          threadId={threadId}
          discovering={discovering}
          entryError={entryError}
          discoveryError={discoveryError}
          onDiscover={() => void discover()}
          onOpen={(address) => void open(address)}
          onSaveService={save}
        />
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
      <PreviewViewport
        picker={picker}
        container={container}
        frame={frame}
        error={error}
        busy={busy}
        page={page}
        name={name}
        lastAddress={last.current}
        cwd={cwd}
        threadId={threadId}
        size={size}
        compare={compare}
        viewport={viewport}
        primaryWidth={primaryWidth}
        width={width}
        scale={scale}
        pixelRatio={pixelRatio}
        revision={revision}
        current={current}
        onRetry={() => void open(last.current, true)}
        onTogglePicker={toggle}
        onOpenFeedback={() => setFeedback(true)}
      />
    </div>
  )
}

export default function MobilePreviewHost() {
  const runner = useRunnerId()
  const [preview, setPreview] = useState<PreviewPaneProps>()
  useEffect(() => {
    const receive = (e: Event) => {
      const data = (e as CustomEvent<PreviewPaneProps & { runner: string }>).detail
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
