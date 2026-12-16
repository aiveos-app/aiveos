import { createContext, useContext, useEffect, useState } from 'react'
import type { MarkdownProps } from './Markdown'
import { parseFileRef } from '../lib/fileLink'
import { isImageFile, isSvgImage } from '../lib/fileImage'
import { useRunnerId } from '../lib/runnerScope'
import { mediaUrl } from '../lib/runtime'
import { useRunnerFileSnapshots } from '../lib/fileSnapshots'

export const ImageScope = createContext<Omit<MarkdownProps, 'text'>>({})
export const InsideLink = createContext(false)

type ImageProps = { src?: string; alt?: string; title?: string }

export default function MarkdownImage({ src, alt, title }: ImageProps) {
  const { cwd } = useContext(ImageScope)
  const runner = useRunnerId()
  if (!src) return <span>{alt}</span>
  const ref = parseFileRef(src.split(/[?#]/, 1)[0], cwd)
  if (!ref || !isImageFile(ref.path)) return <img src={src} alt={alt ?? ''} title={title} />
  return <LocalImage key={JSON.stringify([runner, ref.path])} path={ref.path} alt={alt} title={title} />
}

function LocalImage({ path, alt, title }: ImageProps & { path: string }) {
  const { onOpenFile } = useContext(ImageScope)
  const linked = useContext(InsideLink)
  const runner = useRunnerId()
  const cache = useRunnerFileSnapshots()
  const [revision, setRevision] = useState(0)
  const [failed, setFailed] = useState(false)
  const [svg, setSvg] = useState<string>()
  const name = alt || path.split('/').at(-1) || '图片'
  const open = () => onOpenFile?.({ path, line: null })
  // The raster endpoint excludes SVG. Decode it in an isolated image context like FileBody.
  useEffect(() => {
    if (!isSvgImage(path)) return
    let current = true
    cache
      .readFileSnapshot(path, revision !== 0)
      .then((file) => {
        if (!current) return
        if (file.truncated) setFailed(true)
        else setSvg('data:image/svg+xml,' + encodeURIComponent(file.text))
      })
      .catch(() => {
        if (current) setFailed(true)
      })
    return () => {
      current = false
    }
  }, [cache, path, revision])
  if (failed) {
    if (linked) return <span>{name}（图片加载失败）</span>
    return (
      <span className="inline-flex max-w-full flex-wrap items-center gap-x-3 rounded-xl border border-border px-3 text-sm">
        <span className="break-all text-muted-foreground">{name} · 图片加载失败</span>
        <button
          type="button"
          className="min-h-11"
          onClick={() => {
            setSvg(undefined)
            setRevision(Date.now())
            setFailed(false)
          }}
        >
          重试
        </button>
        {onOpenFile && (
          <button type="button" className="min-h-11" onClick={open}>
            打开文件
          </button>
        )}
      </span>
    )
  }
  const query = new URLSearchParams({ path })
  if (revision) query.set('v', String(revision))
  const url = isSvgImage(path) ? svg : mediaUrl(runner, '/api/files/image?' + query)
  if (!url) return <span className="text-sm text-muted-foreground">正在加载图片…</span>
  const image = (
    <img
      src={url}
      alt={alt ?? ''}
      title={title}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className="inline-block h-auto max-h-[65dvh] max-w-full rounded-lg object-contain"
    />
  )
  if (linked || !onOpenFile) return image
  return (
    <button
      type="button"
      className="inline-block max-w-full cursor-zoom-in rounded-lg align-middle focus-visible:outline-2"
      aria-label={'预览图片 ' + name}
      onClick={open}
    >
      {image}
    </button>
  )
}
