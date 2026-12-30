import { useEffect, useMemo, useState } from 'react'
import { useStore } from 'zustand'
import {
  memoTargetKey,
  type MemoItem,
  type MemoTarget,
  type MemoTargetSnapshot,
  type MemoTargetType,
  type RunnerInfo,
  type SessionSummary,
} from '@aiveos/protocol'
import { Check } from 'lucide-react'
import { getRunnerApi } from '../../lib/api'
import { groupSessionsByWorkspace, sessionBaseDir } from '../../lib/desktopSessions'
import { formatMemoError, useMemoStore } from '../../lib/memos'
import { getRunnerWorkspaceStore } from '../../lib/workspace'
import { MEMO_TARGET_META, MemoTargetOption } from '../memos/memoUiUtils'
import Sheet from '../Sheet'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'

export interface FocusMemoContext extends MemoTargetSnapshot {
  runnerId: string
  sessionId?: string
}

export type ListTarget = { target: MemoTarget; snapshot?: MemoTargetSnapshot }

function contextTarget(type: MemoTargetType, runnerId: string, context: FocusMemoContext): ListTarget | undefined {
  if (type === 'global') return { target: { type } }
  if (type === 'runner') return { target: { type, runnerId } }
  if (runnerId !== context.runnerId) return
  const { sessionId, sessionTitle, projectPath } = context
  const projectName = context.projectName || sessionBaseDir(projectPath)
  if (type === 'session' && sessionId) {
    return { target: { type, runnerId, sessionId }, snapshot: { sessionTitle, projectPath, projectName } }
  }
  if (type === 'project' && projectPath) {
    return { target: { type, runnerId, projectPath }, snapshot: { projectPath, projectName } }
  }
}

export function DesktopMemoCreateSheet({
  initialType,
  initialTarget,
  focus,
  runnerFilter,
  runners,
  onCreated,
  onClose,
}: {
  initialType: MemoTargetType
  initialTarget?: ListTarget
  focus: FocusMemoContext
  runnerFilter: string
  runners?: RunnerInfo[]
  onCreated: (memo: MemoItem) => void
  onClose: () => void
}) {
  const createMemo = useMemoStore((s) => s.createMemo)
  // Freeze the originating tab or context-menu target while the dialog is open.
  const [context] = useState<FocusMemoContext>(() => {
    const target = initialTarget?.target
    if (!target || target.type === 'global') return focus
    return {
      ...initialTarget.snapshot,
      runnerId: target.runnerId,
      sessionId: target.type === 'session' ? target.sessionId : undefined,
      projectPath: target.type === 'project' ? target.projectPath : initialTarget.snapshot?.projectPath,
    }
  })
  const [type, setType] = useState(initialType)
  const [runnerId, setRunnerId] = useState(runnerFilter || context.runnerId)
  const [choice, setChoice] = useState(() => contextTarget(initialType, runnerId, context))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const machines =
    runners ?? (focus.runnerId ? [{ id: focus.runnerId, name: focus.runnerName || '本机', online: true }] : [])
  const machine = machines.find((item) => item.id === runnerId)
  const available = type === 'global' || Boolean(machine)

  function changeScope(nextType: MemoTargetType, nextRunner: string) {
    if (nextType === type && nextRunner === runnerId) return
    setType(nextType)
    setRunnerId(nextRunner)
    setChoice(contextTarget(nextType, nextRunner, context))
    setError('')
  }

  async function submit() {
    if (!choice || !available || saving) return
    setSaving(true)
    setError('')
    try {
      const created = await createMemo({
        target: choice.target,
        targetSnapshot: type === 'global' ? undefined : { ...choice.snapshot, runnerName: machine?.name },
        content: '',
      })
      onCreated(created)
    } catch (err) {
      setError(formatMemoError(err, '创建备忘录失败'))
      setSaving(false)
    }
  }

  return (
    <Sheet title="新建备忘录" onClose={onClose} dismissable={!saving} centeredMaxWidth="max-w-md">
      <fieldset disabled={saving} className="min-w-0 space-y-4 px-4 pt-1 pb-4">
        <fieldset aria-label="关联到" className="flex flex-wrap gap-2">
          {(['session', 'project', 'runner', 'global'] as const).map((id) => (
            <MemoTargetOption key={id} type={id} selected={type === id} onSelect={() => changeScope(id, runnerId)} />
          ))}
        </fieldset>
        {type === 'global' ? (
          <p className="text-xs text-muted-foreground">全局备忘录不关联具体机器、项目或会话。</p>
        ) : (
          <div className="flex items-center gap-3">
            <span className="text-xs text-muted-foreground">机器</span>
            <Select
              value={machine?.id ?? ''}
              onValueChange={(id) => changeScope(type, id)}
              disabled={saving || !machines.length}
            >
              <SelectTrigger
                size="sm"
                aria-label="关联机器"
                className="min-w-0 flex-1 text-xs *:data-[slot=select-value]:min-w-0"
              >
                <SelectValue placeholder={machines.length ? '请选择机器' : '暂无可关联的机器'} />
              </SelectTrigger>
              <SelectContent position="popper" align="start" className="w-[var(--radix-select-trigger-width)]">
                {machines.map((item) => (
                  <SelectItem
                    key={item.id}
                    value={item.id}
                    textValue={item.name || item.id}
                    className="text-xs *:[span]:last:min-w-0"
                  >
                    <span
                      aria-hidden="true"
                      className={`size-1.5 shrink-0 rounded-full ${item.online ? 'bg-success' : 'bg-muted-foreground'}`}
                    />
                    <span className="truncate" title={item.name || item.id}>
                      {item.name || item.id}
                    </span>
                    {!item.online && <span className="shrink-0 text-muted-foreground">离线</span>}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        {machine && (type === 'session' || type === 'project') && (
          <MemoTargetList
            key={`${type}:${runnerId}`}
            type={type}
            runnerId={runnerId}
            online={machine.online}
            context={context}
            choice={choice}
            onChoose={setChoice}
          />
        )}
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end">
          <Button
            type="button"
            size="sm"
            className="text-xs"
            disabled={!choice || !available}
            onClick={() => void submit()}
          >
            {saving ? '创建中…' : '创建并编辑'}
          </Button>
        </div>
      </fieldset>
    </Sheet>
  )
}

function MemoTargetList({
  type,
  runnerId,
  online,
  context,
  choice,
  onChoose,
}: {
  type: 'session' | 'project'
  runnerId: string
  online: boolean
  context: FocusMemoContext
  choice?: ListTarget
  onChoose: (item?: ListTarget) => void
}) {
  const workspace = getRunnerWorkspaceStore(runnerId)
  const projects = useStore(workspace, (s) => s.projects)
  const names = useStore(workspace, (s) => s.projectNames)
  const [query, setQuery] = useState('')
  const [sessions, setSessions] = useState<SessionSummary[]>([])
  const [loading, setLoading] = useState(online)
  const [failed, setFailed] = useState(false)
  const search = type === 'session' ? query.trim() : ''
  const label = MEMO_TARGET_META[type].label

  useEffect(() => {
    if (online && type === 'project') void workspace.getState().load()
  }, [online, type, workspace])

  useEffect(() => {
    if (!online) return
    const controller = new AbortController()
    setLoading(true)
    setFailed(false)
    setSessions([])
    const timer = setTimeout(
      async () => {
        try {
          const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)])
          const { data } = await getRunnerApi(runnerId).sessions(
            { provider: 'all', limit: 60, search: search || undefined },
            signal,
          )
          if (!controller.signal.aborted) setSessions(data)
        } catch {
          if (!controller.signal.aborted) setFailed(true)
        } finally {
          if (!controller.signal.aborted) setLoading(false)
        }
      },
      search ? 250 : 0,
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [online, runnerId, search])

  const options = useMemo(() => {
    const items = new Map<string, ListTarget>()
    const add = (item: ListTarget) => items.set(memoTargetKey(item.target), item)
    for (const group of groupSessionsByWorkspace(sessions, projects, names)) {
      const projectPath = group.cwd || undefined
      const projectName = projectPath ? group.name : undefined
      if (type === 'project') {
        if (projectPath) add({ target: { type, runnerId, projectPath }, snapshot: { projectName, projectPath } })
      } else {
        for (const session of group.sessions) {
          add({
            target: { type, runnerId, sessionId: session.id },
            snapshot: { sessionTitle: session.title, projectName, projectPath },
          })
        }
      }
    }
    // A context-menu target may be archived, offline or older than the first page.
    const origin = contextTarget(type, runnerId, context)
    if (!origin || search) return [...items.values()]
    items.delete(memoTargetKey(origin.target))
    return [origin, ...items.values()]
  }, [type, context, runnerId, sessions, projects, names, search])
  const needle = query.trim().toLowerCase()
  const matches =
    type === 'project' && needle
      ? options.filter(({ snapshot }) =>
          `${snapshot?.projectName} ${snapshot?.projectPath}`.toLowerCase().includes(needle),
        )
      : options

  return (
    <div className="space-y-2">
      <Input
        type="search"
        aria-label={`搜索${label}`}
        placeholder={`搜索${label}`}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value)
          onChoose()
        }}
        className="h-8 text-xs md:text-xs"
      />
      <fieldset aria-label={`选择${label}`} className="scroll-y max-h-56 min-w-0 space-y-1">
        {matches.map((item) => {
          const key = memoTargetKey(item.target)
          const selected = choice && memoTargetKey(choice.target) === key
          const snap = item.snapshot
          return (
            <button
              key={key}
              type="button"
              aria-pressed={Boolean(selected)}
              onClick={() => onChoose(item)}
              className={`flex w-full items-center gap-2 rounded-md border px-2.5 py-2 text-left text-xs ${selected ? MEMO_TARGET_META[type].badgeClass : 'border-transparent hover:bg-secondary'}`}
            >
              <span className="min-w-0 flex-1">
                <span
                  className="block truncate"
                  title={item.target.type === 'session' ? item.target.sessionId : undefined}
                >
                  {type === 'session' ? snap?.sessionTitle || '未命名会话' : snap?.projectName}
                </span>
                <span className="mt-1 block truncate text-[11px] text-muted-foreground" title={snap?.projectPath}>
                  {snap?.projectPath}
                </span>
              </span>
              {selected && <Check aria-hidden="true" className="size-4 shrink-0" />}
            </button>
          )
        })}
        {!matches.length && (
          <p className="py-5 text-center text-xs text-muted-foreground">
            {!online
              ? '机器离线，无法加载列表'
              : loading
                ? '加载中…'
                : failed
                  ? '加载失败，请稍后重试'
                  : `没有匹配的${label}`}
          </p>
        )}
      </fieldset>
    </div>
  )
}
