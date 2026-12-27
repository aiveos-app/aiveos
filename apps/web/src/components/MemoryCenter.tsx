import { useCallback, useEffect, useId, useState } from 'react'
import { CircleAlert, RefreshCw } from 'lucide-react'
import { Tabs } from 'radix-ui'
import MemoryObservations from './MemoryObservations'
import { memoryPageCount, memoryPageSize } from './MemoryRecordUI'
import { Button } from './ui/button'
import {
  allProjects,
  type Collection,
  type Job,
  type KnowledgeFilters,
  knowledgeFiltersKey,
  listRoute,
  type Memory,
  memoryErrorMessage,
  type MemorySearchPage,
  mutate,
  type Page,
  pages,
  read,
  readKnowledgeFilters,
  type Recall,
  type Revision,
  type SearchResultState,
  type SelectedSkillState,
  type Skill,
  type SkillVersion,
  type Summary,
  scope,
} from './memory/memoryTypes'
import { MemoryConnectView, MemoryProjectPicker, useMemoryList } from './memory/memoryShared'
import { useMemoryCenterData } from './memory/useMemoryCenterData'
import { MemoriesTab } from './memory/MemoriesTab'
import { SkillsTab } from './memory/SkillsTab'
import { SettingsTab } from './memory/SettingsTab'

export default function MemoryCenter({
  runnerId,
  runnerName,
  active,
}: {
  runnerId: string
  runnerName?: string
  active: boolean
}) {
  const recordListId = useId()
  const projectInputId = useId()
  const [page, setPage] = useState<Page>('observations')
  const [knowledgeFilters, setKnowledgeFilters] = useState(readKnowledgeFilters)
  const { scope: knowledgeScope, status: state } = knowledgeFilters
  const [project, setProject] = useState('')
  const [installation, setInstallation] = useState<{ installed: boolean; version?: number }>()
  const [memoryIndex, setMemoryIndex] = useState(0)
  const [skillIndex, setSkillIndex] = useState(0)
  const [jobIndex, setJobIndex] = useState(0)
  const [skillTargetsOpen, setSkillTargetsOpen] = useState(false)
  const [memory, setMemory] = useState<Memory>()
  const [revision, setRevision] = useState<Revision[]>([])
  const [selectedSkill, setSelectedSkill] = useState<SelectedSkillState>()
  const [searchResult, setSearchResult] = useState<SearchResultState>()
  const [recall, setRecall] = useState<Recall>()
  const [query, setQuery] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)

  const triggerRefresh = useCallback(() => setRefresh((v) => v + 1), [])
  const {
    availability,
    enabled,
    runner,
    listEnabled,
    masterEnabled,
    masterLoadError,
    masterSaveError,
    savingMaster,
    projectList,
    projects,
    directories,
    savingDirectory,
    directoryError,
    status,
    outbox,
    skillTargets,
    setSkillTargets,
    toggleMaster,
    toggleDirectory,
  } = useMemoryCenterData({
    active,
    runnerId,
    page,
    project,
    skillTargetsOpen,
    refresh,
    onSetProject: setProject,
    onError: setError,
    onRefresh: triggerRefresh,
  })

  const knowledgeProject =
    !projectList || projectList.some((item) => item.id === knowledgeFilters.project)
      ? knowledgeFilters.project
      : allProjects
  const knowledgeSelection = knowledgeScope === 'user' ? 'user' : `project:${knowledgeProject}`
  const currentKnowledgeScope =
    knowledgeScope === 'user'
      ? { kind: 'user' }
      : knowledgeProject === allProjects
        ? undefined
        : scope(knowledgeProject)
  const activeSearch = searchResult?.selection === knowledgeSelection ? searchResult : undefined

  const memoryList = useMemoryList<Summary>(
    active && enabled && page === 'memories' && !activeSearch
      ? listRoute(
          'memories',
          knowledgeProject === allProjects ? '' : knowledgeProject,
          memoryIndex,
          state === 'all' ? undefined : state,
          knowledgeScope,
        )
      : undefined,
    refresh,
    memoryIndex,
    setMemoryIndex,
  )
  const skillList = useMemoryList<Skill>(
    listEnabled && page === 'skills' ? listRoute('skills', project, skillIndex) : undefined,
    refresh,
    skillIndex,
    setSkillIndex,
  )
  const jobList = useMemoryList<Job>(
    listEnabled && page === 'settings' ? listRoute('jobs', project, jobIndex) : undefined,
    refresh,
    jobIndex,
    setJobIndex,
  )
  const visibleRecords = activeSearch?.hits ?? memoryList?.items ?? []
  const visibleIndex = activeSearch?.index ?? memoryIndex
  const hasMoreRecords = activeSearch?.hasNext ?? memoryList?.hasNext ?? false
  const skills = skillList?.items ?? []
  const jobs = jobList?.items ?? []

  const run = (action: () => Promise<void>, reload = false) => {
    setBusy(true)
    setError('')
    setNotice('')
    void action()
      .then(() => {
        if (reload) triggerRefresh()
      })
      .catch((err: Error) => setError(memoryErrorMessage(err)))
      .finally(() => setBusy(false))
  }

  const resetKnowledgeList = useCallback(() => {
    setMemory(undefined)
    setMemoryIndex(0)
    setSearchResult(undefined)
    setRecall(undefined)
    setQuery('')
    setError('')
    setNotice('')
  }, [])

  useEffect(() => {
    function restoreFilters(event: StorageEvent) {
      if (event.storageArea !== window.localStorage || (event.key !== knowledgeFiltersKey && event.key !== null)) return
      setKnowledgeFilters(readKnowledgeFilters())
      resetKnowledgeList()
    }
    window.addEventListener('storage', restoreFilters)
    return () => window.removeEventListener('storage', restoreFilters)
  }, [resetKnowledgeList])

  function changeKnowledgeFilters(update: Partial<KnowledgeFilters>) {
    const next = { ...knowledgeFilters, ...update }
    setKnowledgeFilters(next)
    try {
      localStorage.setItem(knowledgeFiltersKey, JSON.stringify(next))
    } catch {
      // Retain the current page's selection when browser storage is unavailable.
    }
    resetKnowledgeList()
  }

  function changeProject(id: string) {
    setProject(id)
    setSelectedSkill(undefined)
    setSkillIndex(0)
    setJobIndex(0)
    setSkillTargetsOpen(false)
    setSkillTargets(undefined)
  }

  function changePage(next: Page) {
    setPage(next)
    setError('')
    setNotice('')
  }

  function searchMemories(term: string, index: number) {
    if (!currentKnowledgeScope) return
    run(async () => {
      const load = (pageIndex: number) =>
        mutate<MemorySearchPage>('search', {
          query: term,
          scope: currentKnowledgeScope,
          limit: memoryPageSize,
          ...(pageIndex > 0 ? { offset: pageIndex * memoryPageSize } : {}),
        })
      let result = await load(index)
      if (result.total !== undefined && index >= memoryPageCount(result.total) && index > 0) {
        index = Math.max(0, memoryPageCount(result.total) - 1)
        result = await load(index)
      }
      setSearchResult({
        selection: knowledgeSelection,
        query: term,
        index,
        hits: result.hits ?? [],
        hasNext: result.has_more === true,
        total: result.total,
      })
      if (result.degraded?.length) setNotice(result.degraded.join(' · '))
    })
  }

  function returnToRecordList(id: string, kind: 'memory' | 'skill', onReturn: () => void) {
    onReturn()
    requestAnimationFrame(() => {
      const row = document.getElementById(`${recordListId}-${kind}-${id}`)
      const fallback = document.getElementById(`${recordListId}-${kind}`)
      const target = row ?? fallback
      target?.focus()
    })
  }

  async function selectMemory(id: string) {
    const [item, history] = await Promise.all([
      read<Memory>(`memories/${id}`),
      read<Collection<Revision>>(`memories/${id}/revisions`),
    ])
    setMemory(item)
    setRevision(history.items ?? [])
  }

  async function selectSkill(skill: Skill, version = skill.latest_version) {
    const prefix = `skills/${skill.id}/versions/`
    const current = await read<SkillVersion>(prefix + version)
    const baseline =
      skill.published_version && skill.published_version !== version
        ? await read<SkillVersion>(prefix + skill.published_version)
        : undefined
    setInstallation(undefined)
    setSelectedSkill({ skill, current, baseline })
  }

  if (!active) return null
  if (enabled === undefined)
    return (
      <p role="status" className="px-1 py-4 text-sm text-muted-foreground">
        正在读取记忆服务…
      </p>
    )
  if (!enabled)
    return (
      <MemoryConnectView
        availability={availability}
        busy={busy}
        error={error}
        onConnect={(connectAction) =>
          run(async () => {
            await connectAction()
            setPage('settings')
            setNotice('记忆服务已连接。')
          }, true)
        }
      />
    )

  const choosingKnowledgeProject = page === 'memories'
  const projectPicker = (
    <MemoryProjectPicker
      id={projectInputId}
      value={choosingKnowledgeProject ? knowledgeProject : project}
      projects={projects}
      includeAll={choosingKnowledgeProject}
      disabled={busy}
      onChange={choosingKnowledgeProject ? (id) => changeKnowledgeFilters({ project: id }) : changeProject}
    />
  )

  return (
    <div className="@container/memory min-w-0 text-sm">
      <Tabs.Root value={page} onValueChange={(id) => changePage(id as Page)} className="grid min-w-0 gap-4">
        <div className="flex min-w-0 items-center justify-between gap-2 border-b border-border">
          <Tabs.List aria-label="记忆中心分类" className="flex min-w-0 gap-1 overflow-x-auto">
            {pages.map(({ id, label, icon: Icon }) => (
              <Tabs.Trigger
                key={id}
                value={id}
                disabled={busy}
                className="relative inline-flex min-h-10 items-center gap-1.5 whitespace-nowrap rounded-t-md border-b-2 border-transparent px-2.5 pb-1 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring data-[state=active]:border-foreground data-[state=active]:text-foreground @min-[460px]/memory:px-3.5"
              >
                <Icon aria-hidden="true" className="size-4 shrink-0" strokeWidth={1.75} />
                {label}
              </Tabs.Trigger>
            ))}
          </Tabs.List>
          <Button
            variant="ghost"
            size="icon-sm"
            title="刷新记忆中心"
            aria-label="刷新记忆中心"
            disabled={busy || Boolean(savingDirectory) || savingMaster}
            onClick={triggerRefresh}
          >
            <RefreshCw aria-hidden="true" />
          </Button>
        </div>
        {error && (
          <p
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-destructive/35 bg-destructive/8 px-3 py-2.5 text-destructive"
          >
            <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="rounded-lg border border-border bg-card px-3 py-2.5 text-muted-foreground">
            {notice}
          </p>
        )}
        <Tabs.Content value={page} className="grid min-w-0 gap-4 focus-visible:outline-2 focus-visible:outline-ring">
          {page === 'observations' && (
            <MemoryObservations
              key={runner}
              runner={runner}
              projects={projects}
              enabled={masterEnabled}
              enabling={savingMaster}
              enableError={masterSaveError}
              refresh={refresh}
              onEnable={() => void toggleMaster()}
            />
          )}
          {page === 'memories' && (
            <MemoriesTab
              recordListId={recordListId}
              knowledgeScope={knowledgeScope}
              projectPicker={projectPicker}
              currentKnowledgeScope={currentKnowledgeScope}
              projects={projects}
              state={state}
              query={query}
              busy={busy}
              activeSearch={activeSearch}
              recall={recall}
              memory={memory}
              revision={revision}
              memoryList={memoryList}
              visibleRecords={visibleRecords}
              visibleIndex={visibleIndex}
              hasMoreRecords={hasMoreRecords}
              onChangeFilters={changeKnowledgeFilters}
              onQueryChange={setQuery}
              onSearch={searchMemories}
              onClearSearch={() => setSearchResult(undefined)}
              onSetRecall={setRecall}
              onSetMemoryIndex={setMemoryIndex}
              onRun={run}
              onSelectMemory={selectMemory}
              onClearMemory={() => setMemory(undefined)}
              onReturnToList={(id) => returnToRecordList(id, 'memory', () => setMemory(undefined))}
              onNotice={setNotice}
            />
          )}
          {page === 'skills' && (
            <SkillsTab
              recordListId={recordListId}
              project={project}
              projectList={projectList}
              projectPicker={projectPicker}
              masterEnabled={masterEnabled}
              runner={runner}
              directories={directories?.items}
              skillList={skillList}
              skills={skills}
              skillIndex={skillIndex}
              selectedSkill={selectedSkill}
              installation={installation}
              skillTargets={skillTargets}
              busy={busy}
              onGoSettings={() => changePage('settings')}
              onSetSkillIndex={setSkillIndex}
              onOpenSkillTargets={() => setSkillTargetsOpen(true)}
              onRun={run}
              onSelectSkill={selectSkill}
              onSetInstallation={setInstallation}
              onReturnToList={(id) => returnToRecordList(id, 'skill', () => setSelectedSkill(undefined))}
              onNotice={setNotice}
            />
          )}
          {page === 'settings' && (
            <SettingsTab
              runner={runner}
              runnerName={runnerName}
              project={project}
              projectInputId={projectInputId}
              projectPicker={projectPicker}
              masterEnabled={masterEnabled}
              savingMaster={savingMaster}
              masterError={masterSaveError || masterLoadError}
              directories={directories}
              directorySaveError={directoryError?.runner === runner ? directoryError.message : undefined}
              savingDirectory={savingDirectory}
              jobList={jobList}
              jobs={jobs}
              jobIndex={jobIndex}
              status={status}
              outbox={outbox}
              busy={busy}
              onToggleMaster={() => void toggleMaster()}
              onToggleDirectory={(directory) => void toggleDirectory(directory)}
              onSetJobIndex={setJobIndex}
              onRun={run}
              onNotice={setNotice}
            />
          )}
        </Tabs.Content>
      </Tabs.Root>
    </div>
  )
}
