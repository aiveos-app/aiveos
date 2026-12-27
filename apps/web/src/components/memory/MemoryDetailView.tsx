import { ArrowRight } from 'lucide-react'
import type { MemoryProject } from '@aiveos/protocol'
import { requestHub } from '../../lib/api'
import {
  MemoryDetailTitle,
  MemoryDisclosure,
  MemoryReview,
  MemoryStatus,
  memoryReferenceHref,
  memoryTitle,
  memoryTypeLabel,
} from '../MemoryRecordUI'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import { Form } from './memoryShared'
import {
  confidenceLabel,
  input,
  type KnowledgeScope,
  knowledgeScopeLabel,
  knowledgeState,
  type Memory,
  multiline,
  mutate,
  operation,
  plain,
  type Revision,
  scope,
} from './memoryTypes'

export function MemoryDetailView({
  memory,
  revision,
  projects,
  knowledgeScope,
  busy,
  onRun,
  onSelectMemory,
  onClearMemory,
  onClearSearch,
  onNotice,
  onReturn,
}: {
  memory: Memory
  revision: Revision[]
  projects: MemoryProject[]
  knowledgeScope: KnowledgeScope
  busy: boolean
  onRun: (action: () => Promise<void>, reload?: boolean) => void
  onSelectMemory: (id: string) => Promise<void>
  onClearMemory: () => void
  onClearSearch: () => void
  onNotice: (text: string) => void
  onReturn: () => void
}) {
  return (
    <section
      aria-label="记忆详情"
      className="grid min-w-0 gap-4 rounded-lg border border-border/70 p-3 @min-[520px]/memory:p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button type="button" size="sm" variant="ghost" className="-ml-2" onClick={onReturn}>
          <ArrowRight aria-hidden="true" className="rotate-180" />
          返回记忆列表
        </Button>
        <MemoryStatus status={memory.status} label={knowledgeState(memory.status)} />
      </div>
      <div className="grid gap-2">
        <MemoryDetailTitle key={memory.id}>{memoryTitle(memory.title)}</MemoryDetailTitle>
        <p className="leading-relaxed whitespace-pre-wrap break-words">{memory.content}</p>
        <p className="text-xs text-muted-foreground">
          {[
            memoryTypeLabel(memory.type),
            knowledgeScopeLabel(memory, knowledgeScope),
            confidenceLabel(memory.confidence),
            memory.evidence?.length ? `${memory.evidence.length} 条来源` : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      </div>
      {memory.status === 'candidate' && (
        <MemoryDisclosure title="手动确认经验">
          <MemoryReview
            key={`${memory.id}:${memory.version}`}
            busy={busy}
            onDecision={(decision, reason) =>
              onRun(async () => {
                await mutate(`memories/${memory.id}/review`, { version: memory.version, decision, reason })
                await onSelectMemory(memory.id)
                onClearSearch()
                onNotice(decision === 'approve' ? '经验已生效。' : '经验已拒绝。')
              }, true)
            }
          />
        </MemoryDisclosure>
      )}
      {memory.status === 'active' && (
        <MemoryDisclosure key={`${memory.id}:${memory.version}`} title="更正经验">
          <Form
            action={(data) =>
              onRun(async () => {
                const content = input(data, 'content')
                await mutate(
                  `memories/${memory.id}`,
                  {
                    version: memory.version,
                    title: input(data, 'title'),
                    summary: content.length > 240 ? `${content.slice(0, 239)}…` : content,
                    content,
                    reason: '用户更正经验',
                    evidence: [{ kind: 'user_confirmation', reference: '记忆中心手动更正' }],
                  },
                  'PATCH',
                )
                await onSelectMemory(memory.id)
                onClearSearch()
                onNotice('已更正经验。')
              }, true)
            }
          >
            <Input required name="title" aria-label="经验标题" defaultValue={memory.title} maxLength={120} />
            <textarea
              className={multiline}
              required
              name="content"
              aria-label="更正后的经验"
              defaultValue={memory.content}
              maxLength={4000}
            />
            <Button className="justify-self-start" type="submit" size="sm" disabled={busy}>
              保存更正
            </Button>
          </Form>
        </MemoryDisclosure>
      )}
      {['active', 'stale', 'superseded'].includes(memory.status) && (
        <Button
          size="sm"
          variant="outline"
          className="justify-self-start"
          disabled={busy}
          onClick={() =>
            onRun(async () => {
              await mutate(
                `memories/${memory.id}`,
                { version: memory.version, status: 'archived', reason: '用户停止使用这条经验' },
                'PATCH',
              )
              await onSelectMemory(memory.id)
              onClearSearch()
            }, true)
          }
        >
          停止使用
        </Button>
      )}
      {memory.status === 'archived' && (
        <Button
          size="sm"
          variant="destructive"
          className="justify-self-start"
          disabled={busy}
          onClick={() => {
            if (!window.confirm('永久删除此条记忆与版本历史？')) return
            onRun(async () => {
              await requestHub(operation(`memories/${memory.id}?version=${memory.version}`), {
                method: 'DELETE',
              })
              onClearMemory()
              onClearSearch()
            }, true)
          }}
        >
          永久删除
        </Button>
      )}
      <MemoryDisclosure title="来源与版本历史">
        <p className="text-xs break-all text-muted-foreground">记忆 ID {memory.id}</p>
        {Object.entries(memory.applicability ?? {}).map(([key, value]) => (
          <p className="text-sm break-words" key={key}>
            {key} · {value}
          </p>
        ))}
        {memory.evidence?.map((entry) => {
          const href = memoryReferenceHref(entry.reference)
          return (
            <p key={entry.id} className="text-xs break-words">
              {entry.summary || memoryTitle(entry.kind)}{' '}
              {href ? (
                <a href={href} className="text-primary underline underline-offset-2">
                  查看来源会话
                </a>
              ) : (
                <span className="text-muted-foreground">{entry.reference}</span>
              )}
            </p>
          )
        })}
        {memory.relations?.map((entry) => (
          <p key={entry.kind + entry.target_id} className="text-xs break-words">
            {entry.kind} · {entry.target_id}
          </p>
        ))}
        {revision.map((entry) => (
          <MemoryDisclosure key={entry.version} title={`v${entry.version} · ${entry.reason || entry.created_at}`}>
            <p className="text-xs text-muted-foreground">{entry.created_at}</p>
            <p className={plain}>{entry.snapshot?.content}</p>
          </MemoryDisclosure>
        ))}
      </MemoryDisclosure>
      {memory.status === 'active' && (
        <MemoryDisclosure title="共享到其他范围">
          <Form
            action={(data) => {
              if (!window.confirm('确认将此条记忆复制到所选范围？')) return
              onRun(async () => {
                const destination = input(data, 'destination')
                await mutate(`memories/${memory.id}/review`, {
                  version: memory.version,
                  decision: 'promote',
                  reason: input(data, 'reason'),
                  target_scope: destination === 'user' ? { kind: 'user' } : scope(destination),
                })
                onNotice('已按审核决定共享。')
              }, true)
            }}
          >
            <Select name="destination" defaultValue={memory.scope?.kind === 'user' ? projects[0]?.id : 'user'} required>
              <SelectTrigger aria-label="共享目标范围" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {memory.scope?.kind !== 'user' && <SelectItem value="user">个人与跨项目范围</SelectItem>}
                {projects
                  .filter((entry) => entry.id !== memory.scope?.project_id)
                  .map((entry) => (
                    <SelectItem key={entry.id} value={entry.id}>
                      {entry.name}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
            <Input name="reason" required aria-label="共享理由" placeholder="填写共享理由" maxLength={500} />
            <Button
              className="justify-self-start"
              type="submit"
              size="sm"
              disabled={busy || (memory.scope?.kind === 'user' && !projects.length)}
            >
              共享
            </Button>
          </Form>
        </MemoryDisclosure>
      )}
      <MemoryDisclosure title="记录独立验证">
        <Form
          action={(data) =>
            onRun(async () => {
              await mutate('feedback', {
                memory_id: memory.id,
                version: memory.version,
                outcome: input(data, 'outcome'),
                evidence: { kind: 'user_confirmation', reference: input(data, 'reference') },
                applicability: memory.applicability,
              })
              await onSelectMemory(memory.id)
            }, true)
          }
        >
          <Select name="outcome" defaultValue="success">
            <SelectTrigger aria-label="验证结果" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value="success">成功</SelectItem>
              <SelectItem value="failure">失败</SelectItem>
              <SelectItem value="inapplicable">不适用</SelectItem>
            </SelectContent>
          </Select>
          <Input required name="reference" aria-label="独立证据引用" placeholder="验证报告或任务编号" maxLength={500} />
          <Button className="justify-self-start" type="submit" size="sm" variant="outline" disabled={busy}>
            保存验证结果
          </Button>
        </Form>
      </MemoryDisclosure>
    </section>
  )
}
