import { useEffect, useState } from 'react'
import { ArrowLeft, Bot, ExternalLink, LoaderCircle, MessageSquare, Network, Users } from 'lucide-react'
import type { Transcript } from '@aiveos/protocol'
import { useRunnerApi } from '../../../lib/api'
import type { SubagentRun, SubagentStatus, SwarmOverview } from '../../../lib/auxiliary'
import { useWorkbenchStore, useWorkbenchStoreApi } from '../../../lib/workbench'

const STATUS_STYLE: Record<SubagentStatus, { label: string; dot: string; badge: string }> = {
  running: { label: '运行中', dot: 'bg-success motion-safe:animate-pulse', badge: 'text-success bg-success/12' },
  waiting: { label: '待命', dot: 'bg-warning', badge: 'text-warning bg-warning/12' },
  done: { label: '已完成', dot: 'bg-muted-foreground/60', badge: 'text-muted-foreground bg-secondary' },
  failed: { label: '失败', dot: 'bg-destructive', badge: 'text-destructive bg-destructive/12' },
  killed: { label: '已结束', dot: 'bg-muted-foreground/40', badge: 'text-muted-foreground bg-secondary' },
}

function SubagentDetail({ run, runnerId, onBack }: { run: SubagentRun; runnerId?: string; onBack: () => void }) {
  const api = useRunnerApi()
  const workbenchStore = useWorkbenchStoreApi()
  const openChatTab = useWorkbenchStore((s) => s.openChatTab)
  const [transcript, setTranscript] = useState<Transcript | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)

  useEffect(() => {
    setTranscript(null)
    setLoadError(null)
    if (!run.childThreadId) return
    let active = true
    setLoading(true)
    void api
      .session(run.childThreadId, { items: 20 })
      .then((res) => {
        if (active) setTranscript(res)
      })
      .catch((err) => {
        if (active) setLoadError(err instanceof Error ? err.message : '无法读取子代理转写')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [api, run.childThreadId])

  const style = STATUS_STYLE[run.status]
  const transcriptItems = transcript?.turns.flatMap((t) => t.items) ?? []
  const childThreadId = run.childThreadId

  return (
    <section className="space-y-3" aria-label={`子代理详情 · ${run.name}`}>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onBack}
          aria-label="返回子代理列表"
          className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
        >
          <ArrowLeft className="size-3.5" />
        </button>
        <span className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">{run.name}</span>
        <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${style.badge}`}>
          {style.label}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
        <span className="rounded bg-secondary px-1.5 py-0.5">{run.role}</span>
        {run.model && <span className="rounded bg-secondary px-1.5 py-0.5 font-mono">{run.model}</span>}
        {typeof run.toolCount === 'number' && (
          <span className="rounded bg-secondary px-1.5 py-0.5">{run.toolCount} 次调用</span>
        )}
      </div>

      {childThreadId && (
        <button
          type="button"
          onClick={() => {
            const state = workbenchStore.getState()
            const focusedTab = state.tabs.find((tab) => tab.id === state.paneIds[state.focusedPane])
            const opts =
              state.paneIds.length > 1 && focusedTab?.kind !== 'chat'
                ? { targetPane: state.focusedPane }
                : { inSecondary: true }
            openChatTab({ threadId: childThreadId, title: run.name, runnerId }, opts)
          }}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-primary/35 bg-primary/10 px-2.5 py-1.5 text-xs font-medium text-primary hover:bg-primary/18"
        >
          <ExternalLink className="size-3.5" />
          在分屏中打开子代理会话
        </button>
      )}

      {run.prompt && (
        <section className="space-y-1">
          <div className="text-[11px] font-medium text-muted-foreground">任务简报</div>
          <pre className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-border/70 bg-background/60 p-2 font-sans text-[11px] leading-relaxed text-foreground/90">
            {run.prompt}
          </pre>
        </section>
      )}

      {run.messages.length > 0 && (
        <section className="space-y-1">
          <div className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
            <MessageSquare className="size-3" />
            协作消息（{run.messages.length}）
          </div>
          <ul className="space-y-1">
            {run.messages.map((msg) => (
              <li
                key={msg.id}
                className="rounded-md border border-border/60 bg-background/50 px-2 py-1.5 text-[11px] leading-relaxed text-foreground/90"
              >
                {msg.text}
              </li>
            ))}
          </ul>
        </section>
      )}

      {run.childThreadId && (
        <section className="space-y-1">
          <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
            <span>子代理执行记录</span>
            {loading && <LoaderCircle className="size-3 animate-spin" />}
          </div>
          {loadError ? (
            <p className="rounded-md border border-border/60 bg-background/40 px-2 py-1.5 text-[11px] text-muted-foreground">
              暂无独立子会话记录（{loadError}）
            </p>
          ) : transcriptItems.length > 0 ? (
            <ul className="max-h-56 space-y-1 overflow-y-auto">
              {transcriptItems.slice(-8).map((item) => (
                <li
                  key={item.id}
                  className="rounded-md border border-border/60 bg-background/50 px-2 py-1.5 text-[11px] text-foreground/90"
                >
                  {item.kind === 'message' ? (
                    <span className="line-clamp-3 whitespace-pre-wrap">
                      <strong className="mr-1 text-muted-foreground">
                        {item.role === 'user' ? '主代理:' : '回复:'}
                      </strong>
                      {item.text}
                    </span>
                  ) : item.kind === 'command' ? (
                    <span className="block truncate font-mono text-[10px]">$ {item.command}</span>
                  ) : item.kind === 'tool' ? (
                    <span className="block truncate">
                      {item.label ?? item.name}: {item.title}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">{item.kind}</span>
                  )}
                </li>
              ))}
            </ul>
          ) : !loading ? (
            <p className="text-[11px] text-muted-foreground">暂无子会话条目。</p>
          ) : null}
        </section>
      )}

      {run.output && (
        <section className="space-y-1">
          <div className="text-[11px] font-medium text-muted-foreground">返回结果</div>
          <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-border/70 bg-background/60 p-2 font-mono text-[10px] leading-relaxed text-foreground/85">
            {run.output}
          </pre>
        </section>
      )}
    </section>
  )
}

export function AuxiliarySubagentsView({
  subagents,
  swarm,
  runnerId,
}: {
  subagents: SubagentRun[]
  swarm: SwarmOverview | null
  runnerId?: string
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected = selectedId ? subagents.find((s) => s.id === selectedId) : undefined

  if (selected) {
    return <SubagentDetail run={selected} runnerId={runnerId} onBack={() => setSelectedId(null)} />
  }

  return (
    <div className="space-y-4">
      {swarm && (
        <section className="space-y-2" aria-label="Swarm 协作状态">
          <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <Network className="size-3.5 text-primary" strokeWidth={1.6} />
              {swarm.title}
            </span>
            <span className="rounded-full bg-secondary px-1.5 py-0.5 text-[10px] text-foreground">
              {swarm.members.length} 成员
            </span>
          </div>

          {swarm.members.length > 0 && (
            <ul className="space-y-1">
              {swarm.members.map((member) => {
                const st = STATUS_STYLE[member.status]
                return (
                  <li
                    key={member.name}
                    className="rounded-lg border border-border/70 bg-background/50 px-2.5 py-2 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
                        <span className={`size-2 shrink-0 rounded-full ${st.dot}`} />
                        <span className="truncate">{member.name}</span>
                      </span>
                      <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] ${st.badge}`}>{st.label}</span>
                    </div>
                    {(member.model || member.workspace) && (
                      <div className="mt-1 flex flex-wrap gap-1 text-[10px] text-muted-foreground">
                        {member.model && <span className="rounded bg-secondary px-1">{member.model}</span>}
                        {member.workspace && <span className="rounded bg-secondary px-1">ws:{member.workspace}</span>}
                      </div>
                    )}
                    {member.brief && (
                      <p className="mt-1 line-clamp-2 text-[11px] text-muted-foreground">{member.brief}</p>
                    )}
                  </li>
                )
              })}
            </ul>
          )}

          {swarm.timeline.length > 0 && (
            <details className="rounded-lg border border-border/60 bg-background/40 px-2.5 py-1.5 text-[11px]">
              <summary className="cursor-pointer font-medium text-muted-foreground">
                协作动态（{swarm.timeline.length}）
              </summary>
              <ul className="mt-1.5 space-y-1 border-t border-border/50 pt-1.5">
                {swarm.timeline.slice(-8).map((ev) => (
                  <li key={ev.id} className="text-foreground/85">
                    <span className="mr-1 font-mono text-[10px] text-primary">[{ev.action}]</span>
                    {ev.target && <strong className="mr-1 font-medium">{ev.target}</strong>}
                    <span className="text-muted-foreground">{ev.summary}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      )}

      <section className="space-y-2" aria-label="子代理列表">
        <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <Users className="size-3.5 text-primary" strokeWidth={1.6} />
            子代理（Subagents）
          </span>
          <span className="rounded-full bg-secondary px-1.5 py-0.5 text-[10px] text-foreground">
            {subagents.length}
          </span>
        </div>

        {subagents.length === 0 ? (
          <p className="rounded-lg border border-border/60 bg-background/40 px-2.5 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
            当前会话尚未派生子代理。当 Agent 调用 Subagent / Task / Codex 协作代理时，可在此下钻查看进度与输出。
          </p>
        ) : (
          <ul className="space-y-1.5">
            {subagents.map((run) => {
              const st = STATUS_STYLE[run.status]
              return (
                <li key={run.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedId(run.id)}
                    className="flex w-full flex-col gap-1 rounded-lg border border-border/70 bg-background/50 px-2.5 py-2 text-left transition-colors hover:border-primary/40 hover:bg-secondary/70"
                  >
                    <div className="flex w-full items-center gap-1.5">
                      <Bot className="size-3.5 shrink-0 text-primary" />
                      <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{run.name}</span>
                      <span className={`size-2 shrink-0 rounded-full ${st.dot}`} title={st.label} />
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                      <span>{run.role}</span>
                      {run.model && <span className="font-mono">· {run.model}</span>}
                      {typeof run.toolCount === 'number' && <span>· {run.toolCount} 次调用</span>}
                      {run.messages.length > 0 && <span>· {run.messages.length} 条消息</span>}
                    </div>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </div>
  )
}
