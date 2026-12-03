import type { Usage } from '@aiveos/protocol'
import { formatTokens } from '../lib/format'

export default function SessionUsage({ usage, contextWindow }: { usage: Usage | null; contextWindow?: number }) {
  const window = usage?.contextWindow ?? contextWindow
  if (!usage && !window) return null
  const promptTokens = usage?.promptTokens ?? 0
  const cachedTokens = usage?.cachedTokens ?? 0
  const percent = usage && window ? Math.min(100, Math.round((promptTokens / window) * 100)) : null
  const cachedPercent = promptTokens > 0 ? Math.round((cachedTokens / promptTokens) * 100) : 0
  const used = usage ? formatTokens(promptTokens) : '—'
  const contextSize = window ? `${used} / ${formatTokens(window)}` : used

  return (
    <section aria-label="上下文用量" className="mt-3 border-t border-border pt-2">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <span className="text-muted-foreground">上下文用量</span>
        <span className="flex items-center gap-1.5 font-mono text-[11px] text-foreground tabular-nums">
          {!!window && (
            <span
              aria-hidden="true"
              className={`size-3 shrink-0 rounded-full ${percent !== null && percent >= 80 ? 'text-warning' : 'text-primary'}`}
              style={{
                background: `conic-gradient(currentColor ${percent ?? 0}%, var(--color-border) 0)`,
                maskImage: 'radial-gradient(closest-side, transparent calc(100% - 1.5px), black calc(100% - 1px))',
              }}
            />
          )}
          {percent === null ? contextSize : `${percent}% · ${contextSize}`}
        </span>
      </div>
      {usage && (
        <dl className="mt-1.5 space-y-1 text-[11px]">
          <Row label="缓存命中" value={cachedTokens > 0 ? `${formatTokens(cachedTokens)} · ${cachedPercent}%` : '—'} />
          <Row label="输出" value={formatTokens(usage.outputTokens)} />
          {usage.reasoningOutputTokens > 0 && (
            <Row label="推理输出" value={formatTokens(usage.reasoningOutputTokens)} />
          )}
          {typeof usage.sessionTokens === 'number' && (
            <Row label="会话累计" value={formatTokens(usage.sessionTokens)} />
          )}
        </dl>
      )}
    </section>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-mono tabular-nums">{value}</dd>
    </div>
  )
}
