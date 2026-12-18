import { useState, useRef, useEffect, type PointerEvent } from 'react'
import { Dialog } from 'radix-ui'
import { X, Camera, ImagePlus, Scan } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { useRunnerApi } from '../lib/api'
import { useRunnerId } from '../lib/runnerScope'
import { useWorkbenchStoreApi } from '../lib/workbench'
import { requestComposerInsert } from '../lib/composerBridge'
import { prepareImage, type PreparedImage } from '../lib/image'
import { canCapture, capturePreview, markScreenshot, feedbackLocation, type Box } from '../lib/previewFeedback'
import type { PreviewSource } from '../lib/preview'

type Props = PreviewSource & {
  frame: HTMLIFrameElement | null
  address: string
  width: number
  height: number
  issue?: string
  close: () => void
  onReturn?: () => void
}
const button =
  'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-border px-2 text-xs hover:bg-secondary disabled:opacity-50 md:min-h-9'
function Selection({ box, change, end }: { box?: Box; change: (b?: Box) => void; end?: () => void }) {
  const start = useRef<{ x: number; y: number } | null>(null)
  function point(e: PointerEvent<HTMLDivElement>) {
    const bounds = e.currentTarget.getBoundingClientRect()
    const clamp = (n: number) => Math.min(1, Math.max(n, 0))
    return { x: clamp((e.clientX - bounds.left) / bounds.width), y: clamp((e.clientY - bounds.top) / bounds.height) }
  }
  return (
    <div
      data-testid="mark-preview"
      className="absolute inset-0 cursor-crosshair touch-none select-none outline-1 -outline-offset-1 outline-rose-500"
      onPointerDown={(e) => {
        if (!e.isPrimary) return
        e.currentTarget.setPointerCapture(e.pointerId)
        start.current = point(e)
        change()
      }}
      onPointerMove={(e) => {
        const a = start.current
        if (!e.isPrimary || !a) return
        const b = point(e)
        change({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) })
      }}
      onPointerCancel={() => {
        start.current = null
        change()
      }}
      onPointerUp={(e) => {
        if (!e.isPrimary) return
        start.current = null
        if (!box || box.w < 0.01 || box.h < 0.01) change()
        else end?.()
      }}
    >
      {box && (
        <div
          className="pointer-events-none absolute border-2 border-rose-600 bg-rose-500/10"
          style={{
            left: box.x * 100 + '%',
            top: box.y * 100 + '%',
            width: box.w * 100 + '%',
            height: box.h * 100 + '%',
          }}
        />
      )}
    </div>
  )
}

export default function PreviewFeedback({
  frame,
  address,
  width,
  height,
  issue,
  cwd,
  threadId,
  mobile,
  close,
  onReturn,
}: Props) {
  const api = useRunnerApi(),
    runnerId = useRunnerId(),
    store = useWorkbenchStoreApi(),
    navigate = useNavigate()
  const [text, setText] = useState(''),
    [target, setTarget] = useState(threadId ?? '')
  const [sessions, setSessions] = useState<{ id: string; title: string }[]>([])
  const [image, setImage] = useState<PreparedImage>(),
    [box, setBox] = useState<Box>()
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [capturing, setCapturing] = useState(false)
  const [mark, setMark] = useState<DOMRect>()
  const file = useRef<HTMLInputElement>(null)
  const location = feedbackLocation(address)
  useEffect(() => {
    if (threadId || !cwd) return
    const controller = new AbortController()
    void api.sessions({ cwd, limit: 100 }, controller.signal).then(
      ({ data }) => {
        if (controller.signal.aborted) return
        const matching = data.filter((s) => s.cwd === cwd)
        setSessions(matching)
        if (matching.length === 1) setTarget(matching[0].id)
        if (!matching.length) setError('该目录暂无会话，请先在项目中新建会话。')
      },
      () => {
        if (!controller.signal.aborted) setError('无法读取该目录的会话，请检查连接。')
      },
    )
    return () => controller.abort()
  }, [threadId, api, cwd])
  const load = async (upload?: File) => {
    if (!upload && !frame) return
    setError('')
    setBusy(true)
    try {
      if (!upload) setCapturing(true)
      const shot = upload ? await prepareImage(upload) : await capturePreview(frame!)
      setImage(shot)
      setBox(undefined)
    } catch {
      setError(upload ? '无法读取图片，请选择有效的截图。' : '未截取预览。请选当前标签页，或上传系统截图。')
    } finally {
      setBusy(false)
      setCapturing(false)
    }
  }
  const percent = (n: number) => Math.round(n * 100) + '%'
  const region = box
    ? (image ? '截图' : '可视区') +
      '左上角 (' +
      percent(box.x) +
      ', ' +
      percent(box.y) +
      ')，宽 ' +
      percent(box.w) +
      '，高 ' +
      percent(box.h)
    : ''
  const size = width && height ? Math.round(width) + ' × ' + Math.round(height) + ' CSS px' : ''
  const apply = async () => {
    if (!target || busy || !text.trim()) return
    setBusy(true)
    try {
      const attachment = image ? await markScreenshot(image, box) : undefined
      const inserted = requestComposerInsert({
        runnerId,
        threadId: target,
        send: false,
        images: attachment ? [attachment] : undefined,
        text: ['请根据以下应用预览反馈继续修改。', location, size, issue, region, text.trim()]
          .filter(Boolean)
          .join('\n'),
      })
      close()
      if (mobile) {
        onReturn?.()
        if (!threadId) navigate('/chat/' + encodeURIComponent(target))
      } else if (!inserted)
        store
          .getState()
          .openChatTab({ runnerId, threadId: target, cwd, title: sessions.find((s) => s.id === target)?.title })
    } catch (e) {
      setError(e instanceof Error ? e.message : '无法准备反馈，请重试。')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) {
          if (mark) setMark(undefined)
          else close()
        }
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={capturing || mark ? 'fixed inset-0 z-50' : 'fixed inset-0 z-50 bg-black/35'} />
        <Dialog.Content
          aria-describedby={undefined}
          className={
            'fixed z-50 ' +
            (capturing
              ? 'invisible '
              : mark
                ? 'inset-0 '
                : 'bottom-0 left-1/2 max-h-[90dvh] w-full max-w-lg -translate-x-1/2 space-y-3 overflow-y-auto rounded-t-2xl border border-border bg-card p-4 text-foreground shadow-xl safe-bottom md:bottom-auto md:top-1/2 md:-translate-y-1/2 md:rounded-xl')
          }
        >
          {mark ? (
            <>
              <Dialog.Title className="sr-only">框选问题区域</Dialog.Title>
              <div
                className="absolute"
                style={{ top: mark.top, left: mark.left, width: mark.width, height: mark.height }}
              >
                <Selection box={box} change={setBox} end={() => setMark(undefined)} />
              </div>
              <button
                type="button"
                className={button + ' absolute bottom-4 right-4 bg-card shadow'}
                onClick={() => setMark(undefined)}
              >
                取消框选
              </button>
            </>
          ) : (
            <>
              <div className="flex items-center justify-between">
                <Dialog.Title className="text-base font-semibold">反馈给 Agent</Dialog.Title>
                <Dialog.Close
                  disabled={busy}
                  aria-label="取消反馈"
                  className="grid size-11 place-items-center rounded-lg hover:bg-secondary"
                >
                  <X className="size-4" />
                </Dialog.Close>
              </div>
              <p className="break-all text-xs text-muted-foreground">
                {[location, size, issue].filter(Boolean).join(' · ')}
              </p>
              {!threadId && (
                <select
                  aria-label="反馈会话"
                  className="min-h-11 w-full rounded-lg border border-border bg-background px-2 text-sm"
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                >
                  <option value="">选择本项目的会话</option>
                  {sessions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title || s.id}
                    </option>
                  ))}
                </select>
              )}
              {image && (
                <div className="relative mx-auto w-fit max-w-full">
                  <img
                    draggable={false}
                    src={image.dataUrl}
                    alt="待添加的截图"
                    className="block max-h-[32dvh] max-w-full"
                  />
                  <Selection box={box} change={setBox} />
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                {frame && canCapture() && (
                  <button type="button" className={button} disabled={busy} onClick={() => void load()}>
                    <Camera className="size-4" />
                    截取预览
                  </button>
                )}
                <input
                  type="file"
                  aria-label="选择截图"
                  ref={file}
                  hidden
                  accept="image/*"
                  onChange={(e) => {
                    const upload = e.currentTarget.files?.[0]
                    e.currentTarget.value = ''
                    if (upload) void load(upload)
                  }}
                />
                <button type="button" className={button} disabled={busy} onClick={() => file.current?.click()}>
                  <ImagePlus className="size-4" />
                  上传截图
                </button>
                {!image && frame && (
                  <button
                    type="button"
                    className={button}
                    onClick={() => {
                      const rect = frame.getBoundingClientRect()
                      const bounds = frame.parentElement?.getBoundingClientRect() ?? rect
                      setMark(
                        new DOMRect(
                          rect.left,
                          rect.top,
                          Math.min(rect.width, bounds.width),
                          Math.min(rect.height, bounds.height),
                        ),
                      )
                    }}
                  >
                    <Scan className="size-4" />
                    框选页面
                  </button>
                )}
                {image && (
                  <button
                    type="button"
                    className={button}
                    onClick={() => {
                      setImage(undefined)
                      setBox(undefined)
                    }}
                  >
                    移除截图
                  </button>
                )}
                {box && (
                  <button type="button" className={button} onClick={() => setBox(undefined)}>
                    清除标记
                  </button>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                {region ||
                  (image
                    ? '在截图上拖动标记问题。添加前请确认图片中没有敏感信息。'
                    : frame && canCapture()
                      ? '截图时请选择当前标签页。也可以直接框选页面，仅附带位置。'
                      : '可上传系统截图，在图片上拖动标记问题。')}
              </p>
              <textarea
                aria-label="问题描述"
                placeholder="哪里不符合预期？希望如何修改？"
                rows={3}
                className="w-full resize-y rounded-lg border border-border bg-background p-2 text-base md:text-sm"
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
              <button
                type="button"
                disabled={busy || !target || !text.trim()}
                onClick={() => void apply()}
                className="min-h-11 w-full rounded-lg bg-primary text-sm font-medium text-primary-foreground disabled:opacity-50"
              >
                加入会话草稿
              </button>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
