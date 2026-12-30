import assert from 'node:assert/strict'
import { faults, now, openFile, runners, sendEvent, sockets, summary, threadId } from './fixtures.mjs'
import { routeHttp, routeSocket } from './routes.mjs'

export async function checkInspectorSessionActivity(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 850 }, serviceWorkers: 'block' })
  const agy = {
    ...summary(runners[1]),
    id: 'agy:inspector-smoke',
    provider: 'antigravity',
    title: 'Antigravity 新会话',
    updatedAt: now - 60_000,
  }
  const history = Array.from({ length: 10 }, (_, index) => ({
    ...summary(runners[1]),
    id: `00000000-0000-4000-8000-00000000001${index}`,
    title: `较早的会话 ${index + 1}`,
  }))
  let discovered = false
  let buildLists = 0
  let localLists = 0
  try {
    await context.route(/\/(?:r\/[^/]+\/)?api\//, (route) => {
      const { pathname, searchParams } = new URL(route.request().url())
      if (searchParams.get('limit') === '80') {
        if (pathname === '/r/build/api/sessions') {
          buildLists++
          return route.fulfill({ json: { data: discovered ? [...history, agy] : history } })
        }
        if (pathname === '/r/local/api/sessions') localLists++
      }
      if (pathname === '/r/build/api/providers/antigravity/models') return route.fulfill({ json: { data: [] } })
      if (pathname === `/r/build/api/sessions/${encodeURIComponent(agy.id)}/open`) return route.fulfill({ json: agy })
      if (pathname === `/r/build/api/sessions/${encodeURIComponent(agy.id)}`)
        return route.fulfill({ json: { session: agy, turns: [] } })
      return routeHttp(route)
    })
    await context.routeWebSocket(/\/r\/[^/]+\/ws$/, routeSocket)
    const page = await context.newPage()
    page.setDefaultTimeout(8_000)
    page.on('pageerror', (error) => faults.push(error.message))
    await page.goto(`${origin}/workbench`)
    await page.getByRole('button', { name: '右侧检查器', exact: true }).click()
    const inspector = page.getByRole('complementary', { name: '检查器' })
    const active = inspector.getByRole('region', { name: '活跃 Agent' })
    const recent = inspector.getByRole('region', { name: '最近 Agent' })
    await recent.getByText('较早的会话 1', { exact: true }).waitFor()
    await recent
      .getByRole('button', { name: /较早的会话 1/ })
      .getByText('same-path', { exact: true })
      .waitFor()
    assert.equal(await recent.getByRole('listitem').count(), 8)
    const initialBuildLists = buildLists
    const initialLocalLists = localLists
    discovered = true
    sendEvent(sockets.get('build'), { kind: 'session.status', threadId: agy.id, status: 'working' })
    const activeAgy = active.getByRole('button', { name: new RegExp(`^${agy.title}`) })
    await activeAgy.locator('img[src*="antigravity.png"]').waitFor()
    await activeAgy.getByText('same-path', { exact: true }).waitFor()
    await activeAgy.click({ button: 'right' })
    await page.getByRole('menuitem', { name: '在左侧定位会话', exact: true }).waitFor()
    await page.keyboard.press('Escape')
    assert.equal(buildLists, initialBuildLists + 1)
    assert.equal(localLists, initialLocalLists)
    sendEvent(sockets.get('build'), { kind: 'session.status', threadId: agy.id, status: 'idle' })
    await activeAgy.waitFor({ state: 'hidden' })
    await recent.getByText(agy.title, { exact: true }).waitFor()
    await active.waitFor({ state: 'detached' })
    assert.equal(await inspector.getByText('待审批', { exact: true }).count(), 0)
    assert.equal(buildLists, initialBuildLists + 1)

    // In a 2-pane split (left chat, right file), selecting a session from Inspector
    // while the right file pane is focused must open in the focused right pane.
    const sidebar = page.getByRole('complementary', { name: '工作区侧边栏' })
    await sidebar.getByTitle('会话 · 本机', { exact: true }).click()
    const filePane = await openFile(page, sidebar, '本机', 'same.txt')
    await filePane.getByRole('button', { name: '编辑文件' }).waitFor()
    const slot = (index) => page.locator(`.workbench-pane[data-slot="${index}"]`)
    await slot(1).click()
    assert.equal(await slot(0).getAttribute('aria-label'), '会话 · 本机 · 本机')
    assert.equal(await slot(1).getAttribute('aria-label'), 'same.txt · 本机')
    assert.equal(await slot(1).getAttribute('data-focused'), 'true')
    await recent.getByRole('button', { name: new RegExp(agy.title) }).click()
    await slot(1).locator('textarea').waitFor()
    assert.equal(await slot(0).getAttribute('aria-label'), '会话 · 本机 · 本机')
    assert.equal(await slot(1).getAttribute('aria-label'), `${agy.title} · 构建机`)
    assert.equal(await slot(1).getAttribute('data-focused'), 'true')
  } finally {
    await context.close()
  }
}

export async function checkSessionFavorites(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 850 }, serviceWorkers: 'block' })
  const saved = new Map(
    runners.map((runner) => [runner.id, { ...summary(runner), title: `收藏测试 · ${runner.name}`, pinned: false }]),
  )
  const localTitle = saved.get('local').title
  const buildTitle = saved.get('build').title
  const renamedTitle = '已收藏的构建会话'
  let rejectDelete = true
  try {
    await context.route(/\/(?:r\/[^/]+\/)?api\//, (route) => {
      const { pathname, searchParams } = new URL(route.request().url())
      const match = /^\/r\/(local|build)\/api\/sessions(.*)$/.exec(pathname)
      if (!match) return routeHttp(route)
      const [, scope, suffix] = match
      const session = saved.get(scope)
      const method = route.request().method()
      if (suffix === '' && method === 'GET') {
        const archived = searchParams.get('archived') === 'true'
        return route.fulfill({ json: { data: session && Boolean(session.archived) === archived ? [session] : [] } })
      }
      if (suffix === `/${threadId}/open` && session) return route.fulfill({ json: session })
      if (suffix !== `/${threadId}` || !session) return routeHttp(route)
      if (method === 'PATCH') {
        const { name, ...change } = route.request().postDataJSON()
        saved.set(scope, { ...session, ...change, ...(name ? { title: name } : {}) })
        return route.fulfill({ json: { ok: true } })
      }
      if (method === 'DELETE') {
        assert.equal(scope, 'build')
        if (rejectDelete) return route.fulfill({ status: 409, json: { error: '会话正在运行' } })
        saved.delete(scope)
        return route.fulfill({ json: { ok: true } })
      }
      return route.fulfill({ json: { session, turns: [] } })
    })
    await context.routeWebSocket(/\/r\/[^/]+\/ws$/, routeSocket)
    const page = await context.newPage()
    page.setDefaultTimeout(8_000)
    page.on('pageerror', (error) => faults.push(error.message))
    await page.goto(`${origin}/workbench`)
    const sidebar = page.getByRole('complementary', { name: '工作区侧边栏' })
    const nav = page.getByRole('navigation', { name: '工作区导航' })
    const recent = page.getByRole('region', { name: '最近 Agent' })
    const menu = page.getByRole('menu', { name: '会话操作' })
    const favorites = sidebar.getByRole('region', { name: '收藏会话' })
    const recentRow = (title) => recent.getByRole('button', { name: new RegExp(title) })
    const favoriteRow = (title) => favorites.getByRole('button', { name: new RegExp(title) })
    const choose = async (row, action) => {
      await row.click({ button: 'right' })
      await menu.getByRole('menuitem', { name: action, exact: true }).click()
    }

    await sidebar.getByTitle(localTitle, { exact: true }).click()
    await page.getByRole('button', { name: '右侧检查器', exact: true }).click()
    await recentRow(buildTitle).click({ button: 'right' })
    assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), [
      '分屏打开',
      '在左侧定位会话',
      '标为未读',
      '重命名',
      '收藏',
      '备忘录',
      '置顶',
      '归档',
      '删除会话',
    ])
    await menu.getByRole('menuitem', { name: '分屏打开', exact: true }).click()
    await page
      .getByRole('region', { name: `${buildTitle} · 构建机`, exact: true })
      .locator('textarea')
      .waitFor()
    await choose(recentRow(buildTitle), '置顶')
    await sidebar.getByTitle(buildTitle, { exact: true }).getByLabel('已置顶').waitFor()
    await choose(recentRow(buildTitle), '收藏')
    await choose(sidebar.getByTitle(localTitle, { exact: true }), '收藏')

    await nav.getByRole('button', { name: '收藏', exact: true }).click()
    await favoriteRow(buildTitle).waitFor()
    await favoriteRow(localTitle).waitFor()
    await favoriteRow(buildTitle).getByText('same-path', { exact: true }).waitFor()
    assert.equal(await favorites.getByRole('listitem').count(), 2)
    await choose(favoriteRow(localTitle), '在左侧定位会话')
    await sidebar.getByTitle(localTitle, { exact: true }).waitFor()
    assert.equal(await sidebar.getByTitle(localTitle, { exact: true }).getAttribute('aria-current'), 'true')
    await sidebar.getByRole('button', { name: '构建机 的项目', exact: true }).click()
    await choose(recentRow(buildTitle), '在左侧定位会话')
    await sidebar.getByTitle(buildTitle, { exact: true }).waitFor()
    assert.equal(await sidebar.getByTitle(buildTitle, { exact: true }).getAttribute('aria-current'), 'true')
    await nav.getByRole('button', { name: '收藏', exact: true }).click()
    await choose(favoriteRow(buildTitle), '重命名')
    const rename = page.getByRole('dialog', { name: '重命名会话' })
    await rename.getByRole('textbox').fill(renamedTitle)
    await rename.getByRole('button', { name: '保存', exact: true }).click()
    await favoriteRow(renamedTitle).waitFor()
    await recentRow(renamedTitle).waitFor()

    await page.reload()
    await favoriteRow(localTitle).waitFor()
    await favoriteRow(renamedTitle).getByLabel('已置顶').waitFor()
    await choose(recentRow(renamedTitle), '归档')
    await recentRow(renamedTitle).waitFor({ state: 'hidden' })
    await choose(favoriteRow(renamedTitle), '取消归档')
    await recentRow(renamedTitle).waitFor()
    await choose(recentRow(renamedTitle), '取消置顶')
    await favoriteRow(renamedTitle).getByLabel('已置顶').waitFor({ state: 'hidden' })

    await choose(recentRow(renamedTitle), '删除会话')
    const confirmDelete = page.getByRole('button', { name: '确认删除', exact: true })
    await confirmDelete.click()
    await page.getByText('会话正在运行', { exact: true }).waitFor()
    await page.getByRole('button', { name: '取消', exact: true }).click()
    await favoriteRow(renamedTitle).waitFor()
    rejectDelete = false
    await choose(recentRow(renamedTitle), '删除会话')
    await confirmDelete.click()
    await confirmDelete.waitFor({ state: 'hidden' })
    await favoriteRow(renamedTitle).waitFor({ state: 'hidden' })
    await recentRow(renamedTitle).waitFor({ state: 'hidden' })
    assert.ok(saved.has('local'))

    await choose(favoriteRow(localTitle), '取消收藏')
    await favorites.getByText('在会话右键菜单中选择「收藏」', { exact: true }).waitFor()
    assert.ok(saved.has('local'))
    console.log('Inspector actions and scoped session favorites smoke passed.')
  } finally {
    await context.close()
  }
}
