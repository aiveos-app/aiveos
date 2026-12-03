import { useEffect, useState } from 'react'
import { Download, Info, Loader2 } from 'lucide-react'
import { Popover } from 'radix-ui'
import type { ProviderId, Usage } from '@aiveos/protocol'
import { useRunnerApi } from '../lib/api'
import { currentProvider } from '../lib/currentProvider'
import { useRunnerId } from '../lib/runnerScope'
import { getRunnerSnapshot, readRunnerSnapshot } from '../lib/runnerSnapshot'
import SessionUsage from './SessionUsage'

interface SessionInfoProps {
  provider?: ProviderId
  usage: Usage | null
  contextWindow?: number
  onDownload: () => void
  downloading: boolean
}

export default function SessionInfo(props: SessionInfoProps) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label="会话运行信息"
          className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground/60 hover:bg-secondary active:bg-secondary data-[state=open]:text-primary"
        >
          <Info aria-hidden="true" className="size-3.5" strokeWidth={1.7} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label="会话运行信息"
          side="bottom"
          align="end"
          sideOffset={6}
          collisionPadding={12}
          onOpenAutoFocus={(event) => event.preventDefault()}
          className="z-50 w-72 max-w-[calc(100vw-24px)] rounded-xl border border-border bg-popover px-3.5 py-3 shadow-xl outline-none"
        >
          <div className="scroll-y max-h-[calc(var(--radix-popover-content-available-height)-1.5rem)]">
            <SessionInfoDetails {...props} />
          </div>
          <Popover.Arrow className="fill-popover" width={10} height={5} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

export function SessionInfoDetails({ provider, usage, contextWindow, onDownload, downloading }: SessionInfoProps) {
  const api = useRunnerApi()
  const runnerId = useRunnerId()
  const [supplier, setSupplier] = useState<ReturnType<typeof currentProvider>>(null)
  const [loadingProvider, setLoadingProvider] = useState(false)
  useEffect(() => {
    if (provider === 'antigravity') {
      setSupplier({ name: 'Antigravity CLI' })
      setLoadingProvider(false)
      return
    }
    let active = true
    setSupplier(null)
    setLoadingProvider(true)
    void api
      .agentProfiles()
      .then((result) => {
        if (active) setSupplier(currentProvider(provider, result))
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setLoadingProvider(false)
      })
    return () => {
      active = false
    }
  }, [api, provider])
  const [runnerName, setRunnerName] = useState(
    () => getRunnerSnapshot()?.data.find((item) => item.id === runnerId)?.name ?? (runnerId || '本机'),
  )
  useEffect(() => {
    if (!runnerId) return
    let active = true
    void readRunnerSnapshot()
      .then((result) => {
        const runner = result.data.find((item) => item.id === runnerId)
        if (active && runner) setRunnerName(runner.name)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [runnerId])
  const agent =
    provider === 'claude'
      ? 'Claude Code'
      : provider === 'codex'
        ? 'Codex'
        : provider === 'opencode'
          ? 'OpenCode'
          : provider === 'antigravity'
            ? 'Antigravity'
            : (provider ?? '未知')
  return (
    <div className="text-xs leading-relaxed wrap-anywhere">
      <dl className="space-y-2">
        <div className="flex items-start gap-3">
          <dt className="w-12 shrink-0 text-muted-foreground">Runner</dt>
          <dd className="min-w-0 flex-1 text-foreground">
            {runnerName}
            {runnerId && <span className="block font-mono text-[11px] text-muted-foreground">{runnerId}</span>}
          </dd>
        </div>
        <div className="flex items-start gap-3">
          <dt className="w-12 shrink-0 text-muted-foreground">Agent</dt>
          <dd className="min-w-0 flex-1 text-foreground">{agent}</dd>
        </div>
        <div className="flex items-start gap-3">
          <dt className="w-12 shrink-0 text-muted-foreground">Provider</dt>
          <dd className="min-w-0 flex-1 text-foreground" aria-live="polite">
            {loadingProvider ? '读取中…' : (supplier?.name ?? '暂无法获取')}
            {!loadingProvider && supplier?.id && (
              <span className="block font-mono text-[11px] text-muted-foreground">{supplier.id}</span>
            )}
          </dd>
        </div>
      </dl>
      <SessionUsage usage={usage} contextWindow={contextWindow} />
      <div className="mt-3 border-t border-border pt-2">
        <button
          type="button"
          onClick={onDownload}
          disabled={downloading}
          title="下载会话 Markdown"
          aria-label="下载会话 Markdown"
          className="tap flex w-full items-center gap-1.5 rounded-lg text-left text-[11px] text-muted-foreground active:bg-secondary disabled:opacity-50"
        >
          {downloading ? (
            <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
          ) : (
            <Download aria-hidden="true" className="size-3.5" strokeWidth={1.7} />
          )}
          <span>{downloading ? '正在导出…' : '下载会话 Markdown'}</span>
        </button>
      </div>
    </div>
  )
}
