import { isSvgImage } from '../lib/fileImage'

/** Documents that can also be shown rendered instead of as source. */
export const MARKDOWN_FILE = /\.(md|markdown)$/i
const HTML_FILE = /\.(html|htm)$/i

export function isHtmlFile(path: string): boolean {
  return HTML_FILE.test(path)
}

/** Whether a file has a rendered form to switch to. */
export function isRenderable(path: string): boolean {
  return MARKDOWN_FILE.test(path) || isSvgImage(path) || isHtmlFile(path)
}

/**
 * The source/rendered switch, shared so both places that show a file label it
 * the same way, and neither has to know what "rendered" means for a file type.
 */
export function SourcePreviewToggle({ preview, onChange }: { preview: boolean; onChange: (preview: boolean) => void }) {
  return (
    <div className="flex shrink-0 items-center rounded-lg bg-secondary p-0.5">
      {([false, true] as const).map((mode) => (
        <button
          key={String(mode)}
          type="button"
          aria-pressed={mode === preview}
          onClick={() => onChange(mode)}
          className={`min-h-11 rounded-md px-2 py-1 text-xs transition-colors ${
            mode === preview ? 'bg-raised text-foreground' : 'text-muted-foreground'
          }`}
        >
          {mode ? '预览' : '源码'}
        </button>
      ))}
    </div>
  )
}
