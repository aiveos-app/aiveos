import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Download, Square, Video } from 'lucide-react'
import { downloadBlob } from '../lib/download'
import { recordWorkbenchElement } from '../lib/workbenchRecording'
import Sheet, { SheetPresentation } from './Sheet'
import { Button } from './ui/button'

type RecordingView =
  | { kind: 'starting' | 'recording' | 'finishing' }
  | { kind: 'preview'; name: string; clip: Blob }
  | { kind: 'error'; message: string }

const RecordingContext = createContext<{
  busy: boolean
  start: (element: HTMLElement | null, name: string) => Promise<void>
} | null>(null)

export function RecordingButton({
  label,
  name,
  getTarget,
}: {
  label: string
  name: string
  getTarget: () => HTMLElement | null
}) {
  const recording = useContext(RecordingContext)
  if (!recording) return null
  return (
    <Button
      type="button"
      variant="ghost"
      className="h-7 shrink-0 gap-1 rounded-md px-1.5 text-xs text-muted-foreground [&_svg]:size-3.5"
      title={label}
      aria-label={label}
      disabled={recording.busy}
      onClick={() => void recording.start(getTarget(), name)}
    >
      <Video aria-hidden="true" />
      录制
    </Button>
  )
}

function RecordingPreview({ clip, name, onClose }: { clip: Blob; name: string; onClose: () => void }) {
  const [src, setSrc] = useState<string>()
  useEffect(() => {
    const url = URL.createObjectURL(clip)
    setSrc(url)
    return () => URL.revokeObjectURL(url)
  }, [clip])
  const extension = clip.type.startsWith('video/mp4') ? 'mp4' : 'webm'
  const filename = `录制-${name.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80)}-${Date.now()}.${extension}`
  return (
    <Sheet
      title="录制预览"
      closeLabel="关闭"
      onClose={onClose}
      footer={
        <div className="flex justify-end">
          <Button type="button" onClick={() => downloadBlob(filename, clip)}>
            <Download aria-hidden="true" />
            下载视频
          </Button>
        </div>
      }
    >
      <div className="px-4 pb-4">
        <p className="mb-2 truncate text-xs text-muted-foreground" title={name}>
          {name}
        </p>
        {/* biome-ignore lint/a11y/useMediaCaption: Workbench recordings contain video only. */}
        <video src={src} controls playsInline className="max-h-[55dvh] w-full rounded-md bg-black object-contain" />
      </div>
    </Sheet>
  )
}

export function WorkbenchRecordingProvider({ children }: { children: ReactNode }) {
  const active = useRef<AbortController>(null)
  const [view, setView] = useState<RecordingView | null>(null)
  const busy = view?.kind === 'starting' || view?.kind === 'recording' || view?.kind === 'finishing'
  useEffect(
    () => () => {
      const controller = active.current
      active.current = null
      controller?.abort()
    },
    [],
  )

  const start = useCallback(async (element: HTMLElement | null, name: string) => {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setView({ kind: 'starting' })
    try {
      const clip = await recordWorkbenchElement(element, controller.signal, () => setView({ kind: 'recording' }))
      if (active.current === controller) setView({ kind: 'preview', name, clip })
    } catch (error) {
      if (active.current !== controller) return
      const message =
        error instanceof DOMException && error.name === 'NotAllowedError'
          ? '未获得录制权限。请重试并允许共享当前标签页。'
          : error instanceof Error
            ? error.message
            : '录制失败，请重试。'
      setView({ kind: 'error', message })
    } finally {
      if (active.current === controller) active.current = null
    }
  }, [])
  const controls = useMemo(() => ({ busy, start }), [busy, start])
  const close = () => setView(null)

  return (
    <RecordingContext.Provider value={controls}>
      {children}
      {busy && (
        <div className="fixed right-4 bottom-9 z-[60] flex items-center gap-2 rounded-lg border border-border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-lg">
          <span role="status" className="flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-destructive" aria-hidden="true" />
            {view.kind === 'starting'
              ? '请选择当前 AiveOS 标签页'
              : view.kind === 'finishing'
                ? '正在生成视频…'
                : '录制中'}
          </span>
          {view.kind === 'recording' && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setView({ kind: 'finishing' })
                active.current?.abort()
              }}
            >
              <Square aria-hidden="true" />
              停止录制
            </Button>
          )}
        </div>
      )}
      <SheetPresentation centered>
        {view?.kind === 'preview' && <RecordingPreview clip={view.clip} name={view.name} onClose={close} />}
        {view?.kind === 'error' && (
          <Sheet title="无法录制" closeLabel="关闭" onClose={close}>
            <p role="alert" className="px-4 pb-4 text-sm text-muted-foreground">
              {view.message}
            </p>
          </Sheet>
        )}
      </SheetPresentation>
    </RecordingContext.Provider>
  )
}
