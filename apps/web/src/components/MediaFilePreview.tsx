import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Download, FileVideo, LoaderCircle } from 'lucide-react'
import { useRunnerApi } from '../lib/api'
import { downloadBlob } from '../lib/download'
import { isVideoFile } from '../lib/fileImage'
import ImageFilePreview from './ImageFilePreview'
import { DropdownMenuItem } from './ui/dropdown-menu'

const DOWNLOAD_LABEL = '下载文件'
const DOWNLOAD_FAILED = '下载失败，请重试。'
const DOWNLOAD_ERRORS: Record<number, string> = {
  403: '无法访问执行机上的这个文件。',
  404: '执行机上找不到该文件。',
}

export function FileDownloadLink({
  path,
  className = '',
  inMenu = false,
  children = (
    <>
      <Download aria-hidden="true" className="size-4" />
      {inMenu && DOWNLOAD_LABEL}
    </>
  ),
}: {
  path: string
  className?: string
  inMenu?: boolean
  children?: ReactNode
}) {
  const { href, native } = useRunnerApi().fileDownloadTarget(path)
  if (native) {
    const link = (
      <a href={href} download aria-label={DOWNLOAD_LABEL} title={DOWNLOAD_LABEL} className={className}>
        {children}
      </a>
    )
    return inMenu ? <DropdownMenuItem asChild>{link}</DropdownMenuItem> : link
  }
  const filename = path.split(/[\\/]/).at(-1) || path
  return (
    <MediaDownloadButton key={href} href={href} filename={filename} className={className} inMenu={inMenu}>
      {children}
    </MediaDownloadButton>
  )
}

function MediaDownloadButton({
  href,
  filename,
  className,
  inMenu,
  children,
}: {
  href: string
  filename: string
  className: string
  inMenu: boolean
  children: ReactNode
}) {
  const [downloading, setDownloading] = useState(false)
  const [error, setError] = useState('')

  async function download() {
    setDownloading(true)
    setError('')
    try {
      // A native download link can bypass the service worker that serves runner media.
      const response = await fetch(href)
      if (!response.ok || !response.headers.get('content-disposition')?.startsWith('attachment')) {
        setError(DOWNLOAD_ERRORS[response.status] ?? DOWNLOAD_FAILED)
        return
      }
      downloadBlob(filename, await response.blob())
    } catch {
      setError(DOWNLOAD_FAILED)
    } finally {
      setDownloading(false)
    }
  }

  const button = (
    <button
      type="button"
      aria-label={DOWNLOAD_LABEL}
      title={downloading ? '正在下载…' : DOWNLOAD_LABEL}
      aria-busy={downloading || undefined}
      disabled={downloading}
      className={className}
      onClick={() => void download()}
    >
      {downloading ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin" /> : children}
    </button>
  )
  if (inMenu) {
    return (
      <>
        <DropdownMenuItem asChild disabled={downloading} onSelect={(event) => event.preventDefault()}>
          {button}
        </DropdownMenuItem>
        {error && (
          <p role="alert" className="max-w-48 px-2 py-1 text-xs text-destructive">
            {error}
          </p>
        )}
      </>
    )
  }
  return (
    <span className="relative inline-flex shrink-0">
      {button}
      {error && (
        <span
          role="alert"
          className="absolute top-full right-0 z-10 mt-1 w-max max-w-48 rounded-md border border-border bg-popover px-2 py-1 text-xs text-destructive shadow"
        >
          {error}
        </span>
      )}
    </span>
  )
}

function VideoFilePreview({ path, visible, refresh }: { path: string; visible: boolean; refresh?: boolean }) {
  const { fileVideoUrl } = useRunnerApi()
  const ref = useRef<HTMLVideoElement>(null)
  const [revision, setRevision] = useState(() => (refresh ? Date.now() : undefined))
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!visible) ref.current?.pause()
  }, [visible])
  return (
    <section
      aria-label="视频预览"
      className="relative flex h-full min-h-0 items-center justify-center overflow-hidden bg-black/30 p-3"
    >
      {failed ? (
        <div className="flex max-w-md flex-col items-center gap-3 text-center text-sm text-muted-foreground">
          <FileVideo className="size-9" strokeWidth={1.4} />
          <p role="alert">无法播放此视频。浏览器可能不支持该编码，或文件读取失败。</p>
          <div className="flex flex-wrap justify-center gap-2">
            <button
              type="button"
              className="rounded-lg border px-3 py-2 text-foreground"
              onClick={() => {
                setFailed(false)
                setReady(false)
                setRevision(Date.now())
              }}
            >
              重试
            </button>
            <FileDownloadLink path={path} className="rounded-lg border px-3 py-2 text-foreground">
              下载文件
            </FileDownloadLink>
          </div>
        </div>
      ) : (
        <>
          {!ready && (
            <span
              role="status"
              className="pointer-events-none absolute inset-0 grid place-content-center text-xs text-muted-foreground"
            >
              <LoaderCircle className="mx-auto mb-2 size-5 animate-spin" />
              正在读取视频…
            </span>
          )}
          {/* Native controls expose the browser's playback and seeking support. */}
          {/* biome-ignore lint/a11y/useMediaCaption: Local files may not contain captions; the browser supplies its native track controls. */}
          <video
            ref={ref}
            key={revision}
            controls
            playsInline
            preload={visible ? 'metadata' : 'none'}
            src={fileVideoUrl(path, revision)}
            onLoadedMetadata={() => setReady(true)}
            onError={() => setFailed(true)}
            className="max-h-full w-full max-w-full rounded-md object-contain"
          />
        </>
      )}
    </section>
  )
}

export default function MediaFilePreview({
  path,
  refresh,
  desktop,
  visible = true,
}: {
  path: string
  refresh?: boolean
  desktop?: boolean
  visible?: boolean
}) {
  return isVideoFile(path) ? (
    <VideoFilePreview path={path} refresh={refresh} visible={visible} />
  ) : (
    <ImageFilePreview path={path} refresh={refresh} desktop={desktop} />
  )
}
