import { memo } from 'react'
import type { AgentItem } from '@aiveos/protocol'
import { ArrowRight } from 'lucide-react'
import Markdown from './Markdown'
import DiffView from './DiffView'
import ImageViewer from './ImageViewer'
import CopyButton from './CopyButton'
import PlanCard from './PlanCard'
import ProviderIcon from './ProviderIcon'
import { useRunnerApi } from '../lib/api'
import { formatClock, formatTokens, shortPath } from '../lib/format'
import type { ToolItem } from '../lib/agyToolCards'
import { conversationTargetLabel } from '../lib/conversation'
import { commandStepKind, readGroupSummary, stepStatus } from '../lib/processSteps'
import { Collapsible, Pre, type LinkContext } from './itemCard/Collapsible'
import { ToolItemCard, WebSearchCard } from './itemCard/ToolCards'

export { Collapsible }

const ItemCard = memo(function ItemCard({
  item,
  taskCalls,
  streamText,
  sentAt,
  desktop = false,
  autoCollapse = false,
  cwd,
  onOpenFile,
  onOpenArtifact,
}: {
  item: AgentItem
  taskCalls?: ToolItem[]
  streamText?: string
  /** When this turn's prompt was sent, for the clock under a user bubble. */
  sentAt?: number | null
  desktop?: boolean
  autoCollapse?: boolean
} & LinkContext) {
  const { imageUrl } = useRunnerApi()
  switch (item.kind) {
    case 'message':
      return item.role === 'user' ? (
        // A column with `items-end` rather than a right-justified row: the
        // timestamp and copy action sit under the bubble, on its trailing
        // edge, without stretching the bubble to the full width.
        <div className="my-1 flex min-w-0 flex-col items-end">
          <div
            className={`max-w-[85%] wrap-break-word rounded-2xl rounded-tr-xs border border-white/10 bg-[#22242d] px-4 py-2.5 leading-relaxed whitespace-pre-wrap text-foreground shadow-sm ${desktop ? 'text-sm' : 'text-[15px]'}`}
          >
            {/* Images above the text, matching the order both agents record
                them in — the picture is what the caption is about. */}
            {item.images?.length ? (
              <div className={item.text ? 'mb-2 flex flex-col gap-2' : 'flex flex-col gap-2'}>
                {item.images.map((token) => (
                  <ImageViewer
                    key={token}
                    src={imageUrl(token)}
                    /* Capped by WIDTH for landscape and by viewport height for
                       portrait. A fixed pixel cap is the wrong shape here: the
                       most likely attachment from a phone is a portrait
                       screenshot, and `max-h-64` renders one 1170x2532 at
                       118px wide — a sliver. Landscape and wide shots are
                       width-bound either way, so this only affects the case
                       that needs it. `dvh` rather than `vh` so the collapsing
                       mobile URL bar does not overflow the cap. */
                    className="max-h-[50dvh] w-auto max-w-full rounded-lg border border-white/10 object-contain"
                  />
                ))}
              </div>
            ) : null}
            {item.text}
          </div>
          {(sentAt || item.text) && (
            <div className="mt-1 flex items-center gap-1 pr-0.5">
              {sentAt ? (
                <span className="text-[10px] leading-none text-muted-foreground/70">{formatClock(sentAt)}</span>
              ) : null}
              {/* Nothing to copy for an image-only prompt; the button would be a
                no-op, so it is not drawn. */}
              {item.text ? (
                // No className override: the default is the same button the
                // turn's copy action uses, so the two read as one control even
                // though one sits under a bubble and the other under a turn.
                <CopyButton getText={() => item.text} label="复制消息" />
              ) : null}
            </div>
          )}
        </div>
      ) : (
        <div className="text-foreground">
          <Markdown text={item.text} cwd={cwd} onOpenFile={onOpenFile} />
        </div>
      )

    case 'reasoning': {
      const summaryText = item.summary.join('\n\n')
      const contentText = item.content.join('\n\n')
      const storedText = (summaryText + '\n\n' + contentText).trim()
      // During a live turn the started item is intentionally empty. Put the
      // delta buffer inside this card so expanding it never shows “无输出”.
      const totalText = streamText?.trim() || storedText
      const sectionCount = streamText?.trim() ? 1 : item.summary.length + item.content.length
      // Historical turns created without reasoning summaries cannot be
      // reconstructed. Omit their empty placeholder instead of showing a
      // permanently stuck “思考中” card.
      if (!totalText) return null
      return (
        <Collapsible
          title={autoCollapse && streamText !== undefined ? '思考中' : '思考过程'}
          subtitle={`${sectionCount} 段 · ${totalText.length} 字`}
          desktop={desktop}
          autoCollapse={autoCollapse}
          status={autoCollapse ? (streamText !== undefined ? 'running' : 'done') : undefined}
        >
          <Pre text={totalText} />
        </Collapsible>
      )
    }

    case 'command': {
      const status = autoCollapse ? (stepStatus(item) ?? item.status) : item.status
      const kind = autoCollapse ? commandStepKind(item) : 'command'
      const result =
        item.exitCode != null && status !== 'running'
          ? `${autoCollapse ? 'Exit' : 'exit'} ${item.exitCode}`
          : { running: '执行中', done: '已完成', failed: '执行失败', declined: '已取消' }[status]
      const duration = item.durationMs != null ? ` · ${(item.durationMs / 1000).toFixed(1)}s` : ''
      return (
        <Collapsible
          title={
            kind === 'read'
              ? status === 'done'
                ? readGroupSummary([item])
                : '读取文件'
              : kind === 'search'
                ? '代码检索'
                : '命令'
          }
          desktop={desktop}
          autoCollapse={autoCollapse}
          monospace
          meta={`${result}${duration}`}
          subtitle={item.command || item.cwd || undefined}
          status={status}
        >
          {item.cwd && (
            <div className="wrap-anywhere border-b border-border px-3.5 py-2.5 font-mono text-xs leading-relaxed text-muted-foreground">
              {item.cwd}
            </div>
          )}
          {item.command && (
            <pre className="wrap-anywhere border-b border-border px-3.5 py-2.5 font-mono text-[12px] leading-relaxed whitespace-pre-wrap">
              {item.command}
            </pre>
          )}
          <Pre text={autoCollapse && streamText !== undefined ? streamText : item.output} />
        </Collapsible>
      )
    }

    case 'fileChange': {
      const paths = item.changes.map((change) => (item.label ? shortPath(change.path) : change.path))
      return (
        <Collapsible
          title={item.label ?? '修改'}
          desktop={desktop}
          autoCollapse={autoCollapse}
          monospace
          meta={`${paths.length} 个文件`}
          subtitle={paths.join(', ')}
          status={item.status}
        >
          <DiffView changes={item.changes} onOpenFile={onOpenFile} />
        </Collapsible>
      )
    }

    case 'mcpTool':
      return (
        <Collapsible
          title="MCP"
          subtitle={`${item.server} · ${item.tool}`}
          status={autoCollapse ? stepStatus(item) : item.status}
          desktop={desktop}
          autoCollapse={autoCollapse}
        >
          <Pre text={JSON.stringify({ arguments: item.args, result: item.result, error: item.error }, null, 2)} />
        </Collapsible>
      )

    case 'webSearch':
      return <WebSearchCard item={item} desktop={desktop} autoCollapse={autoCollapse} />

    case 'plan':
      return (
        <PlanCard
          text={item.text}
          cwd={cwd}
          onOpenFile={onOpenFile}
          onReview={onOpenArtifact ? () => onOpenArtifact({ id: 'plan:session', title: '执行计划' }) : undefined}
        />
      )

    // One line, not a card with a chevron: there is nothing behind it to open —
    // Codex sends no detail at all and Claude sends two numbers. What matters
    // is that the user can SEE that the conversation was summarized, because
    // everything before it is no longer in the agent's context.
    case 'agentSwitch':
      return (
        <div className="flex flex-wrap items-center justify-center gap-1.5 border-y border-border/70 py-2 text-xs text-muted-foreground">
          <ProviderIcon provider={item.from.provider} className="size-3.5" />
          <span>{conversationTargetLabel(item.from)}</span>
          <ArrowRight aria-label="切换到" className="size-3" />
          <ProviderIcon provider={item.to.provider} className="size-3.5" />
          <span className="font-medium text-foreground">{conversationTargetLabel(item.to)}</span>
        </div>
      )

    case 'compaction': {
      const detail = [
        item.trigger === 'manual' ? '手动' : item.trigger === 'auto' ? '自动' : null,
        item.preTokens !== undefined
          ? item.postTokens !== undefined
            ? `${formatTokens(item.preTokens)} → ${formatTokens(item.postTokens)}`
            : `${formatTokens(item.preTokens)}`
          : null,
      ]
        .filter(Boolean)
        .join(' · ')
      return (
        <div className="flex items-center gap-2.5">
          <span className="h-px flex-1 bg-border" />
          <span className="shrink-0 text-[11px] text-muted-foreground">上下文已压缩{detail && `（${detail}）`}</span>
          <span className="h-px flex-1 bg-border" />
        </div>
      )
    }

    // An image the AGENT produced (`imageView`), which arrives with its own URL
    // rather than a store token — see `ImageViewer` for why the two are not
    // unified.
    case 'image':
      return <ImageViewer src={item.url} className="max-w-full rounded-lg" />

    case 'retry':
      return (
        <details className="rounded-lg border border-warning/40 bg-warning/5 px-3 py-2 text-[13px] text-muted-foreground">
          <summary className="cursor-pointer text-warning">自动重试记录（{item.attempts.length} 次）</summary>
          <ol className="mt-2 space-y-2">
            {item.attempts.map((attempt, i) => (
              <li key={i} className="break-words whitespace-pre-wrap">
                <div>
                  第 {attempt.attempt ?? i + 1} 次{attempt.maxRetries ? ` / 最多 ${attempt.maxRetries} 次` : ''}
                  {typeof attempt.delayMs === 'number' ? ` · 等待 ${Math.ceil(attempt.delayMs / 1000)} 秒` : ''}
                  {attempt.at ? ` · ${new Date(attempt.at).toLocaleTimeString()}` : ''}
                </div>
                <div>{attempt.message}</div>
              </li>
            ))}
          </ol>
        </details>
      )

    case 'error':
      if (autoCollapse) {
        return (
          <Collapsible title="执行出错" status="failed" desktop={desktop} autoCollapse>
            <Pre text={item.message} />
          </Collapsible>
        )
      }
      return (
        <div
          role="alert"
          className="break-words whitespace-pre-wrap rounded-lg border border-destructive/60 bg-destructive/15 px-3 py-2 text-[13px] text-destructive"
        >
          <div className="font-medium">执行出错</div>
          <div>{item.message}</div>
        </div>
      )

    // Generic fallback for tools with no dedicated card. Without this case the
    // item falls to `default: return null` and the card silently vanishes —
    // the turn looks stalled with nothing to explain why.
    case 'tool':
      return (
        <ToolItemCard
          item={item}
          taskCalls={taskCalls}
          desktop={desktop}
          autoCollapse={autoCollapse}
          cwd={cwd}
          onOpenFile={onOpenFile}
          onOpenArtifact={onOpenArtifact}
        />
      )

    default:
      return null
  }
})

export default ItemCard
