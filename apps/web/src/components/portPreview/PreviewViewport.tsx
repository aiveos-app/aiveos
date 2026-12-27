import type { RefObject } from 'react'
import { LoaderCircle, TriangleAlert } from 'lucide-react'
import { buttonClass, type PreviewPage, type PreviewSize } from './shared'

export function PreviewViewport({
  picker,
  container,
  frame,
  error,
  busy,
  page,
  name,
  lastAddress,
  cwd,
  threadId,
  size,
  compare,
  viewport,
  primaryWidth,
  width,
  scale,
  pixelRatio,
  revision,
  current,
  onRetry,
  onTogglePicker,
  onOpenFeedback,
}: {
  picker: boolean
  container: RefObject<HTMLDivElement | null>
  frame: RefObject<HTMLIFrameElement | null>
  error: string
  busy: boolean
  page?: PreviewPage
  name: string
  lastAddress: string
  cwd?: string
  threadId?: string
  size: PreviewSize
  compare: boolean
  viewport: number
  primaryWidth: number
  width: number
  scale: number
  pixelRatio: number
  revision: number
  current: string
  onRetry: () => void
  onTogglePicker: () => void
  onOpenFeedback: () => void
}) {
  return (
    <div hidden={picker} ref={container} className="relative min-h-0 flex-1 overflow-hidden bg-secondary/30">
      {error ? (
        <div className="mx-auto flex h-full max-w-md flex-col items-center justify-center gap-4 px-5 text-center">
          <TriangleAlert className="size-7 text-muted-foreground" />
          <p role="alert" className="text-pretty break-words text-sm">
            {error}
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            <button type="button" className={buttonClass} onClick={onRetry}>
              重试
            </button>
            <button type="button" className={buttonClass} onClick={onTogglePicker}>
              切换服务
            </button>
          </div>
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer py-3">查看诊断</summary>
            <p>
              {name} · HTTP · {lastAddress.split('/')[0]} · 隔离预览
            </p>
            <p>检查服务监听的回环地址和开发服务器日志。</p>
            {(cwd || threadId) && (
              <button type="button" className={buttonClass + ' mt-2'} onClick={onOpenFeedback}>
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
  )
}
