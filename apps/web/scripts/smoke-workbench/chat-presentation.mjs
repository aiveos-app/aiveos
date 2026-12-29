import assert from 'node:assert/strict'
import { faults, item, runners, sendEvent, sockets, summary, threadId } from './fixtures.mjs'
import { routeHttp, routeSocket } from './routes.mjs'

export async function checkTurnFork(browser, origin, width) {
  const context = await browser.newContext({ viewport: { width, height: 850 }, serviceWorkers: 'block' })
  const branchId = '00000000-0000-4000-8000-000000000003'
  const source = { ...summary(runners[1]), contextWindow: 475_000 }
  const branch = { ...source, id: branchId, title: `${source.title} 分支` }
  const history = ['first', 'later'].map((id) => ({
    id: `turn-${id}`,
    status: 'completed',
    items: [
      item(`prompt-${id}`, 'user', `问题 ${id}`),
      { ...item(`progress-${id}`, 'assistant', '正在检查'), phase: 'commentary' },
      { ...item(`reply-${id}`, 'assistant', `回应 ${id}`), phase: 'final_answer' },
    ],
  }))
  let requests = 0
  let releaseBranch
  const branchResponse = new Promise((resolve) => {
    releaseBranch = resolve
  })
  try {
    await context.route(/\/(?:r\/[^/]+\/)?api\//, async (route) => {
      const path = new URL(route.request().url()).pathname
      const base = '/r/build/api/sessions/'
      if (path === `${base}${threadId}`) {
        return route.fulfill({ json: { session: source, turns: history, canForkFromTurn: true } })
      }
      if (path === `${base}${threadId}/fork-turn`) {
        assert.equal(route.request().method(), 'POST')
        assert.deepEqual(route.request().postDataJSON(), { turnId: 'turn-first' })
        if (requests++ === 0) return route.fulfill({ status: 409, json: { message: '请重试' } })
        await branchResponse
        return route.fulfill({ status: 201, json: branch })
      }
      if (path === `${base}${branchId}/open`) return route.fulfill({ json: branch })
      if (path === `${base}${branchId}`) {
        return route.fulfill({ json: { session: branch, turns: history.slice(0, 1), canForkFromTurn: true } })
      }
      if (path === '/r/build/api/agent-profiles')
        return route.fulfill({ json: { data: { codex: [] }, active: { codex: null } } })
      return routeHttp(route)
    })
    await context.routeWebSocket(/\/r\/[^/]+\/ws$/, routeSocket)
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)
    page.on('pageerror', (error) => faults.push(error.message))
    await page.goto(`${origin}/r/build/chat/${threadId}`)
    const action = page.getByRole('button', { name: '从此处创建分支', exact: true }).first()
    await action.waitFor()
    const sidebar = page.getByRole('complementary', { name: '工作区侧边栏' })
    const inspector = page.getByRole('complementary', { name: '检查器' })
    const inspectorToggle = page.getByRole('button', { name: '右侧检查器', exact: true })
    const recent = inspector.getByRole('region', { name: '最近 Agent' })
    const sidebarBranch = sidebar.getByTitle(branch.title, { exact: true })
    const inspectorBranch = recent.getByRole('button', { name: new RegExp(branch.title) })
    if (width === 1440) {
      await sidebar.getByTitle(source.title, { exact: true }).waitFor()
      if (!(await inspector.isVisible())) await inspectorToggle.click()
      await recent.getByText(source.title, { exact: true }).waitFor()
      assert.equal(await page.getByText('— / 475k', { exact: true }).count(), 0)
      await page.getByRole('button', { name: '更多会话操作', exact: true }).click()
      await page.getByRole('menuitem', { name: '会话运行信息', exact: true }).click()
      const info = page.getByRole('dialog', { name: '会话运行信息', exact: true })
      const usage = info.getByRole('region', { name: '上下文用量', exact: true })
      await usage.getByText('— / 475k', { exact: true }).waitFor()
      sendEvent(sockets.get('build'), {
        kind: 'usage.updated',
        threadId,
        usage: { promptTokens: 402_000, cachedTokens: 201_000, outputTokens: 400, reasoningOutputTokens: 50 },
      })
      await usage.getByText('85% · 402k / 475k', { exact: true }).waitFor()
      assert.equal(await usage.getByText('201k · 50%', { exact: true }).count(), 1)
      await page.keyboard.press('Escape')
      await info.waitFor({ state: 'hidden' })
      assert.equal(await page.getByText('85% · 402k / 475k', { exact: true }).count(), 0)
    }
    assert.equal(
      await action.evaluate((button) => button.nextElementSibling?.getAttribute('aria-label')),
      '复制最终回答',
    )
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { value: undefined })
      const target = document.createElement('textarea')
      target.id = 'fixture-chat-paste-target'
      document.body.append(target)
    })
    const pasteTarget = page.locator('#fixture-chat-paste-target')
    await page.getByRole('button', { name: '复制最终回答', exact: true }).first().click()
    await page.getByRole('button', { name: '已复制', exact: true }).waitFor()
    await pasteTarget.press('ControlOrMeta+v')
    assert.equal(await pasteTarget.inputValue(), '回应 first')
    await pasteTarget.fill('')
    await page.getByRole('button', { name: '复制消息', exact: true }).first().click()
    await pasteTarget.press('ControlOrMeta+v')
    assert.equal(await pasteTarget.inputValue(), '问题 first')
    await pasteTarget.evaluate((target) => target.remove())
    await page.getByRole('button', { name: '存为备忘录', exact: true }).first().click()
    // The mock vault is locked. Check the draft supplied to the sheet before unlocking.
    const draft = await page.evaluate(async () => {
      const { useMemoStore } = await import('/src/lib/memos.ts')
      return useMemoStore.getState().sheet
    })
    assert.equal(draft.mode, 'create')
    assert.equal(draft.initialContent, '回应 first')
    await page.keyboard.press('Escape')
    const dialog = page.getByRole('dialog', { name: '创建会话分支', exact: true })
    const confirm = dialog.getByRole('button', { name: '确认创建', exact: true })
    await action.click()
    await dialog.waitFor()
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(requests, 0)
    await action.click()
    await confirm.click()
    await dialog.getByRole('alert').getByText('创建分支失败：请重试', { exact: true }).waitFor()
    await confirm.click()
    const pending = dialog.getByRole('button', { name: '正在创建分支…', exact: true })
    await pending.waitFor()
    assert.equal(await pending.isDisabled(), true)
    await page.keyboard.press('Escape')
    assert.equal(await dialog.isVisible(), true)
    releaseBranch()
    await page.waitForURL(new RegExp(`/chat/${branchId}(?:$|[?#])`))
    await dialog.waitFor({ state: 'hidden' })
    await page.getByText('回应 first', { exact: true }).filter({ visible: true }).waitFor()
    assert.equal(await page.getByText('回应 later', { exact: true }).filter({ visible: true }).count(), 0)
    assert.equal(requests, 2)
    if (width === 1440) {
      await sidebarBranch.waitFor()
      await inspectorBranch.waitFor()
      assert.equal(await sidebarBranch.getAttribute('aria-current'), 'true')
      assert.equal(await inspectorBranch.getAttribute('aria-current'), 'true')
      await inspectorToggle.click()
      await inspectorToggle.click()
      await inspectorBranch.waitFor()
    }
    await page.waitForLoadState('networkidle')
  } finally {
    releaseBranch()
    await context.close()
  }
}

export async function checkMobileChatPresentation(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 320, height: 720 }, serviceWorkers: 'block' })
  const session = {
    ...summary(runners[1]),
    title: '检查已经上线的工作台功能和移动端长标题布局',
    cwd: 'D:\\code\\dyb\\vibemobile',
    contextWindow: 475_000,
  }
  const items = [
    item('mobile-prompt', 'user', '检查移动端布局'),
    ...Array.from({ length: 10 }, (_, index) => ({
      kind: 'reasoning',
      id: `thought-${index}`,
      summary: ['Reviewing the transcript'],
      content: [],
    })),
    ...Array.from({ length: 15 }, (_, index) => ({
      kind: 'command',
      id: `command-${index}`,
      status: 'done',
      command: `npm run check-${index}`,
      output: 'fixture output',
      exitCode: index < 2 ? 1 : 0,
    })),
    ...Array.from({ length: 2 }, (_, index) => ({
      kind: 'fileChange',
      id: `edit-${index}`,
      status: index === 0 ? 'failed' : 'done',
      changes: [],
    })),
    {
      kind: 'tool',
      id: 'failed-edit',
      name: 'edit_file',
      label: '编辑文件',
      title: 'app.ts · /src',
      status: 'failed',
      output: 'File is locked',
    },
    { kind: 'webSearch', id: 'search', status: 'done', query: 'layout' },
    { kind: 'tool', id: 'skill', status: 'done', name: 'Skill', title: 'layout' },
    { kind: 'tool', id: 'tool', status: 'done', name: 'Other', title: 'layout' },
    { kind: 'tool', id: 'read', status: 'done', name: 'Read', title: 'file', input: { file_path: '/src/app.ts' } },
    item('mobile-answer', 'assistant', '布局检查完成'),
  ]
  try {
    await context.route(/\/(?:r\/[^/]+\/)?api\//, (route) => {
      const { pathname } = new URL(route.request().url())
      const base = `/r/build/api/sessions/${threadId}`
      if (pathname === `${base}/open`) return route.fulfill({ json: session })
      if (pathname === base)
        return route.fulfill({ json: { session, turns: [{ id: 'mobile', status: 'completed', items }] } })
      if (pathname === '/r/build/api/agent-profiles') {
        return route.fulfill({
          json: { data: { codex: [{ id: 'fixture', name: '测试供应商' }] }, active: { codex: 'fixture' } },
        })
      }
      return routeHttp(route)
    })
    await context.routeWebSocket(/\/r\/[^/]+\/ws$/, routeSocket)
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)
    page.on('pageerror', (error) => faults.push(error.message))
    await page.goto(`${origin}/r/build/chat/${threadId}`)

    const counters = page.getByRole('button', { name: /10 思考.*15 命令.*2 次改动.*2 工具$/ })
    await counters.waitFor()
    assert.equal(await counters.getByText(/\d+失败/).count(), 0)
    const countersTitle = counters.getByTitle(/10.*思考/)
    assert.ok(await countersTitle.evaluate((element) => element.scrollWidth <= element.clientWidth))
    assert.equal(await page.getByTitle(session.title, { exact: true }).isVisible(), true)
    assert.equal(await page.getByTitle(session.cwd, { exact: true }).innerText(), '构建机 · vibemobile')
    assert.equal(await page.getByText('已完成', { exact: true }).isVisible(), true)
    const failedEdit = page.getByRole('button', { name: /编辑文件.*app\.ts.*失败/ })
    assert.equal(await failedEdit.count(), 0)
    await counters.click()
    assert.equal(await page.getByText('Exit 1', { exact: true }).count(), 2)
    await failedEdit.click()
    await page.getByText('File is locked', { exact: true }).waitFor()
    await counters.click()

    const socket = sockets.get('build')
    sendEvent(socket, {
      kind: 'usage.updated',
      threadId,
      turnId: 'mobile',
      usage: {
        promptTokens: 138_000,
        cachedTokens: 0,
        outputTokens: 400,
        reasoningOutputTokens: 0,
        contextWindow: 475_000,
      },
    })
    sendEvent(socket, {
      kind: 'diff.updated',
      threadId,
      turnId: 'mobile',
      diff: '--- a/file.txt\n+++ b/file.txt\n@@ -1 +1 @@\n-old\n+new',
    })
    assert.equal(await page.getByRole('button', { name: '查看上下文用量', exact: true }).count(), 0)
    assert.equal(await page.getByRole('button', { name: '查看改动', exact: true }).count(), 0)
    const more = page.getByRole('button', { name: '更多会话操作', exact: true })
    await more.click()
    await page.getByRole('menuitem', { name: '显示设置', exact: true }).waitFor()
    await page.getByRole('menuitem', { name: '会话运行信息', exact: true }).click()
    const info = page.getByRole('dialog', { name: '会话运行信息', exact: true })
    await info.getByText('测试供应商', { exact: true }).waitFor()
    const usage = info.getByRole('region', { name: '上下文用量', exact: true })
    await usage.getByText('29% · 138k / 475k', { exact: true }).waitFor()
    assert.match(
      await usage.locator('[aria-hidden]').evaluate((element) => getComputedStyle(element).backgroundImage),
      /29%/,
    )
    assert.equal(await info.getByRole('button', { name: '下载会话 Markdown', exact: true }).isVisible(), true)
    await info.getByRole('button', { name: '关闭', exact: true }).click()
    await more.click()
    await page.getByRole('menuitem', { name: '查看改动', exact: true }).click()
    await page.getByText('本轮文件改动', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false)
  } finally {
    await context.close()
  }
}
