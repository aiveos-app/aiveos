import type { ReactNode } from 'react'
import { BookOpen, ChevronRight, PanelTopOpen, Plus, Search, X } from 'lucide-react'
import type { MemoryProject } from '@aiveos/protocol'
import {
  MemoryDisclosure,
  MemoryEmpty,
  MemoryPagination,
  MemoryStatus,
  memoryTitle,
  memoryTypeLabel,
} from '../MemoryRecordUI'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import { MemoryDetailView } from './MemoryDetailView'
import { Form, type MemoryListResult, MemoryListStatus } from './memoryShared'
import {
  confidenceLabel,
  input,
  type KnowledgeFilters,
  type KnowledgeScope,
  knowledgeScopeLabel,
  knowledgeState,
  knowledgeStatuses,
  type Memory,
  multiline,
  mutate,
  type Recall,
  type Revision,
  type SearchResultState,
  type Summary,
  scope,
} from './memoryTypes'

export function MemoriesTab({
  recordListId,
  knowledgeScope,
  projectPicker,
  currentKnowledgeScope,
  projects,
  state,
  query,
  busy,
  activeSearch,
  recall,
  memory,
  revision,
  memoryList,
  visibleRecords,
  visibleIndex,
  hasMoreRecords,
  onChangeFilters,
  onQueryChange,
  onSearch,
  onClearSearch,
  onSetRecall,
  onSetMemoryIndex,
  onRun,
  onSelectMemory,
  onClearMemory,
  onReturnToList,
  onNotice,
}: {
  recordListId: string
  knowledgeScope: KnowledgeScope
  projectPicker: ReactNode
  currentKnowledgeScope?: { kind: string; project_id?: string }
  projects: MemoryProject[]
  state: string
  query: string
  busy: boolean
  activeSearch?: SearchResultState
  recall?: Recall
  memory?: Memory
  revision: Revision[]
  memoryList?: MemoryListResult<Summary>
  visibleRecords: Summary[]
  visibleIndex: number
  hasMoreRecords: boolean
  onChangeFilters: (update: Partial<KnowledgeFilters>) => void
  onQueryChange: (value: string) => void
  onSearch: (term: string, index: number) => void
  onClearSearch: () => void
  onSetRecall: (value?: Recall) => void
  onSetMemoryIndex: (index: number) => void
  onRun: (action: () => Promise<void>, reload?: boolean) => void
  onSelectMemory: (id: string) => Promise<void>
  onClearMemory: () => void
  onReturnToList: (id: string) => void
  onNotice: (text: string) => void
}) {
  return (
    <>
      <div className="grid min-w-0 gap-1.5 @min-[440px]/memory:max-w-80">
        <Select
          value={knowledgeScope}
          disabled={busy}
          onValueChange={(value) => onChangeFilters({ scope: value as KnowledgeScope })}
        >
          <SelectTrigger aria-label="经验范围" className="w-full bg-card">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="start">
            <SelectItem value="project">项目经验</SelectItem>
            <SelectItem value="user">个人与跨项目经验</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {knowledgeScope === 'project' && projectPicker}
      <div className="grid min-w-0 gap-4">
        <Form
          action={() => {
            if (busy || !currentKnowledgeScope) return
            onClearMemory()
            onSetRecall(undefined)
            const term = query.trim()
            if (term) onSearch(term, 0)
            else onClearSearch()
          }}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <div className="relative min-w-36 flex-1">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                id={`${recordListId}-memory`}
                aria-label="搜索记忆"
                value={query}
                onChange={(event) => onQueryChange(event.target.value)}
                placeholder={currentKnowledgeScope ? '搜索经验' : '选择项目后可搜索经验'}
                disabled={!currentKnowledgeScope}
                maxLength={500}
                className="pl-9"
              />
            </div>
            <Button type="submit" disabled={busy || !currentKnowledgeScope}>
              搜索
            </Button>
            {!activeSearch && (
              <Select disabled={busy} value={state} onValueChange={(status) => onChangeFilters({ status })}>
                <SelectTrigger aria-label="记忆状态" className="w-full @min-[520px]/memory:w-fit">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" align="end">
                  <SelectItem value="all">全部状态</SelectItem>
                  {knowledgeStatuses.map((id) => (
                    <SelectItem key={id} value={id}>
                      {knowledgeState(id)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          {(query.trim() || activeSearch) && (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  onQueryChange('')
                  onSetRecall(undefined)
                  onClearSearch()
                  onClearMemory()
                }}
              >
                清除搜索
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy || !query.trim()}
                onClick={() =>
                  onRun(async () => {
                    onSetRecall(await mutate<Recall>('context', { query, scope: currentKnowledgeScope }))
                  })
                }
              >
                <PanelTopOpen aria-hidden="true" />
                预览任务上下文
              </Button>
            </div>
          )}
        </Form>
        {activeSearch && (
          <p role="status" className="text-xs break-words text-muted-foreground">
            “{activeSearch.query}”的搜索结果 · 本页 {activeSearch.hits.length} 条
          </p>
        )}
        {recall && (
          <div className="grid gap-2 rounded-lg border border-border/70 bg-muted/25 p-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h4 className="font-semibold">任务上下文</h4>
                <p className="text-xs text-muted-foreground">
                  {recall.estimated_tokens} / {recall.token_budget} tokens
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="关闭上下文预览"
                onClick={() => onSetRecall(undefined)}
              >
                <X aria-hidden="true" />
              </Button>
            </div>
            {recall.degraded?.length ? (
              <p className="text-xs text-muted-foreground">{recall.degraded.join(' · ')}</p>
            ) : null}
            {[...recall.preferences, ...recall.knowledge, ...recall.lessons, ...recall.procedures].map((item) => (
              <button
                type="button"
                className="rounded-md bg-background/60 p-2 text-left text-sm hover:bg-muted focus-visible:outline-ring"
                key={item.id}
                disabled={busy}
                onClick={() => onRun(() => onSelectMemory(item.id))}
              >
                {item.summary || memoryTitle(item.title)}
              </button>
            ))}
            {!recall.estimated_tokens && <p className="text-sm text-muted-foreground">没有找到相关的参考记忆。</p>}
          </div>
        )}
        {!memory && (
          <ul
            aria-label="经验列表"
            className="divide-y divide-border/70 overflow-hidden rounded-lg border border-border/70"
          >
            {!activeSearch && (!memoryList || memoryList.error) ? (
              <li>
                <MemoryListStatus text={memoryList?.error ?? '正在读取经验…'} />
              </li>
            ) : (
              !visibleRecords.length && (
                <li>
                  <MemoryEmpty
                    title={
                      visibleIndex > 0
                        ? '这一页没有记忆'
                        : state !== 'all' || activeSearch
                          ? '没有匹配的经验'
                          : '还没有经验'
                    }
                    description={
                      visibleIndex > 0
                        ? '可以返回上一页继续查看。'
                        : state !== 'all' || activeSearch
                          ? '调整搜索词或状态筛选，再试一次。'
                          : '在会话中照常工作，系统会根据观察和验证结果自动学习。'
                    }
                  />
                </li>
              )
            )}
            {visibleRecords.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  id={`${recordListId}-memory-${item.id}`}
                  className="group grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-3 py-3.5 text-left outline-none transition-colors hover:bg-muted/65 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring @min-[520px]/memory:px-4"
                  disabled={busy}
                  onClick={() => onRun(() => onSelectMemory(item.id))}
                >
                  <span className="grid min-w-0 gap-1">
                    <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <BookOpen aria-hidden="true" className="size-3.5" />
                      {memoryTitle(item.title)}
                      {item.status && <MemoryStatus status={item.status} label={knowledgeState(item.status)} />}
                      <span>
                        {projects.find((entry) => entry.id === item.scope?.project_id)?.name ??
                          knowledgeScopeLabel(item, knowledgeScope)}
                      </span>
                      {confidenceLabel(item.confidence) && <span>{confidenceLabel(item.confidence)}</span>}
                    </span>
                    <span className="line-clamp-2 font-medium break-words">
                      {item.summary || memoryTitle(item.title)}
                    </span>
                  </span>
                  <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground" />
                </button>
              </li>
            ))}
          </ul>
        )}
        {!memory && (
          <MemoryPagination
            label={activeSearch ? '搜索结果分页' : '经验分页'}
            index={visibleIndex}
            hasNext={hasMoreRecords}
            total={activeSearch ? activeSearch.total : memoryList?.total}
            disabled={busy || (!activeSearch && !memoryList)}
            onChange={(index) => (activeSearch ? onSearch(activeSearch.query, index) : onSetMemoryIndex(index))}
          />
        )}
        {memory && (
          <MemoryDetailView
            memory={memory}
            revision={revision}
            projects={projects}
            knowledgeScope={knowledgeScope}
            busy={busy}
            onRun={onRun}
            onSelectMemory={onSelectMemory}
            onClearMemory={onClearMemory}
            onClearSearch={onClearSearch}
            onNotice={onNotice}
            onReturn={() => onReturnToList(memory.id)}
          />
        )}
        {!memory && (currentKnowledgeScope || projects.length > 0) && (
          <MemoryDisclosure title="添加记忆" icon={<Plus aria-hidden="true" className="size-4" />}>
            <Form
              action={(data) => {
                const target = input(data, 'project')
                if (!currentKnowledgeScope && !projects.some((item) => item.id === target)) return
                onRun(async () => {
                  await mutate('memories', {
                    scope: currentKnowledgeScope ?? scope(target),
                    type: input(data, 'type'),
                    title: input(data, 'title'),
                    content: input(data, 'content'),
                    activate: true,
                    evidence: [{ kind: 'user_confirmation', reference: '记忆中心手动添加' }],
                  })
                  onNotice('已保存经验。')
                }, true)
              }}
            >
              {!currentKnowledgeScope && (
                <Select name="project" required>
                  <SelectTrigger aria-label="保存到项目" className="w-full">
                    <SelectValue placeholder="选择保存项目" />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    {projects.map((item) => (
                      <SelectItem key={item.id} value={item.id}>
                        {item.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              <Select name="type" defaultValue="semantic">
                <SelectTrigger aria-label="记忆类型" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {['semantic', 'episodic', 'preference', 'decision', 'lesson', 'procedural'].map((id) => (
                    <SelectItem key={id} value={id}>
                      {memoryTypeLabel(id)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input required name="title" aria-label="记忆标题" placeholder="标题" maxLength={120} />
              <textarea
                className={multiline}
                required
                name="content"
                aria-label="记忆正文"
                placeholder="记录想让 Agent 以后参考的内容"
                maxLength={4000}
              />
              <Button className="justify-self-start" type="submit" size="sm" disabled={busy}>
                保存经验
              </Button>
            </Form>
          </MemoryDisclosure>
        )}
      </div>
    </>
  )
}
