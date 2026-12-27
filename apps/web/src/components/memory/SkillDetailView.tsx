import { ArrowRight } from 'lucide-react'
import type { MemoryDirectory } from '@aiveos/protocol'
import { MemoryDetailTitle, MemoryDisclosure, MemoryReview, MemoryStatus } from '../MemoryRecordUI'
import { formatProviderName } from '../MemorySettingsFields'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import { Form } from './memoryShared'
import { input, mutate, plain, type SelectedSkillState, type Skill, states } from './memoryTypes'

export function SkillDetailView({
  selectedSkill,
  recordListId,
  project,
  runner,
  directories,
  installation,
  busy,
  onRun,
  onSelectSkill,
  onSetInstallation,
  onReturn,
}: {
  selectedSkill: SelectedSkillState
  recordListId: string
  project: string
  runner: string
  directories?: MemoryDirectory[]
  installation?: { installed: boolean; version?: number }
  busy: boolean
  onRun: (action: () => Promise<void>, reload?: boolean) => void
  onSelectSkill: (skill: Skill, version?: number) => Promise<void>
  onSetInstallation: (value?: { installed: boolean; version?: number }) => void
  onReturn: () => void
}) {
  const { skill, current, baseline } = selectedSkill
  const prefix = `skills/${skill.id}`
  const versionPath = `${prefix}/versions/${current.version}`
  const targets = (directories ?? []).flatMap((directory) =>
    directory.providers
      .filter((entry) => entry.project_id === project)
      .map((entry) => ({
        key: JSON.stringify([directory.id, entry.provider_id]),
        provider_id: entry.provider_id,
        cwd: directory.cwd,
      })),
  )

  return (
    <section
      aria-label="技能详情"
      className="grid min-w-0 gap-4 rounded-lg border border-border/70 p-3 @min-[520px]/memory:p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button type="button" size="sm" variant="ghost" className="-ml-2" onClick={onReturn}>
          <ArrowRight aria-hidden="true" className="rotate-180" />
          返回技能列表
        </Button>
        <MemoryStatus status={current.status} label={states[current.status] ?? current.status} />
      </div>
      <MemoryDetailTitle key={`${skill.id}:${current.version}`}>
        {skill.name} · v{current.version}
      </MemoryDetailTitle>
      {[...new Set([...Object.keys(current.files), ...Object.keys(baseline?.files ?? {})])].sort().map((file) => {
        const difference = baseline && (baseline.files[file] === current.files[file] ? ' · 无变化' : ' · 已变更')
        return (
          <MemoryDisclosure key={file} open={file === 'SKILL.md'} title={file + (difference || '')}>
            {baseline && baseline.files[file] !== current.files[file] && (
              <pre className={plain}>
                已发布版本{'\n'}
                {baseline.files[file] ?? '—'}
              </pre>
            )}
            <pre className={plain}>{current.files[file] ?? '已移除'}</pre>
          </MemoryDisclosure>
        )
      })}
      {current.status === 'candidate' && (
        <>
          <MemoryReview
            key={current.digest}
            busy={busy}
            onDecision={(decision, reason) =>
              onRun(async () => {
                await mutate(`${versionPath}/review`, { decision, reason, digest: current.digest })
                await onSelectSkill(skill, current.version)
              }, true)
            }
          />
          <MemoryDisclosure title="录入测试结果">
            <Form
              action={(data) =>
                onRun(async () => {
                  await mutate(`${versionPath}/evaluation`, {
                    digest: current.digest,
                    environment: input(data, 'environment'),
                    reference: input(data, 'reference'),
                    passed: input(data, 'result') === 'passed',
                  })
                  await onSelectSkill(skill, current.version)
                })
              }
            >
              <Input name="environment" required aria-label="测试环境" placeholder="测试环境" />
              <Input name="reference" required aria-label="测试报告引用" placeholder="测试报告引用" />
              <Select name="result" defaultValue="passed">
                <SelectTrigger aria-label="测试结果" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="passed">通过</SelectItem>
                  <SelectItem value="failed">失败</SelectItem>
                </SelectContent>
              </Select>
              <Button className="justify-self-start" type="submit" size="sm" disabled={busy}>
                记录测试结果
              </Button>
            </Form>
          </MemoryDisclosure>
        </>
      )}
      {(current.status === 'approved' ||
        (current.status === 'published' && skill.published_version !== current.version)) && (
        <Button
          size="sm"
          className="justify-self-start"
          disabled={busy}
          onClick={() => {
            const action = current.status === 'approved' ? 'publish' : 'rollback'
            if (!window.confirm('确认将此版本设为当前发布版本？')) return
            onRun(async () => {
              await mutate(`${prefix}/${action}`, { version: current.version, digest: current.digest })
              await onSelectSkill({ ...skill, published_version: current.version }, current.version)
            }, true)
          }}
        >
          {current.status === 'approved' ? '发布此版本' : '回滚到此版本'}
        </Button>
      )}
      <MemoryDisclosure title="版本与来源">
        <p className="text-xs break-all text-muted-foreground">SHA-256 {current.digest}</p>
        <Form action={(data) => onRun(() => onSelectSkill(skill, Number(input(data, 'version'))))}>
          <div className="flex flex-wrap items-end gap-2">
            <label
              htmlFor={`${recordListId}-skill-version`}
              className="grid min-w-24 flex-1 gap-1.5 text-sm font-medium"
            >
              版本号
              <Input
                key={current.version}
                id={`${recordListId}-skill-version`}
                name="version"
                type="number"
                min="1"
                max={skill.latest_version}
                aria-label="历史技能版本"
                defaultValue={current.version}
                required
              />
            </label>
            <Button variant="outline" type="submit" disabled={busy}>
              查看版本
            </Button>
          </div>
        </Form>
        {current.sources?.map((item) => (
          <p key={item.memory_id} className="text-xs break-words">
            来源 {item.memory_id} · v{item.version}
          </p>
        ))}
        {current.evaluations?.map((evaluation) => (
          <p key={evaluation.id} className="text-xs break-words">
            {evaluation.passed ? '测试通过' : '测试失败'} · {evaluation.environment} · {evaluation.reference}
          </p>
        ))}
      </MemoryDisclosure>
      {current.version === skill.published_version && targets.length > 0 && (
        <MemoryDisclosure title="安装到工作目录">
          <Form
            action={(data) => {
              const target = targets.find((entry) => entry.key === input(data, 'target'))
              const action = input(data, 'action')
              if (!target || (action !== 'status' && !window.confirm('确认对所选工作目录执行此操作？'))) return
              onRun(async () => {
                const result = await mutate<{ installed: boolean; version?: number }>('skill-install', {
                  id: skill.id,
                  version: current.version,
                  digest: current.digest,
                  runner,
                  provider: target.provider_id,
                  cwd: target.cwd,
                  action,
                  confirm: true,
                })
                onSetInstallation(result)
              })
            }}
          >
            <Select name="target" defaultValue={targets[0].key} onValueChange={() => onSetInstallation(undefined)}>
              <SelectTrigger aria-label="技能安装目录" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" className="max-w-[calc(100vw-24px)]">
                {targets.map((target) => (
                  <SelectItem key={target.key} value={target.key}>
                    <span className="min-w-0 truncate">
                      {formatProviderName(target.provider_id)} · {target.cwd}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select name="action" defaultValue="status">
              <SelectTrigger aria-label="技能安装操作" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectItem value="status">检查安装状态</SelectItem>
                <SelectItem value="install">安装当前发布版本</SelectItem>
                <SelectItem value="remove">卸载</SelectItem>
              </SelectContent>
            </Select>
            <Button className="justify-self-start" type="submit" size="sm" variant="outline" disabled={busy}>
              应用操作
            </Button>
            {installation && (
              <p className="text-sm text-muted-foreground">
                {installation.installed ? `已安装 v${installation.version}` : '此目录未安装此技能'}
              </p>
            )}
          </Form>
        </MemoryDisclosure>
      )}
    </section>
  )
}
