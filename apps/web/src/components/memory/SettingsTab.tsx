import type { ReactNode } from 'react'
import type { MemoryDirectory, MemoryImportResult } from '@aiveos/protocol'
import { formatDateTime } from '../../lib/format'
import { MemoryDisclosure, MemoryPagination } from '../MemoryRecordUI'
import { MemoryDirectoryList, MemoryMasterSwitch, MemoryProviderField } from '../MemorySettingsFields'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Form, type MemoryListResult, MemoryListStatus } from './memoryShared'
import { input, type Job, mutate, type Outbox, plain, type ServiceStatus, scope, states } from './memoryTypes'

const JOB_LABELS: Record<string, string> = {
  reflect: '生成候选经验',
  consolidate: '整合记忆',
  mark_stale: '检查时效',
}

export function SettingsTab({
  runner,
  runnerName,
  project,
  projectInputId,
  projectPicker,
  masterEnabled,
  savingMaster,
  masterError,
  directories,
  directorySaveError,
  savingDirectory,
  jobList,
  jobs,
  jobIndex,
  status,
  outbox,
  busy,
  onToggleMaster,
  onToggleDirectory,
  onSetJobIndex,
  onRun,
  onNotice,
}: {
  runner: string
  runnerName?: string
  project: string
  projectInputId: string
  projectPicker: ReactNode
  masterEnabled?: boolean
  savingMaster: boolean
  masterError: string
  directories?: { items?: MemoryDirectory[]; error?: string }
  directorySaveError?: string
  savingDirectory?: string
  jobList?: MemoryListResult<Job>
  jobs: Job[]
  jobIndex: number
  status?: ServiceStatus
  outbox?: Outbox | null
  busy: boolean
  onToggleMaster: () => void
  onToggleDirectory: (directory: MemoryDirectory) => void
  onSetJobIndex: (index: number) => void
  onRun: (action: () => Promise<void>, reload?: boolean) => void
  onNotice: (text: string) => void
}) {
  return (
    <div className="@container grid min-w-0 gap-4">
      <MemoryMasterSwitch enabled={masterEnabled} saving={savingMaster} error={masterError} onToggle={onToggleMaster} />
      <MemoryDirectoryList
        runnerName={runnerName || (runner === 'local' ? '本机' : runner)}
        directories={directories?.items}
        masterEnabled={masterEnabled}
        loadError={directories?.error}
        saveError={directorySaveError}
        savingId={savingDirectory}
        onToggle={onToggleDirectory}
      />
      {project && (
        <MemoryDisclosure title="项目工具">
          {projectPicker}
          <MemoryDisclosure
            title="从历史会话提取记忆"
            description={
              masterEnabled === false ? '开启记忆总开关后可提取。' : '从当前执行机对应目录中的指定会话提取记忆。'
            }
          >
            <Form
              action={(data) => {
                if (masterEnabled === false) return
                onRun(async () => {
                  const result = await mutate<MemoryImportResult>('import', {
                    runner,
                    project,
                    session: input(data, 'session'),
                    provider: input(data, 'provider'),
                    pages: Number(input(data, 'pages')),
                    confirm: true,
                  })
                  onNotice(
                    '已读取 ' +
                      result.pages +
                      ' 页，' +
                      result.queued +
                      ' 条已加入队列。' +
                      (result.truncated ? '会话还有更早内容。' : ''),
                  )
                }, true)
              }}
            >
              <div className="grid gap-3 @lg:grid-cols-[minmax(0,9rem)_minmax(0,1fr)_minmax(0,5rem)]">
                <MemoryProviderField disabled={busy} />
                <label htmlFor={`${projectInputId}-session`} className="grid min-w-0 gap-1.5 text-xs font-medium">
                  会话 ID
                  <Input
                    id={`${projectInputId}-session`}
                    name="session"
                    required
                    placeholder="输入会话 ID"
                    maxLength={160}
                  />
                </label>
                <label htmlFor={`${projectInputId}-pages`} className="grid min-w-0 gap-1.5 text-xs font-medium">
                  读取页数
                  <Input
                    id={`${projectInputId}-pages`}
                    name="pages"
                    type="number"
                    min="1"
                    max="5"
                    defaultValue="1"
                    required
                  />
                </label>
              </div>
              <Button
                type="submit"
                variant="outline"
                className="mt-1 justify-self-start"
                disabled={busy || masterEnabled === false}
              >
                读取会话并提取
              </Button>
            </Form>
          </MemoryDisclosure>
          <MemoryDisclosure title="后台任务" description="生成候选经验、整合相似记忆或检查记忆时效。">
            <div className="flex flex-wrap gap-2">
              {(
                [
                  ['reflect', '生成候选经验'],
                  ['consolidate', '整合记忆'],
                  ['mark_stale', '检查时效'],
                ] as const
              ).map(([type, label]) => (
                <Button
                  size="sm"
                  variant="outline"
                  key={type}
                  disabled={busy}
                  onClick={() =>
                    onRun(async () => {
                      await mutate('jobs', { type, scope: scope(project) })
                      onNotice('已加入后台队列。')
                    }, true)
                  }
                >
                  {label}
                </Button>
              ))}
            </div>
            {!jobList || jobList.error ? (
              <MemoryListStatus text={jobList?.error ?? '正在读取后台任务…'} />
            ) : jobs.length ? (
              <ul className="divide-y divide-border rounded-lg border border-border bg-background/40">
                {jobs.map((job) => (
                  <li key={job.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <div className="grid min-w-0 gap-1">
                      <span className="break-words font-medium">{JOB_LABELS[job.type] ?? job.type}</span>
                      <span className="break-words text-xs text-muted-foreground">
                        {states[job.status] ?? job.status} · 尝试 {job.attempt} 次
                      </span>
                      {job.error && <p className="break-all text-xs text-muted-foreground">{job.error}</p>}
                    </div>
                    {['queued', 'running', 'retry'].includes(job.status) && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() =>
                          onRun(async () => {
                            await mutate(`jobs/${job.id}/cancel`, {})
                          }, true)
                        }
                      >
                        取消
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">
                {jobIndex > 0 ? '这一页没有后台任务。' : '暂无后台任务。'}
              </p>
            )}
            <MemoryPagination
              label="后台任务分页"
              index={jobIndex}
              hasNext={jobList?.hasNext ?? false}
              total={jobList?.total}
              disabled={busy || !jobList}
              onChange={onSetJobIndex}
            />
          </MemoryDisclosure>
        </MemoryDisclosure>
      )}
      <MemoryDisclosure title="服务诊断">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs @lg:grid-cols-4">
          <div className="grid gap-1">
            <dt className="text-muted-foreground">记忆服务</dt>
            <dd>{status?.status === 'ready' ? '运行正常' : '暂不可用'}</dd>
          </div>
          <div className="grid gap-1">
            <dt className="text-muted-foreground">执行机采集</dt>
            <dd>{masterEnabled === false ? '已暂停' : outbox ? (outbox.enabled ? '已开启' : '未开启') : '暂不可用'}</dd>
          </div>
          <div className="grid gap-1">
            <dt className="text-muted-foreground">待提交</dt>
            <dd>{outbox?.outbox ? `${outbox.outbox.queued} 条` : '—'}</dd>
          </div>
          <div className="grid gap-1">
            <dt className="text-muted-foreground">已丢弃</dt>
            <dd>{outbox?.outbox?.dropped ?? '—'}</dd>
          </div>
          <div className="grid gap-1">
            <dt className="text-muted-foreground">最近采集</dt>
            <dd>{formatDateTime(outbox?.outbox?.lastCapturedAt) || '—'}</dd>
          </div>
          <div className="grid gap-1">
            <dt className="text-muted-foreground">最近提交</dt>
            <dd>{formatDateTime(outbox?.outbox?.lastDeliveredAt) || '—'}</dd>
          </div>
          <div className="grid gap-1">
            <dt className="text-muted-foreground">自动提炼</dt>
            <dd>
              {status?.automatic_learning === false
                ? '已暂停'
                : status?.llm === 'disabled'
                  ? '规则学习中 · 未配置提炼模型'
                  : status?.learning
                    ? `${status.learning.pending} 条待处理 · ${status.learning.retrying} 条重试中`
                    : '—'}
            </dd>
          </div>
          <div className="grid gap-1">
            <dt className="text-muted-foreground">最近提炼</dt>
            <dd>
              {formatDateTime(
                status?.learning?.last_completed_at ? Date.parse(status.learning.last_completed_at) : undefined,
              ) || '—'}
            </dd>
          </div>
          <div className="grid gap-1">
            <dt className="text-muted-foreground">最近提供经验</dt>
            <dd>{formatDateTime(outbox?.outbox?.lastRecallAt) || '—'}</dd>
          </div>
        </dl>
        {outbox?.outbox?.unavailable && (
          <p className="text-xs text-destructive">当前执行机无法写入记忆队列，正在重试。</p>
        )}
        {status && (
          <details className="grid text-xs text-muted-foreground">
            <summary className="min-h-8 cursor-pointer leading-8">查看模型、索引和调度详情</summary>
            <pre className={plain}>{JSON.stringify(status, null, 2)}</pre>
            <p className="mt-2 leading-5">模型设置可在 Hub 上的 AiveMemory TOML 配置文件中修改，重启记忆服务后生效。</p>
          </details>
        )}
      </MemoryDisclosure>
    </div>
  )
}
