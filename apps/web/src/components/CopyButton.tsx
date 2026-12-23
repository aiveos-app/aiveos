import { useEffect, useRef, useState, type ComponentProps } from 'react'
import { Check, CircleAlert, Copy } from 'lucide-react'
import { copyText } from '../lib/clipboard'

const DEFAULT_BUTTON =
  'inline-flex size-7 items-center justify-center rounded-md text-muted-foreground/70 active:bg-secondary'

/**
 * Copy-to-clipboard button with temporary success or failure feedback.
 *
 * `getText` rather than `text` so a caller that builds the string from the
 * transcript (the per-turn copy) does not rebuild it on every delta frame just
 * to pass it in. An empty result is a no-op, not a rejection.
 */
export default function CopyButton({
  getText,
  label,
  className = DEFAULT_BUTTON,
  iconClassName = 'size-3.5',
  showLabel = false,
  onClick,
  ...props
}: Omit<ComponentProps<'button'>, 'children'> & {
  getText: () => string
  label: string
  className?: string
  iconClassName?: string
  showLabel?: boolean
}) {
  const [result, setResult] = useState<'copied' | 'failed'>()
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const request = useRef(0)

  useEffect(
    () => () => {
      request.current++
      if (timer.current) clearTimeout(timer.current)
    },
    [],
  )

  async function copy(trigger: HTMLButtonElement) {
    const text = getText()
    if (!text) return
    const current = ++request.current
    const copied = await copyText(text, trigger)
    if (current !== request.current) return
    setResult(copied ? 'copied' : 'failed')
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setResult(undefined), 2_000)
  }

  const title = result === 'copied' ? '已复制' : result === 'failed' ? '复制失败，请重试' : label
  const Icon = result === 'copied' ? Check : result === 'failed' ? CircleAlert : Copy
  const feedbackClass = result === 'copied' ? 'text-success' : result === 'failed' ? 'text-destructive' : ''

  return (
    <button
      {...props}
      type="button"
      onClick={(event) => {
        onClick?.(event)
        if (!event.defaultPrevented) void copy(event.currentTarget)
      }}
      title={title}
      aria-label={title}
      className={className}
    >
      <Icon aria-hidden="true" className={`${iconClassName} ${feedbackClass}`} strokeWidth={1.8} />
      {showLabel && <span className={feedbackClass}>{title}</span>}
    </button>
  )
}
