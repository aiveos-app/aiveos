import { useCallback, useEffect, useState } from 'react'
import { Dialog } from 'radix-ui'
import type { PreviewPortInfo } from '@aiveos/protocol'
import { ExternalLink, Globe, LoaderCircle, Monitor, RefreshCw, Smartphone, X } from 'lucide-react'
import { useRunnerApi } from '../lib/api'

interface PortPreviewSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  runnerName?: string
}

export default function PortPreviewSheet({ open, onOpenChange, runnerName }: PortPreviewSheetProps) {
  const api = useRunnerApi()
  const [ports, setPorts] = useState<PreviewPortInfo[]>([])
  const [loadingPorts, setLoadingPorts] = useState(false)
  const [portInput, setPortInput] = useState('3000')
  const [pathInput, setPathInput] = useState('')
  const [activePort, setActivePort] = useState<number | null>(null)
  const [activePath, setActivePath] = useState('')
  const [reloadKey, setReloadKey] = useState(0)
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop')
  const [error, setError] = useState<string | null>(null)

  const refreshPorts = useCallback(async () => {
    setLoadingPorts(true)
    setError(null)
    try {
      const res = await api.previewPorts()
      setPorts(res.data)
    } catch (err) {
      const msg = err instanceof Error ? err.message : '探测端口失败'
      setError(
        msg === 'path_not_allowed' || msg === 'not_found'
          ? '当前执行机版本尚未支持端口预览，请先在「设置 → 更新」升级该执行机。'
          : msg,
      )
    } finally {
      setLoadingPorts(false)
    }
  }, [api])

  useEffect(() => {
    if (open) void refreshPorts()
  }, [open, refreshPorts])

  const openPort = (port: number, subPath = '') => {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      setError('端口必须是 1024–65535 之间的整数')
      return
    }
    setError(null)
    setPortInput(String(port))
    setPathInput(subPath)
    setActivePort(port)
    setActivePath(subPath)
    setReloadKey((k) => k + 1)
  }

  const previewHref = activePort ? api.previewUrl(activePort, activePath) : null

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[1px]" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed inset-3 z-50 flex flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl md:inset-8"
        >
          <header className="flex flex-wrap items-center gap-2 border-b border-border bg-card px-3 py-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <Globe className="size-4 shrink-0 text-primary" />
              <Dialog.Title className="truncate text-sm font-semibold text-foreground">
                端口预览{runnerName ? ` · ${runnerName}` : ''}
              </Dialog.Title>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault()
                openPort(Number(portInput.trim()), pathInput.trim())
              }}
              className="order-3 flex w-full min-w-0 items-center gap-1.5 sm:order-none sm:ml-2 sm:w-auto sm:flex-1"
            >
              <input
                value={portInput}
                onChange={(e) => setPortInput(e.target.value)}
                placeholder="端口"
                aria-label="端口号"
                className="w-20 shrink-0 rounded-md border border-border bg-background px-2 py-1 font-mono text-xs outline-none focus:border-primary sm:w-24"
              />
              <input
                value={pathInput}
                onChange={(e) => setPathInput(e.target.value)}
                placeholder="路径（可选，如 /dashboard）"
                aria-label="预览路径"
                className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 font-mono text-xs outline-none focus:border-primary"
              />
              <button
                type="submit"
                className="shrink-0 rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground hover:bg-primary/90"
              >
                预览
              </button>
            </form>

            <div className="ml-auto flex shrink-0 items-center gap-1 sm:ml-0">
              {activePort && (
                <>
                  <button
                    type="button"
                    title="桌面视图"
                    aria-pressed={viewport === 'desktop'}
                    onClick={() => setViewport('desktop')}
                    className={`rounded p-1.5 ${
                      viewport === 'desktop'
                        ? 'bg-secondary text-foreground'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <Monitor className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    title="手机视图 (390px)"
                    aria-pressed={viewport === 'mobile'}
                    onClick={() => setViewport('mobile')}
                    className={`rounded p-1.5 ${
                      viewport === 'mobile'
                        ? 'bg-secondary text-foreground'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <Smartphone className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    title="重新加载"
                    onClick={() => setReloadKey((k) => k + 1)}
                    className="rounded p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
                  >
                    <RefreshCw className="size-3.5" />
                  </button>
                  {previewHref && (
                    <a
                      href={previewHref}
                      target="_blank"
                      rel="noreferrer"
                      title="在新标签页打开"
                      className="rounded p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
                    >
                      <ExternalLink className="size-3.5" />
                    </a>
                  )}
                </>
              )}
              <Dialog.Close
                aria-label="关闭端口预览"
                className="rounded p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
              >
                <X className="size-4" />
              </Dialog.Close>
            </div>
          </header>

          {/* Detected ports bar (single-row horizontal scroll so it never crushes the preview area) */}
          <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto whitespace-nowrap border-b border-border bg-secondary/30 px-3 py-1.5 text-xs">
            <span className="shrink-0 text-[11px] text-muted-foreground">已探测端口：</span>
            <button
              type="button"
              disabled={loadingPorts}
              onClick={() => void refreshPorts()}
              title="重新探测端口"
              className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-40"
            >
              {loadingPorts ? <LoaderCircle className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}
            </button>
            {ports.length === 0 && !loadingPorts && (
              <span className="text-[11px] text-muted-foreground/70">暂未发现开发服务端口，可在上方手动输入</span>
            )}
            {ports.map((p) => (
              <button
                key={p.port}
                type="button"
                onClick={() => openPort(p.port)}
                className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                  activePort === p.port
                    ? 'border-primary bg-primary/15 text-primary'
                    : 'border-border bg-card text-foreground hover:bg-secondary'
                }`}
              >
                :{p.port}
                {p.process ? ` (${p.process})` : ''}
              </button>
            ))}
          </div>

          {error && (
            <div className="border-b border-destructive/30 bg-destructive/10 px-3 py-1.5 text-xs text-destructive">
              {error}
            </div>
          )}

          <div className="flex min-h-0 flex-1 items-center justify-center bg-secondary/20">
            {previewHref ? (
              <iframe
                key={`${previewHref}:${reloadKey}`}
                src={previewHref}
                title={`端口 ${activePort} 预览`}
                className={
                  viewport === 'mobile'
                    ? 'h-[95%] w-[390px] max-w-full rounded-xl border border-border bg-white shadow-lg'
                    : 'h-full w-full border-0 bg-white'
                }
              />
            ) : (
              <div className="px-6 text-center text-xs text-muted-foreground">
                点击上方探测到的端口，或输入远端机器上开发服务监听的端口号（如 3000、5173、8080）开始预览。
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
