import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowRight, Brain, ChevronRight } from 'lucide-react'
import type { MemoryProject } from '@aiveos/protocol'
import { ApiError } from '../../lib/api'
import { memoryPageCount, memoryPageSize } from '../MemoryRecordUI'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import { allProjects, type Availability, type Collection, input, memoryErrorMessage, mutate, read } from './memoryTypes'

export type MemoryListResult<T> = {
  route: string
  items: T[]
  hasNext: boolean
  total?: number
  error?: string
}

export function useMemoryList<T>(
  route: string | undefined,
  refresh: number,
  index: number,
  setIndex: (index: number) => void,
): MemoryListResult<T> | undefined {
  const [result, setResult] = useState<MemoryListResult<T>>()
  // biome-ignore lint/correctness/useExhaustiveDependencies: Refresh rereads the current page after mutations.
  useEffect(() => {
    if (!route) return
    const abort = new AbortController()
    void read<Collection<T>>(route, abort.signal)
      .then(({ items, total }) => {
        if (abort.signal.aborted) return
        if (total !== undefined && index >= memoryPageCount(total) && index > 0) {
          setIndex(Math.max(0, memoryPageCount(total) - 1))
          return
        }
        setResult({
          route,
          items: items?.slice(0, memoryPageSize) ?? [],
          hasNext: (items?.length ?? 0) > memoryPageSize,
          total,
        })
      })
      .catch((err: Error) => {
        if (!abort.signal.aborted) setResult({ route, items: [], hasNext: false, error: memoryErrorMessage(err) })
      })
    return () => abort.abort()
  }, [route, refresh, index, setIndex])
  return route && result?.route === route ? result : undefined
}

export function MemoryListStatus({ text }: { text: string }) {
  return (
    <p role="status" className="px-3 py-5 text-center text-sm text-muted-foreground">
      {text}
    </p>
  )
}

export function Form({ action, children }: { action: (data: FormData) => void; children: ReactNode }) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    action(new FormData(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter))
  }
  return (
    <form className="grid gap-2" onSubmit={submit}>
      {children}
    </form>
  )
}

export function MemoryConnectView({
  availability,
  busy,
  error,
  onConnect,
}: {
  availability?: Availability
  busy: boolean
  error: string
  onConnect: (action: () => Promise<void>) => void
}) {
  const tokenInputId = useId()
  return (
    <div className="rounded-xl border border-border bg-card p-4 text-sm sm:p-5">
      <div className="mb-5 flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-primary/8 text-foreground">
          <Brain aria-hidden="true" className="size-5" strokeWidth={1.75} />
        </span>
        <div className="grid gap-1">
          <h3 className="text-base font-semibold">连接记忆服务</h3>
          <p className="text-sm leading-relaxed text-muted-foreground">
            {availability?.setup ? '连接后，可在设置中开启记忆。' : '当前 Hub 尚未提供记忆服务。'}
          </p>
        </div>
      </div>
      {availability?.setup ? (
        <Form
          action={(data) =>
            onConnect(async () => {
              try {
                await mutate('connect', { url: input(data, 'url'), token: input(data, 'token') })
              } catch (err) {
                if (err instanceof ApiError && err.status === 401) throw new Error('请重新登录 Hub 后再试。')
                throw new Error('连接失败，请确认 Hub 上的 AiveMemory 已启动，地址和管理令牌正确。')
              }
            })
          }
        >
          <label className="grid max-w-md gap-1.5 font-medium" htmlFor={tokenInputId}>
            管理令牌
            <Input
              id={tokenInputId}
              name="token"
              type="password"
              autoComplete="new-password"
              maxLength={512}
              required
            />
          </label>
          <details className="group max-w-md">
            <summary className="flex min-h-9 w-fit cursor-pointer list-none items-center gap-1.5 rounded-md text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
              <ChevronRight aria-hidden="true" className="size-4 transition-transform group-open:rotate-90" />
              自定义服务地址
            </summary>
            <Input
              className="mb-2"
              name="url"
              type="url"
              aria-label="AiveMemory 服务地址"
              defaultValue="http://127.0.0.1:24810"
              required
            />
          </details>
          <Button type="submit" className="mt-1 justify-self-start" disabled={busy}>
            {busy ? '正在连接…' : '连接记忆服务'}
            <ArrowRight aria-hidden="true" />
          </Button>
        </Form>
      ) : null}
      {error && (
        <p role="alert" className="mt-3 text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

export function MemoryProjectPicker({
  id,
  value,
  projects,
  includeAll,
  disabled,
  onChange,
}: {
  id: string
  value: string
  projects: MemoryProject[]
  includeAll: boolean
  disabled: boolean
  onChange: (id: string) => void
}) {
  return (
    <div className="grid min-w-0 gap-1.5 @min-[440px]/memory:max-w-80">
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        查看项目
      </label>
      <Select value={value} onValueChange={onChange} disabled={disabled || projects.length === 0}>
        <SelectTrigger id={id} className="w-full min-w-0 bg-card">
          <SelectValue placeholder="暂无记忆项目" />
        </SelectTrigger>
        <SelectContent position="popper" align="start">
          {includeAll && <SelectItem value={allProjects}>全部项目</SelectItem>}
          {projects.map((item) => (
            <SelectItem key={item.id} value={item.id} className="max-w-[min(20rem,85vw)]">
              <span className="truncate">{item.name}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
