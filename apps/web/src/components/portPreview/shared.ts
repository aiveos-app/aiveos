import type { PreviewSource } from '../../lib/preview'
import type { usePreviewServices } from '../../lib/previewServices'

export const toolClass =
  'inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary hover:text-foreground aria-pressed:bg-secondary aria-pressed:text-foreground disabled:opacity-35 md:size-8'

export const buttonClass =
  'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-border px-3 text-sm hover:enabled:bg-secondary md:min-h-8 md:text-xs'

export type PreviewPaneProps = PreviewSource & {
  onAddress?: (value: string) => void
  target?: string
  onClose?: () => void
}

export type PreviewPage = {
  mount: string
  port: number
  address: string
  start: string
}

export type PreviewSize = 0 | 390 | 768 | 'compare'

export type PreviewServiceEntry = ReturnType<typeof usePreviewServices>['list'][number]

export const COMMON_DEV_PORTS = [3000, 3001, 4173, 5173, 5174, 8000, 8080, 8081, 4200, 4321]
