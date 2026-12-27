import assert from 'node:assert/strict'
import { faults } from './fixtures.mjs'
import { routeHttp, routeSocket } from './routes.mjs'

export async function checkMemoryExperienceFilters(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 850 }, serviceWorkers: 'block' })
  const projects = [
    { id: 'memory-alpha', name: '记忆项目甲' },
    { id: 'memory-beta', name: '记忆项目乙' },
  ]
  const memories = [
    { id: 'alpha-active', title: '甲项目生效经验', status: 'active', project: 'memory-alpha' },
    { id: 'beta-active', title: '乙项目生效经验', status: 'active', project: 'memory-beta' },
    { id: 'beta-archived', title: '乙项目归档经验', status: 'archived', project: 'memory-beta' },
  ].map(({ id, title, status, project }) => ({
    id,
    title,
    status,
    summary: `${title}摘要`,
    type: 'lesson',
    scope: { kind: 'project', project_id: project },
  }))
  const memorySettingsUrl = `${origin}/settings?runner=local&section=memory`
  const memoryListPath = '/api/memory/memories'
  function waitForMemoryList(page) {
    return page.waitForResponse((response) => new URL(response.url()).pathname === memoryListPath)
  }
  async function assertFilters(response, project, status) {
    const params = new URL((await response).url()).searchParams
    assert.equal(params.get('kind'), 'project')
    assert.equal(params.get('project_id'), project)
    assert.equal(params.get('status'), status)
  }
  async function chooseFilter(page, name, option) {
    await page.getByRole('combobox', { name, exact: true }).click()
    await page.getByRole('option', { name: option, exact: true }).click()
  }
  function memoryTab(page, name) {
    return page.getByRole('tablist', { name: '记忆中心分类' }).getByRole('tab', { name, exact: true })
  }
  function memoryList(page) {
    return page.getByRole('list', { name: '经验列表' })
  }
  try {
    await context.route(/\/(?:r\/[^/]+\/)?api\//, (route) => {
      const { pathname, searchParams } = new URL(route.request().url())
      if (pathname === '/api/memory/availability')
        return route.fulfill({ json: { enabled: true, defaultRunner: 'local' } })
      if (pathname === '/api/memory/enabled') return route.fulfill({ json: { enabled: true } })
      if (pathname === '/api/memory/projects')
        return route.fulfill({ json: { items: projects, total: projects.length } })
      if (pathname === '/api/memory/project-directories' || pathname === '/api/memory/observations')
        return route.fulfill({ json: { items: [], total: 0 } })
      if (pathname === memoryListPath) {
        const project = searchParams.get('project_id')
        const status = searchParams.get('status')
        const items = memories.filter(
          (memory) => (!project || memory.scope.project_id === project) && (!status || memory.status === status),
        )
        return route.fulfill({ json: { items, total: items.length } })
      }
      return routeHttp(route)
    })
    await context.routeWebSocket(/\/r\/[^/]+\/ws$/, routeSocket)
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)
    page.on('pageerror', (error) => faults.push(error.message))
    await page.goto(memorySettingsUrl)

    const initialList = waitForMemoryList(page)
    await memoryTab(page, '经验').click()
    await assertFilters(initialList, null, null)
    const projectFilter = page.getByRole('combobox', { name: '查看项目', exact: true })
    const statusFilter = page.getByRole('combobox', { name: '记忆状态', exact: true })
    await projectFilter.getByText('全部项目', { exact: true }).waitFor()
    await statusFilter.getByText('全部状态', { exact: true }).waitFor()
    for (const { summary } of memories) await memoryList(page).getByText(summary, { exact: true }).waitFor()

    const filteredProject = waitForMemoryList(page)
    await chooseFilter(page, '查看项目', '记忆项目乙')
    await assertFilters(filteredProject, 'memory-beta', null)
    const filteredStatus = waitForMemoryList(page)
    await chooseFilter(page, '记忆状态', '已归档')
    await assertFilters(filteredStatus, 'memory-beta', 'archived')
    await memoryList(page).getByText('乙项目归档经验摘要', { exact: true }).waitFor()
    assert.equal(await memoryList(page).getByRole('listitem').count(), 1)

    await memoryTab(page, '会话记录').click()
    const restoredList = waitForMemoryList(page)
    await memoryTab(page, '经验').click()
    await assertFilters(restoredList, 'memory-beta', 'archived')
    await projectFilter.getByText('记忆项目乙', { exact: true }).waitFor()
    await statusFilter.getByText('已归档', { exact: true }).waitFor()

    const secondPage = await context.newPage()
    secondPage.setDefaultTimeout(12_000)
    secondPage.on('pageerror', (error) => faults.push(error.message))
    const persistedList = waitForMemoryList(secondPage)
    await secondPage.goto(memorySettingsUrl)
    await memoryTab(secondPage, '经验').click()
    await assertFilters(persistedList, 'memory-beta', 'archived')
    await secondPage
      .getByRole('combobox', { name: '查看项目', exact: true })
      .getByText('记忆项目乙', { exact: true })
      .waitFor()
    await secondPage
      .getByRole('combobox', { name: '记忆状态', exact: true })
      .getByText('已归档', { exact: true })
      .waitFor()

    const syncedList = waitForMemoryList(page)
    await chooseFilter(secondPage, '记忆状态', '全部状态')
    await assertFilters(syncedList, 'memory-beta', null)
    await statusFilter.getByText('全部状态', { exact: true }).waitFor()
    await memoryList(page).getByText('乙项目生效经验摘要', { exact: true }).waitFor()
  } finally {
    await context.close()
  }
}
