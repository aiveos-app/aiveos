import assert from 'node:assert/strict'
import { faults, openFile, runners, selectLayout, summary } from './fixtures.mjs'
import { routeHttp, routeSocket } from './routes.mjs'

export async function checkMobileRunnerSwitch(browser, origin) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 820 },
    hasTouch: true,
    isMobile: true,
    serviceWorkers: 'block',
  })
  const opened = []
  const machines = [
    ...runners,
    ...Array.from({ length: 7 }, (_, i) => ({
      ...runners[0],
      id: `extra-${i}`,
      name: `备用${i}`,
      workbenchP2p: true,
    })),
  ]
  try {
    let failed = false
    await context.route(/\/(?:r\/[^/]+\/)?api\//, (route) => {
      const path = new URL(route.request().url()).pathname
      if (path === '/api/runners') {
        if (!failed) {
          failed = true
          return route.abort('connectionreset')
        }
        return route.fulfill({ json: { default: 'local', data: machines } })
      }
      return routeHttp(route)
    })
    await context.routeWebSocket(/\/r\/[^/]+\/ws$/, (route) => {
      opened.push(new URL(route.url()).pathname)
      route.onMessage((raw) => {
        if (JSON.parse(raw).type === 'ping') route.send(JSON.stringify({ type: 'pong' }))
      })
      route.send(JSON.stringify({ type: 'hello', subscribed: [] }))
    })
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    page.on('pageerror', (error) => faults.push(error.message))
    await page.goto(`${origin}/r/local/`)
    for (let i = 0; i < 8; i++) {
      const current = runners[i % 2]
      const next = runners[1 - (i % 2)]
      await page.getByText(`会话 · ${current.name}`, { exact: true }).waitFor()
      await page.getByRole('combobox', { name: /执行机器/ }).tap()
      await page.getByRole('option', { name: /备用6/ }).waitFor()
      await page.getByRole('option', { name: new RegExp(next.name) }).tap()
      await page.waitForURL(`${origin}/r/${next.id}/`)
    }
    await page.getByText('会话 · 本机', { exact: true }).waitFor()
    const header = page.locator('header')
    assert.equal(await header.getByRole('button', { name: '备忘录', exact: true }).count(), 0)
    await header.getByRole('button', { name: '更多列表操作' }).tap()
    await page.getByRole('menuitem', { name: '备忘录', exact: true }).tap()
    const memos = page.getByRole('dialog', { name: '全部备忘录', exact: true })
    await memos.getByRole('button', { name: '关闭' }).tap()
    await memos.waitFor({ state: 'hidden' })
    await header.getByRole('button', { name: '搜索会话' }).tap()
    await header.getByRole('searchbox', { name: '搜索会话标题' }).waitFor()
    assert.equal(
      opened.some((path) => path.includes('extra-')),
      false,
    )
    assert.deepEqual(
      opened,
      Array.from({ length: 9 }, (_, i) => `/r/${runners[i % 2].id}/ws`),
    )
    console.log('Mobile Runner switching passed with 9 online machines and an interrupted Hub read.')
  } finally {
    await context.close()
  }
}

export async function checkSplitPanes(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 960 }, serviceWorkers: 'block' })
  try {
    await context.route(/\/(?:r\/[^/]+\/)?api\//, (route) => routeHttp(route))
    await context.routeWebSocket(/\/r\/[^/]+\/ws$/, routeSocket)
    const page = await context.newPage()
    page.setDefaultTimeout(6000)
    page.on('pageerror', (error) => faults.push(error.message))
    await page.goto(origin)
    const sidebar = page.getByRole('complementary', { name: '工作区侧边栏' })
    const slot = (index) => page.locator(`.workbench-pane[data-slot="${index}"]`)
    const local = '会话 · 本机 · 本机'
    const build = '会话 · 构建机 · 构建机'
    const file = 'same.txt · 本机'
    const expectPanes = async (names, focus) => {
      await page.locator(`.workbench-panes[data-count="${names.length}"]`).waitFor()
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
      )
      for (const [i, name] of names.entries()) {
        assert.equal(await slot(i).getAttribute('aria-label'), name ?? `空白分屏 ${i + 1}`)
        assert.equal(await slot(i).getAttribute('data-focused'), String(i === focus))
      }
    }
    await sidebar.getByTitle('会话 · 本机', { exact: true }).click()
    await sidebar.getByRole('button', { name: '分屏打开 会话 · 构建机', exact: true }).click()
    await slot(1).locator('textarea').waitFor()
    await expectPanes([local, build], 1)
    for (let i = 0; i < 6; i++) {
      await sidebar.getByTitle(i % 2 ? '会话 · 构建机' : '会话 · 本机', { exact: true }).click()
      await expectPanes([local, build], i % 2)
    }
    await slot(0).getByRole('button', { name: '切换分屏 1 内容' }).click()
    await page.getByRole('menuitem', { name: '会话 · 构建机', exact: true }).click()
    await expectPanes([local, build], 1)
    await slot(0).locator('textarea').fill('左侧草稿')
    const editor = await openFile(page, sidebar, '本机', 'same.txt')
    await editor.getByText('本机 文件内容').waitFor()
    await expectPanes([file, build], 0)
    for (let i = 0; i < 4; i++) {
      await slot(0)
        .getByRole('tab', { name: i % 2 ? /same.txt/ : /会话 · 本机/ })
        .click()
      await expectPanes([i % 2 ? file : local, build], 0)
    }
    await slot(0).getByRole('button', { name: '关闭 same.txt', exact: true }).click()
    await expectPanes([local, build], 0)
    assert.equal(await slot(0).locator('textarea').inputValue(), '左侧草稿')
    await selectLayout(page, '四分屏')
    await slot(2).getByRole('button', { name: '切换分屏 3 内容' }).click()
    await page.getByRole('menuitem', { name: '浏览其他文件' }).click()
    await sidebar.getByRole('treeitem', { name: 'same.txt', exact: true }).click()
    await expectPanes([local, build, file, null], 2)
    await slot(1).getByRole('button', { name: '关闭 会话 · 构建机', exact: true }).click()
    await expectPanes([local, null, file, null], 1)
    await page.reload()
    await slot(0).locator('textarea').waitFor()
    await expectPanes([local, null, file, null], 1)
    await slot(1).getByRole('button', { name: '切换分屏 2 内容' }).click()
    await page.getByRole('menuitem', { name: '收起此分屏' }).click()
    await expectPanes([local, file, null], 1)
    assert.deepEqual(faults, [])
    console.log('Stable split slots, mixed tabs, focus, close and reload smoke passed.')
  } finally {
    await context.close()
  }
}

export async function checkTabScrolling(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 850 }, serviceWorkers: 'block' })
  const allSessions = Array.from({ length: 40 }, (_, index) => ({
    ...summary(runners[0]),
    id: `00000000-0000-4000-8000-${String(10 + index).padStart(12, '0')}`,
    title: `用于检查桌面工作台标签栏滚动位置的会话 ${index + 1}`,
  }))
  const sessions = [...allSessions.slice(0, 7), allSessions.at(-1)]
  try {
    await context.route(/\/(?:r\/[^/]+\/)?api\//, (route) => {
      const { pathname } = new URL(route.request().url())
      if (pathname === '/r/local/api/sessions') return route.fulfill({ json: { data: allSessions } })
      const [, id, action] = /^\/r\/local\/api\/sessions\/([^/]+)(\/open)?$/.exec(pathname) ?? []
      const session = allSessions.find((entry) => entry.id === id)
      if (!session) return routeHttp(route)
      return route.fulfill({ json: action ? session : { session, turns: [] } })
    })
    await context.routeWebSocket(/\/r\/[^/]+\/ws$/, routeSocket)
    const page = await context.newPage()
    page.setDefaultTimeout(6000)
    page.on('pageerror', (error) => faults.push(error.message))
    await page.goto(origin, { timeout: 30_000 })

    const sidebar = page.getByRole('complementary', { name: '工作区侧边栏' })
    const bar = page.locator('.workbench-pane[data-slot="0"] .workbench-tabs')
    const list = bar.getByRole('tablist')
    const selectFromSidebar = (session) => sidebar.getByTitle(session.title, { exact: true }).click()
    const selectedTab = (session) => list.getByRole('tab', { name: new RegExp(session.title), selected: true })
    const position = () =>
      list.evaluate((tablist) => {
        const viewport = tablist.parentElement
        const bounds = viewport.getBoundingClientRect()
        const active = tablist.querySelector('[aria-selected="true"]').getBoundingClientRect()
        return {
          offset: viewport.scrollLeft,
          leftGap: active.left - bounds.left,
          rightGap: bounds.right - active.right,
        }
      })
    for (const session of sessions) await selectFromSidebar(session)
    await selectFromSidebar(sessions[0])
    await selectedTab(sessions[0]).waitFor()

    await bar.hover()
    await page.mouse.wheel(0, 8000)
    await page.waitForFunction(() => {
      const viewport = document.querySelector('.workbench-tabs [role="tablist"]')?.parentElement
      return viewport?.scrollLeft > 0 && viewport.scrollLeft + viewport.clientWidth >= viewport.scrollWidth - 1
    })
    const before = await position()
    assert.ok(before.leftGap < 0, 'Manually scrolling can move the active tab out of view')
    const visibleSession = sessions.at(-2)
    await list.getByRole('tab', { name: new RegExp(visibleSession.title) }).click()
    await selectedTab(visibleSession).waitFor()
    assert.equal((await position()).offset, before.offset, 'Activating a fully visible tab preserves the scroll offset')

    await selectFromSidebar(sessions[0])
    await selectedTab(sessions[0]).waitFor()
    const left = await position()
    assert.ok(left.offset < before.offset && Math.abs(left.leftGap) <= 1, 'Reveals a hidden tab along the left edge')
    const last = sessions.at(-1)
    await selectFromSidebar(last)
    await selectedTab(last).waitFor()
    const right = await position()
    assert.ok(right.offset > left.offset && Math.abs(right.rightGap) <= 1, 'Reveals a hidden tab along the right edge')

    await page.setViewportSize({ width: 1280, height: 460 })
    const sessionList = sidebar.getByRole('region', { name: '会话列表', exact: true })
    const locatedSession = sidebar.getByTitle(last.title, { exact: true })
    await sessionList.evaluate((element) => (element.scrollTop = 0))
    const beforeReveal = await bar.boundingBox()
    const beforeRevealOffset = (await position()).offset
    const locateSession = async () => {
      await selectedTab(last).click({ button: 'right' })
      await page.getByRole('menuitem', { name: '在左侧定位会话', exact: true }).click()
    }
    await locateSession()
    await page.waitForFunction(() => document.querySelector('[aria-label="会话列表"]')?.scrollTop > 0)
    assert.equal((await bar.boundingBox()).y, beforeReveal.y, 'Locating a session keeps the tab bar in view')
    assert.equal((await position()).offset, beforeRevealOffset, 'Locating a session preserves horizontal tab scroll')
    const listBounds = await sessionList.boundingBox()
    const rowBounds = await locatedSession.boundingBox()
    assert.ok(rowBounds.y >= listBounds.y && rowBounds.y + rowBounds.height <= listBounds.y + listBounds.height)

    const firstHighlight = await locatedSession.evaluateHandle((row) =>
      row.getAnimations().find((animation) => animation.id === 'workbench-session-reveal'),
    )
    await firstHighlight.evaluate((animation) => animation.pause())
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await locateSession()
    await page.waitForFunction(
      (animation) =>
        animation.playState === 'idle' &&
        animation.effect.target.getAnimations().some(({ id }) => id === 'workbench-session-reveal'),
      firstHighlight,
    )
    await firstHighlight.dispose()
    assert.equal(
      await locatedSession.evaluate((row) => {
        const animation = row.getAnimations().find(({ id }) => id === 'workbench-session-reveal')
        const frames = animation?.effect.getKeyframes()
        return Boolean(frames?.length && frames[0].backgroundColor === frames.at(-1).backgroundColor)
      }),
      true,
      'Repeated location highlights the row with a steady color in reduced-motion mode',
    )
    assert.deepEqual(faults, [])
    console.log('Workbench tab scrolling and sidebar session reveal smoke passed.')
  } finally {
    await context.close()
  }
}
