import { useCallback, useEffect, useState } from 'react'
import { Clock, Cpu, FileText, LoaderCircle, RefreshCw, Square, Terminal } from 'lucide-react'
import type { BackgroundTerminalInfo } from '@aiveos/protocol'
import { useRunnerApi } from '../../../lib/api'
import type { SessionBackgroundTask } from '../../../lib/auxiliary'
import { useWorkbenchStore } from '../../../lib/workbench'

function formatMemory(rssKb?: number | null): string | null {
  if (typeof rssKb !== 'number' || rssKb <= 0) return null
  if (rssKb >= 1024) return `${(rssKb / 1024).toFixed(1)} MB`
  return `${rssKb} KB`
}

export function AuxiliaryTasksView({
  threadId,
  runnerId,
  tasks,
}: {
  threadId?: string
  runnerId?: string
  tasks: SessionBackgroundTask[]
}) {
  const api = useRunnerApi()
  const openFileTab = useWorkbenchStore((s) => s.openFileTab)
  const [terminals, setTerminals] = useState<BackgroundTerminalInfo[]>([])
  const [terminalsSupported, setTerminalsSupported] = useState(false)
  const [loading, setLoading] = useState(false)
  const [killingId, setKillingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refreshTerminals = useCallback(
    async (signal?: AbortSignal) => {
      if (!threadId) {
        setTerminals([])
        setTerminalsSupported(false)
        return
      }
      setLoading(true)
      setError(null)
      try {
        const res = await api.sessionBackgroundTerminals(threadId, signal)
        if (!signal?.aborted) {
          setTerminalsSupported(res.supported)
          setTerminals(res.data)
        }
      } catch (err) {
        if (!signal?.aborted) {
          setTerminals([])
          setError(err instanceof Error ? err.message : '读取后台终端失败')
        }
      } finally {
        if (!signal?.aborted) setLoading(false)
      }
    },
    [api, threadId],
  )

  useEffect(() => {
    const controller = new AbortController()
    void refreshTerminals(controller.signal)
    return () => controller.abort()
  }, [refreshTerminals])

  const killTerminal = async (processId: string) => {
    if (!threadId || killingId) return
    setKillingId(processId)
    setError(null)
    try {
      const res = await api.terminateBackgroundTerminal(threadId, processId)
      if (res.terminated) {
        setTerminals((prev) => prev.filter((item) => item.processId !== processId))
      } else {
        void refreshTerminals()
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '终止进程失败')
    } finally {
      setKillingId(null)
    }
  }

  const runningTasks = tasks.filter((t) => t.kind !== 'schedule')
  const schedules = tasks.filter((t) => t.kind === 'schedule')

  return (
    <div className="space-y-4">
      {/* Live Background Terminals */}
      <section className="space-y-2" aria-label="后台终端进程">
        <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <Terminal className="size-3.5 text-primary" strokeWidth={1.6} />
            后台终端进程
          </span>
          <div className="flex items-center gap-1">
            <span className="rounded-full bg-secondary px-1.5 py-0.5 text-[10px] text-foreground">
              {terminals.length}
            </span>
            {threadId && (
              <button
                type="button"
                aria-label="刷新后台终端"
                title="刷新"
                disabled={loading}
                onClick={() => void refreshTerminals()}
                className="rounded p-0.5 text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-50"
              >
                <RefreshCw className={`size-3 ${loading ? 'animate-spin' : ''}`} />
              </button>
            )}
          </div>
        </div>

        {error && (
          <p role="alert" className="rounded-md bg-destructive/10 px-2 py-1.5 text-[11px] text-destructive">
            {error}
          </p>
        )}

        {terminals.length === 0 ? (
          <p className="rounded-lg border border-border/60 bg-background/40 px-2.5 py-2 text-[11px] text-muted-foreground">
            {loading
              ? '正在读取后台终端…'
              : terminalsSupported
                ? '当前会话没有运行中的后台终端进程。'
                : '暂无可监控的后台终端进程。'}
          </p>
        ) : (
          <ul className="space-y-1.5">
            {terminals.map((term) => {
              const mem = formatMemory(term.rssKb)
              return (
                <li
                  key={term.processId}
                  className="rounded-lg border border-border/70 bg-background/50 px-2.5 py-2 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="min-w-0 flex-1 break-all font-mono text-[11px] text-foreground">
                      {term.command || term.processId}
                    </span>
                    <button
                      type="button"
                      aria-label={`终止后台终端 ${term.processId}`}
                      title="终止进程"
                      disabled={killingId === term.processId}
                      onClick={() => void killTerminal(term.processId)}
                      className="inline-flex shrink-0 items-center gap-1 rounded border border-destructive/35 bg-destructive/10 px-1.5 py-0.5 text-[10px] font-medium text-destructive hover:bg-destructive/20 disabled:opacity-50"
                    >
                      {killingId === term.processId ? (
                        <LoaderCircle className="size-2.5 animate-spin" />
                      ) : (
                        <Square className="size-2.5 fill-current" />
                      )}
                      终止
                    </button>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px] text-muted-foreground">
                    {term.osPid != null && <span className="font-mono">PID {term.osPid}</span>}
                    {typeof term.cpuPercent === 'number' && (
                      <span className="inline-flex items-center gap-0.5">
                        <Cpu className="size-2.5" />
                        {term.cpuPercent.toFixed(1)}%
                      </span>
                    )}
                    {mem && <span>{mem}</span>}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {/* Session Background Tasks */}
      <section className="space-y-2" aria-label="后台任务">
        <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <Cpu className="size-3.5 text-success" strokeWidth={1.6} />
            后台任务
          </span>
          <span className="rounded-full bg-secondary px-1.5 py-0.5 text-[10px] text-foreground">
            {runningTasks.length}
          </span>
        </div>

        {runningTasks.length === 0 ? (
          <p className="rounded-lg border border-border/60 bg-background/40 px-2.5 py-2 text-[11px] text-muted-foreground">
            当前会话没有后台任务记录。
          </p>
        ) : (
          <ul className="space-y-1.5">
            {runningTasks.map((task) => (
              <li key={task.id} className="rounded-lg border border-border/70 bg-background/50 px-2.5 py-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 flex-1 truncate font-medium text-foreground">{task.title}</span>
                  <span
                    className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] ${
                      task.status === 'running'
                        ? 'bg-success/12 text-success'
                        : task.status === 'failed'
                          ? 'bg-destructive/12 text-destructive'
                          : 'bg-secondary text-muted-foreground'
                    }`}
                  >
                    {task.status === 'running'
                      ? '运行中'
                      : task.status === 'done'
                        ? '已完成'
                        : task.status === 'failed'
                          ? '失败'
                          : '已终止'}
                  </span>
                </div>
                {task.detail && <div className="mt-0.5 truncate text-[10px] text-muted-foreground">{task.detail}</div>}
                {task.logPath && (
                  <button
                    type="button"
                    onClick={() => {
                      if (task.logPath) openFileTab({ path: task.logPath, runnerId }, { inSecondary: true })
                    }}
                    className="mt-1.5 inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
                  >
                    <FileText className="size-3" />
                    打开任务日志
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Scheduled / Cron Tasks */}
      {schedules.length > 0 && (
        <section className="space-y-2" aria-label="定时调度">
          <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <Clock className="size-3.5 text-warning" strokeWidth={1.6} />
              定时与轮询任务
            </span>
            <span className="rounded-full bg-secondary px-1.5 py-0.5 text-[10px] text-foreground">
              {schedules.length}
            </span>
          </div>
          <ul className="space-y-1.5">
            {schedules.map((item) => (
              <li key={item.id} className="rounded-lg border border-border/70 bg-background/50 px-2.5 py-2 text-xs">
                <div className="truncate font-medium text-foreground">{item.title}</div>
                {item.cron && <div className="mt-0.5 font-mono text-[10px] text-primary">{item.cron}</div>}
                {item.detail && <div className="mt-0.5 text-[10px] text-muted-foreground">{item.detail}</div>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
