import type { ReactNode } from 'react'
import { ChevronRight, Plus } from 'lucide-react'
import type { MemoryDirectory, MemoryProject } from '@aiveos/protocol'
import { MemoryDisclosure, MemoryEmpty, MemoryPagination } from '../MemoryRecordUI'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import { Form, type MemoryListResult, MemoryListStatus } from './memoryShared'
import { SkillDetailView } from './SkillDetailView'
import { input, mutate, type SelectedSkillState, type Skill, scope } from './memoryTypes'

export function SkillsTab({
  recordListId,
  project,
  projectList,
  projectPicker,
  masterEnabled,
  runner,
  directories,
  skillList,
  skills,
  skillIndex,
  selectedSkill,
  installation,
  skillTargets,
  busy,
  onGoSettings,
  onSetSkillIndex,
  onOpenSkillTargets,
  onRun,
  onSelectSkill,
  onSetInstallation,
  onReturnToList,
  onNotice,
}: {
  recordListId: string
  project: string
  projectList?: MemoryProject[]
  projectPicker: ReactNode
  masterEnabled?: boolean
  runner: string
  directories?: MemoryDirectory[]
  skillList?: MemoryListResult<Skill>
  skills: Skill[]
  skillIndex: number
  selectedSkill?: SelectedSkillState
  installation?: { installed: boolean; version?: number }
  skillTargets?: { project: string; items: Skill[] }
  busy: boolean
  onGoSettings: () => void
  onSetSkillIndex: (index: number) => void
  onOpenSkillTargets: () => void
  onRun: (action: () => Promise<void>, reload?: boolean) => void
  onSelectSkill: (skill: Skill, version?: number) => Promise<void>
  onSetInstallation: (value?: { installed: boolean; version?: number }) => void
  onReturnToList: (id: string) => void
  onNotice: (text: string) => void
}) {
  if (!project) {
    return (
      <div className="rounded-xl border border-border bg-card">
        {projectList ? (
          masterEnabled === false ? (
            <div className="grid justify-items-center pb-5">
              <MemoryEmpty title="记忆已关闭" description="开启总开关后，记忆项目会随 Agent 使用工作目录自动出现。" />
              <Button variant="outline" size="sm" onClick={onGoSettings}>
                前往记忆设置
              </Button>
            </div>
          ) : (
            <MemoryEmpty title="还没有记忆项目" description="Agent 使用工作目录后，记忆项目会自动出现。" />
          )
        ) : (
          <p role="status" className="p-4 text-muted-foreground">
            正在读取记忆项目…
          </p>
        )}
      </div>
    )
  }

  return (
    <>
      {projectPicker}
      <div className="grid min-w-0 gap-4">
        {!selectedSkill && (
          <ul
            id={`${recordListId}-skill`}
            tabIndex={-1}
            aria-label="项目技能列表"
            className="divide-y divide-border/70 overflow-hidden rounded-lg border border-border/70"
          >
            {!skillList || skillList.error ? (
              <li>
                <MemoryListStatus text={skillList?.error ?? '正在读取技能…'} />
              </li>
            ) : (
              !skills.length && (
                <li>
                  <MemoryEmpty
                    title={skillIndex > 0 ? '这一页没有技能' : '还没有项目技能'}
                    description={
                      skillIndex > 0
                        ? '可以返回上一页继续查看。'
                        : '将已验证的记忆整理成技能，供 Agent 在类似任务中复用。'
                    }
                  />
                </li>
              )
            )}
            {skills.map((skill) => (
              <li key={skill.id} className="p-3 @min-[520px]/memory:p-4">
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    id={`${recordListId}-skill-${skill.id}`}
                    className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded-md py-1 text-left font-medium outline-none hover:text-primary focus-visible:ring-2 focus-visible:ring-ring"
                    disabled={busy}
                    onClick={() => onRun(() => onSelectSkill(skill))}
                  >
                    <span className="min-w-0 break-words">{skill.name}</span>
                    <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                      v{skill.latest_version}
                      <ChevronRight aria-hidden="true" className="size-4" />
                    </span>
                  </button>
                  {skill.published_version > 0 && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => onRun(() => onSelectSkill(skill, skill.published_version))}
                    >
                      已发布 v{skill.published_version}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        {!selectedSkill && (
          <MemoryPagination
            label="项目技能分页"
            index={skillIndex}
            hasNext={skillList?.hasNext ?? false}
            total={skillList?.total}
            disabled={busy || !skillList}
            onChange={onSetSkillIndex}
          />
        )}
        {selectedSkill && (
          <SkillDetailView
            selectedSkill={selectedSkill}
            recordListId={recordListId}
            project={project}
            runner={runner}
            directories={directories}
            installation={installation}
            busy={busy}
            onRun={onRun}
            onSelectSkill={onSelectSkill}
            onSetInstallation={onSetInstallation}
            onReturn={() => onReturnToList(selectedSkill.skill.id)}
          />
        )}
        {!selectedSkill && (
          <MemoryDisclosure title="提议技能" icon={<Plus aria-hidden="true" className="size-4" />}>
            <Form
              action={(data) =>
                onRun(async () => {
                  const existing = input(data, 'existing')
                  await mutate('skills/candidates', {
                    scope: scope(project),
                    name: input(data, 'name'),
                    description: input(data, 'description'),
                    memory_ids: input(data, 'memories')
                      .split(/[\s,]+/)
                      .filter(Boolean),
                    ...(existing !== 'new' ? { existing_id: existing } : {}),
                  })
                  onNotice('已提交技能提案。')
                }, true)
              }
            >
              <Input
                name="name"
                required
                aria-label="技能名称"
                placeholder="技能名称，例如 project-tests"
                maxLength={64}
              />
              <Input name="description" required aria-label="技能用途" placeholder="适合哪些任务" maxLength={500} />
              <Input name="memories" required aria-label="来源记忆 ID" placeholder="来源记忆 ID，以逗号分隔" />
              <Select
                name="existing"
                defaultValue="new"
                onOpenChange={(open) => {
                  if (open) onOpenSkillTargets()
                }}
              >
                <SelectTrigger aria-label="新技能或修订已有技能" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="new">新技能</SelectItem>
                  {!skillTargets && (
                    <SelectItem value="loading" disabled>
                      正在读取已有技能…
                    </SelectItem>
                  )}
                  {(skillTargets?.project === project ? skillTargets.items : []).map((skill) => (
                    <SelectItem value={skill.id} key={skill.id}>
                      修订 {skill.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button className="justify-self-start" type="submit" size="sm" disabled={busy}>
                提交提案
              </Button>
            </Form>
          </MemoryDisclosure>
        )}
      </div>
    </>
  )
}
