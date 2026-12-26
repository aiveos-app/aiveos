/** Browser smoke test for the Hub workbench with two independent mock runners.
 * Run from the repo root: node apps/web/scripts/smoke-workbench.mjs
 */
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { createServer } from 'vite'

const threadId = '00000000-0000-4000-8000-000000000001'
const newThreadId = '00000000-0000-4000-8000-000000000002'
const requestId = 'approval-shared'
const cwd = '/repos/same-path'
const emptyProjectCwd = 'D:\\workspaces\\empty-project'
const singleRunnerName = '独立构建机'
const filePath = `${cwd}/same.txt`
const imagePath = `${cwd}/same.png`
const recordingReportPath = '/mnt/data/recording-demo.html'
const recordingReport = '<!doctype html><h1>录制样例报告</h1>'
const imageBytes = readFileSync(new URL('../public/icon-192.png', import.meta.url))
const now = Date.now()
const runners = [
  { id: 'local', name: '本机', online: true, lastSeen: null },
  { id: 'build', name: '构建机', online: true, lastSeen: null, managed: true },
]
const turns = new Map(runners.map(({ id }) => [id, []]))
const sockets = new Map()
const sent = []
const terminalEvents = new EventEmitter()
const terminalInputs = []
const fileSaves = []
const fileContents = new Map(runners.map(({ id, name }) => [id, `${name} 文件内容`]))
const faults = []
const searches = []
const creations = new Map()
const pins = new Map()
const titles = new Map()
const runnerNames = new Map()

function summary(runner) {
  return {
    id: threadId,
    provider: 'codex',
    title: titles.get(runner.id) ?? `会话 · ${runner.name}`,
    preview: '',
    cwd,
    model: 'codex-mock',
    status: 'idle',
    createdAt: now,
    updatedAt: now,
    needsAttention: false,
    pinned: pins.get(runner.id) ?? false,
  }
}

function item(id, role, text) {
  return { kind: 'message', id, role, text, status: 'completed' }
}

function sendEvent(route, event) {
  route.send(JSON.stringify({ type: 'event', event }))
}

async function routeHttp(route, mode = 'multi', settings) {
  const { pathname, searchParams } = new URL(route.request().url())
  if (settings) settings.requests.push(`${route.request().method()} ${pathname}`)
  if (pathname === '/api/hub') {
    return mode === 'standalone'
      ? route.fulfill({ status: 404, json: { error: 'not_found' } })
      : route.fulfill({ json: { mode: 'hub' } })
  }
  if (pathname === '/api/auth/mode') return route.fulfill({ json: { authDisabled: mode === 'multi' } })
  if (pathname === '/api/auth/me') return route.fulfill({ json: { authenticated: true } })
  if (pathname === '/api/auth/logout-all' && settings) return route.fulfill({ json: { ok: true } })
  if (pathname === '/api/runners') {
    if (settings && route.request().method() === 'POST') {
      const { name } = route.request().postDataJSON()
      settings.addedRunner = { id: 'install-fixture', name, online: false, managed: true, lastSeen: null }
      return route.fulfill({ status: 201, json: { ...settings.addedRunner, token: 'x'.repeat(48) } })
    }
    if (mode === 'single') {
      return route.fulfill({ json: { default: 'local', data: [{ ...runners[0], name: singleRunnerName }] } })
    }
    const data = (settings?.removedBuild ? runners.slice(0, 1) : runners).map((runner) => ({
      ...runner,
      name: runnerNames.get(runner.id) ?? runner.name,
    }))
    return route.fulfill({
      json: { default: 'local', data: settings?.addedRunner ? [...data, settings.addedRunner] : data },
    })
  }
  const runnerToRename = /^\/api\/runners\/(local|build)$/.exec(pathname)?.[1]
  if (runnerToRename && route.request().method() === 'PATCH') {
    const { name } = route.request().postDataJSON()
    if (name === '保存失败') return route.fulfill({ status: 500, json: { error: 'runner_store_unwritable' } })
    runnerNames.set(runnerToRename, name)
    return route.fulfill({ json: { id: runnerToRename, name } })
  }
  if (pathname === '/api/runners/build' && settings && route.request().method() === 'DELETE') {
    settings.removedBuild = true
    return route.fulfill({ json: { ok: true } })
  }
  if (pathname === '/api/system/update') {
    return route.fulfill({ json: { scope: mode === 'standalone' ? 'standalone' : 'hub', supported: false } })
  }

  const [, id, endpoint] =
    mode === 'standalone' ? ['', 'local', pathname] : (/^\/r\/([^/]+)(\/api\/.*)$/.exec(pathname) ?? [])
  const runner = runners.find((entry) => entry.id === id)
  if (!runner) {
    faults.push(`Unexpected HTTP ${route.request().method()} ${pathname}`)
    return route.fulfill({ status: 404, json: { error: 'not_found' } })
  }
  if (!runner.online) return route.fulfill({ status: 503, json: { error: 'runner_offline' } })
  if (endpoint === '/api/system/update') return route.fulfill({ json: { scope: 'runner', supported: false } })
  if (endpoint === '/api/agents') return route.fulfill({ json: { data: [] } })
  if (endpoint === '/api/health' && (settings || mode === 'single')) {
    const status = id === 'build' && settings ? settings.buildHealth : 200
    if (status !== 200) {
      return route.fulfill({ status, json: { error: status === 503 ? 'runner_offline' : 'fixture_health_failed' } })
    }
    return route.fulfill({
      json: {
        ok: true,
        uptime: 60,
        build: { version: `fixture-${id}`, commit: null, dirty: false, builtAt: null },
        buildOnDisk: null,
        providers: [],
        roots: [cwd],
        terminal: { enabled: true },
      },
    })
  }
  if (endpoint === '/api/projects') {
    const data = [{ id: 'same-id', name: '项目', path: cwd, isGitRepo: true }]
    if (id === 'build') data.push({ id: 'empty-project', name: '空项目', path: emptyProjectCwd, isGitRepo: false })
    return route.fulfill({ json: { data } })
  }
  if (endpoint === '/api/sessions') {
    if (route.request().method() === 'POST') {
      const options = route.request().postDataJSON()
      const session = { ...summary(runner), id: newThreadId, title: `新会话 · ${runner.name}`, cwd: options.cwd }
      creations.set(id, { options, session })
      return route.fulfill({ status: 201, json: session })
    }
    const search = searchParams.get('search') ?? ''
    if (search) searches.push({ runner: id, search })
    const sessions = [mode === 'single' ? { ...summary(runner), cwd: 'D:\\workspaces\\same-path\\' } : summary(runner)]
    const created = creations.get(id)
    if (created) sessions.push(created.session)
    return route.fulfill({ json: { data: sessions.filter(({ title }) => title.includes(search)) } })
  }
  if (endpoint === `/api/sessions/${threadId}/open`) return route.fulfill({ json: summary(runner) })
  if (endpoint === `/api/sessions/${threadId}`) {
    if (route.request().method() === 'PATCH') {
      const { name, pinned } = route.request().postDataJSON()
      if (name === '保存会话失败') return route.fulfill({ status: 500, json: { error: '无法保存会话名称' } })
      if (typeof name === 'string') titles.set(id, name)
      else {
        assert.equal(typeof pinned, 'boolean')
        pins.set(id, pinned)
      }
      return route.fulfill({ json: { ok: true } })
    }
    return route.fulfill({ json: { session: summary(runner), turns: turns.get(id) } })
  }
  const created = creations.get(id)
  if (created && endpoint === `/api/sessions/${newThreadId}/open`) return route.fulfill({ json: created.session })
  if (created && endpoint === `/api/sessions/${newThreadId}`)
    return route.fulfill({ json: { session: created.session, turns: [] } })
  if (endpoint === '/api/providers/antigravity/quota')
    return route.fulfill({
      json: {
        data: {
          updatedAt: Date.now(),
          windows: [
            { group: 'Gemini', models: ['Gemini Mock'], label: '每周', remaining: 82 },
            { group: 'Other', models: ['Gemini Second'], label: '每周', remaining: 19 },
          ],
        },
      },
    })
  if (endpoint === '/api/providers/claude/quota') return route.fulfill({ json: { data: null } })
  if (endpoint === '/api/providers/codex/quota')
    return route.fulfill({
      json: {
        data: {
          updatedAt: Date.now(),
          windows: [
            { minutes: 300, remaining: 87 },
            { minutes: 10080, remaining: route.request().url().includes('refresh=1') ? 17 : 28 },
          ],
        },
      },
    })
  if (endpoint === '/api/providers/codex/models')
    return route.fulfill({ json: { data: [{ id: 'codex-mock', displayName: 'Codex mock', efforts: [] }] } })
  if (mode === 'single' && endpoint === '/api/agent-profiles')
    return route.fulfill({ json: { data: { opencode: [] }, active: { opencode: null } } })
  if (mode === 'single' && endpoint === '/api/providers')
    return route.fulfill({
      json: { default: 'opencode', data: [{ id: 'opencode', displayName: 'OpenCode', available: false }] },
    })
  if (endpoint === '/api/providers')
    return route.fulfill({ json: { default: 'codex', data: [{ id: 'codex', name: 'Codex', available: true }] } })
  if (endpoint === '/api/files/locations') return route.fulfill({ json: { data: [] } })
  if (endpoint === '/api/files') {
    if (id === 'build' && searchParams.get('path') === emptyProjectCwd) {
      return route.fulfill({ json: { data: [] } })
    }
    assert.equal(searchParams.get('path'), cwd)
    return route.fulfill({
      json: {
        data: [
          { name: 'same.txt', path: filePath, type: 'file' },
          { name: 'same.png', path: imagePath, type: 'file' },
          ...(searchParams.get('hidden') === 'true'
            ? [
                { name: '.gitignore', path: `${cwd}/.gitignore`, type: 'file' },
                { name: '.github', path: `${cwd}/.github`, type: 'directory' },
              ]
            : []),
        ],
      },
    })
  }
  if (endpoint === '/api/files/image') {
    assert.equal(searchParams.get('path'), imagePath)
    return route.fulfill({ contentType: 'image/png', body: imageBytes })
  }
  if (endpoint === '/api/files/diff') {
    assert.equal(searchParams.get('path'), filePath)
    const diff = [
      'diff --git a/same.txt b/same.txt',
      '--- a/same.txt',
      '+++ b/same.txt',
      '@@ -1 +1 @@',
      '-原文件内容',
      `+${runner.name} 的文件改动`,
    ].join('\n')
    return route.fulfill({ json: { diff } })
  }
  if (endpoint === '/api/files/content') {
    if (route.request().method() === 'PUT') {
      const { path, text } = route.request().postDataJSON()
      assert.equal(path, filePath)
      fileSaves.push({ runner: id, text })
      fileContents.set(id, text)
    } else {
      assert.equal(searchParams.get('path'), filePath)
    }
    const text = fileContents.get(id)
    return route.fulfill({ json: { path: filePath, text, truncated: false, bytes: Buffer.byteLength(text), rev: id } })
  }
  if (endpoint === '/api/features')
    return route.fulfill({ json: { terminal: true, terminalReason: null, terminalShells: ['bash'] } })

  faults.push(`Unexpected HTTP ${route.request().method()} ${pathname}`)
  return route.fulfill({ status: 404, json: { error: 'not_found' } })
}

function routeSocket(route) {
  const { pathname, searchParams } = new URL(route.url())
  const parts = pathname.split('/')
  const runner = runners.find(({ id }) => id === (parts[2] || 'local'))
  if (!runner) throw new Error(`Unexpected socket: ${route.url()}`)
  if (!runner.online) {
    route.close({ code: 1013, reason: 'runner unavailable' })
    return
  }
  if (parts[4] === 'terminal') {
    const launchCwd = searchParams.get('cwd')
    const attachment = searchParams.get('id')
    const connection = { runner: runner.id, cwd: launchCwd, attachment }
    terminalEvents.emit('connection', connection)
    route.onMessage((raw) => {
      const frame = JSON.parse(raw)
      if (frame.type !== 'input') return
      const input = { runner: runner.id, data: frame.data }
      terminalInputs.push(input)
      terminalEvents.emit('input', input)
    })
    route.send(
      JSON.stringify({
        type: 'ready',
        id: `terminal-${runner.id}`,
        shell: 'bash',
        cwd: launchCwd,
        attached: Boolean(attachment),
      }),
    )
    route.send(JSON.stringify({ type: 'snapshot', data: '' }))
    return
  }
  sockets.set(runner.id, route)
  route.send(JSON.stringify({ type: 'hello', subscribed: [], pendingApprovalIds: [] }))

  route.onMessage((raw) => {
    const message = JSON.parse(raw)
    if (message.type === 'ping') {
      route.send(JSON.stringify({ type: 'pong' }))
      return
    }
    if (message.type === 'subscribe' || message.type === 'unsubscribe') return
    sent.push({ runner: runner.id, message })
    route.send(JSON.stringify({ type: 'ack', requestId: message.clientRequestId, ok: true }))
    if (message.type === 'answerApproval') {
      sendEvent(route, { kind: 'approval.resolved', threadId, requestId: message.requestId })
      return
    }
    assert.equal(message.type, 'startTurn')
    const list = turns.get(runner.id)
    const turnId = `turn-${list.length}`
    const prompt = message.input.find(({ type }) => type === 'text').text
    const items = [
      item(`${turnId}-user`, 'user', prompt),
      item(
        `${turnId}-reply`,
        'assistant',
        prompt.startsWith('请仅根据以下已暂存差异') ? 'fix: 核对会话提交范围' : `${runner.name} 回复 ${prompt}`,
      ),
    ]
    list.push({ id: turnId, items, status: 'completed' })
    sendEvent(route, { kind: 'turn.started', threadId, turnId })
    for (const value of items) sendEvent(route, { kind: 'item.completed', threadId, turnId, item: value })
    sendEvent(route, { kind: 'turn.completed', threadId, turnId, status: 'completed' })
  })
}

async function submit(pane, text, response) {
  await pane.locator('textarea').fill(text)
  await pane.getByRole('button', { name: '发送', exact: true }).click()
  await pane.getByText(response, { exact: true }).waitFor()
  assert.equal(await pane.locator('textarea').inputValue(), '')
}

async function selectLayout(page, name) {
  await page.getByRole('button', { name: '分屏布局', exact: true }).click()
  await page.getByRole('menuitem', { name, exact: true }).click()
}

async function expectTerminalConnection(action, expected) {
  const [[connection]] = await Promise.all([
    once(terminalEvents, 'connection', { signal: AbortSignal.timeout(8000) }),
    action(),
  ])
  assert.deepEqual(connection, expected)
}

async function openFile(page, sidebar, runner, name, split = false) {
  await page.getByRole('navigation', { name: '工作区导航' }).getByRole('button', { name: '文件', exact: true }).click()
  const row = sidebar.getByRole('treeitem', { name, exact: true })
  if (split) await row.getByRole('button', { name: `分屏打开 ${name}`, exact: true }).click()
  else await row.click()
  return page.getByRole('region', { name: `${name} · ${runner}`, exact: true })
}

async function checkMobileRunnerSwitch(browser, origin) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 820 },
    hasTouch: true,
    isMobile: true,
    serviceWorkers: 'block',
  })
  const opened = []
  const machines = [
    ...runners,
    ...Array.from({ length: 7 }, (_, i) => ({ ...runners[0], id: 'extra-' + i, name: '备用' + i, workbenchP2p: true })),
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
    await page.goto(origin + '/r/local/')
    for (let i = 0; i < 8; i++) {
      const current = runners[i % 2]
      const next = runners[1 - (i % 2)]
      await page.getByText('会话 · ' + current.name, { exact: true }).waitFor()
      await page.getByRole('combobox', { name: /执行机器/ }).tap()
      await page.getByRole('option', { name: /备用6/ }).waitFor()
      await page.getByRole('option', { name: new RegExp(next.name) }).tap()
      await page.waitForURL(origin + '/r/' + next.id + '/')
    }
    await page.getByText('会话 · 本机', { exact: true }).waitFor()
    assert.equal(
      opened.some((path) => path.includes('extra-')),
      false,
    )
    assert.deepEqual(
      opened,
      Array.from({ length: 9 }, (_, i) => '/r/' + runners[i % 2].id + '/ws'),
    )
    console.log('Mobile Runner switching passed with 9 online machines and an interrupted Hub read.')
  } finally {
    await context.close()
  }
}

async function checkSplitPanes(browser, origin) {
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

async function checkTabScrolling(browser, origin) {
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

async function checkLegacyBoot(browser, origin, mode, base) {
  const context = await browser.newContext({ viewport: { width: 390, height: 820 }, serviceWorkers: 'block' })
  try {
    const requests = new Set()
    await context.route(/\/(?:r\/[^/]+\/)?api\//, (route) => {
      const { pathname, searchParams } = new URL(route.request().url())
      requests.add(pathname)
      if (mode === 'single' && pathname === `${base}/api/files/locations`) {
        return route.fulfill({ json: { data: ['/'] } })
      }
      if (pathname === `${base}/api/files`) {
        const path = searchParams.get('path')
        if (path === `${cwd}/.github`) return route.fulfill({ json: { data: [], path } })
        if (mode === 'single' && path === '/repos') {
          return route.fulfill({ json: { data: [{ name: 'same-path', path: cwd, type: 'directory' }], path } })
        }
        if (mode === 'single' && path === '/') {
          return route.fulfill({ json: { data: [{ name: 'repos', path: '/repos', type: 'directory' }], path } })
        }
      }
      return routeHttp(route, mode)
    })
    await context.routeWebSocket(/\/(?:r\/[^/]+\/)?ws$/, routeSocket)
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)
    page.on('pageerror', (error) => faults.push(error.message))
    await page.goto(`${origin}/`)
    await page.waitForURL(`${origin}${base}/`)
    await page.getByText('会话 · 本机', { exact: true }).waitFor()
    const row = page.locator(`[data-session-id="${threadId}"]`)
    const directory = row.getByText('· same-path', { exact: true })
    await directory.waitFor()
    assert.equal(await row.getByText('执行中', { exact: true }).count(), 0)
    sendEvent(sockets.get('local'), { kind: 'session.status', threadId, status: 'working' })
    const status = row.getByText('执行中', { exact: true })
    await status.locator('[aria-hidden="true"]').waitFor()
    assert.equal(await directory.isVisible(), true)
    sendEvent(sockets.get('local'), { kind: 'session.status', threadId, status: 'idle' })
    await status.waitFor({ state: 'hidden' })
    assert.ok(requests.has('/api/auth/me'))
    assert.ok(requests.has(`${base}/api/projects`))
    assert.ok(requests.has(`${base}/api/sessions`))

    const navigation = page.getByRole('navigation', { name: '主导航' })
    await navigation.getByRole('link', { name: '文件', exact: true }).click()
    await page.getByRole('button', { name: '文件操作', exact: true }).click()
    await page.getByRole('menuitemcheckbox', { name: '显示隐藏文件和目录' }).click()
    await page.getByText('.gitignore', { exact: true }).waitFor()
    await page.getByText('.github', { exact: true }).waitFor()
    await navigation.getByRole('link', { name: '会话', exact: true }).click()

    const openSettings = navigation.getByRole('link', { name: '设置', exact: true })
    const openAgents = page.getByRole('button', { name: /^代理(?:\s|$)/ })
    const openSecurity = page.getByRole('button', { name: /^安全(?:\s|$)/ })
    const openWorkspace = page.getByRole('button', { name: '工作区', exact: true })
    const backToSettings = page.getByRole('button', { name: '返回设置', exact: true })
    if (mode === 'single') {
      await page.getByText('会话 · 本机', { exact: true }).waitFor()
      const selector = page.getByRole('combobox', { name: `执行机器：${singleRunnerName}，在线`, exact: true })
      await selector.waitFor()
      assert.equal(await selector.textContent(), `${singleRunnerName}在线`)
      assert.equal(await page.getByText('OpenCode 不可用', { exact: true }).count(), 0)
      await selector.press('Enter')
      const runner = page.getByRole('option', { name: new RegExp(singleRunnerName) })
      await runner.getByText(/^(?:<1|\d+) ms$/).waitFor()
      assert.equal(await runner.getByText('自建 Hub', { exact: true }).count(), 0)
      await page.keyboard.press('Escape')
      await openSettings.click()
      await openAgents.waitFor()
      const agentTarget = await openAgents.boundingBox()
      assert.ok(agentTarget.height >= 44 && agentTarget.width >= 44, 'mobile settings touch target')
      assert.equal(requests.has(`${base}/api/agents`), false)
      assert.equal(await page.getByRole('button', { name: '登出所有设备', exact: true }).isVisible(), false)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false)
      await openAgents.click()
      await page.waitForURL(`${origin}${base}/settings?section=agents`)
      await page.reload()
      await page.getByText('OpenCode', { exact: true }).waitFor()
      await page.getByText('不可用', { exact: true }).waitFor()
      await page.getByRole('button', { name: 'OpenCode详情', exact: true }).click()
      const agent = page.getByRole('dialog', { name: `OpenCode | ${singleRunnerName}`, exact: true })
      await agent.getByRole('button', { name: '关闭', exact: true }).click()
      await backToSettings.click()
      await openAgents.waitFor()
      await openSecurity.click()
      await page.waitForURL(`${origin}${base}/settings?section=security`)
      await page.getByRole('button', { name: '登出所有设备', exact: true }).waitFor()
      await page.goBack()
      await openSecurity.waitFor()
    } else {
      await openSettings.click()
      await openAgents.waitFor()
      assert.equal(await page.getByRole('button', { name: /^管理执行机(?:\s|$)/ }).isVisible(), false)
    }

    await openWorkspace.click()
    await page.getByRole('button', { name: '选择工作目录', exact: true }).click()
    const picker = page.getByRole('dialog', { name: /工作目录$/ })
    const parentDirectory = picker.getByRole('button', { name: '上一级', exact: true })
    const directoryPath = picker.getByRole('textbox', { name: '目录路径' })
    await picker.getByText('没有子文件夹', { exact: true }).waitFor()
    if (mode === 'standalone') assert.equal(await parentDirectory.isDisabled(), true)
    await picker.getByRole('button', { name: '显示隐藏目录', exact: true }).click()
    const childDirectory = picker.getByRole('button', { name: '.github', exact: true })
    await childDirectory.click()
    await picker.getByText('没有子文件夹', { exact: true }).waitFor()
    await parentDirectory.click()
    await childDirectory.waitFor()
    assert.equal(await directoryPath.inputValue(), cwd)
    if (mode === 'single') {
      await parentDirectory.click()
      await picker.getByRole('button', { name: 'same-path', exact: true }).waitFor()
      assert.equal(await directoryPath.inputValue(), '/repos')
      await parentDirectory.click()
      await picker.getByRole('button', { name: 'repos', exact: true }).waitFor()
      assert.equal(await directoryPath.inputValue(), '/')
    }
    assert.equal(await parentDirectory.isDisabled(), true)
    await picker.getByRole('button', { name: '关闭', exact: true }).click()
    await backToSettings.click()

    const logoutAll = page.getByRole('button', { name: '登出所有设备', exact: true })
    await openSecurity.click()
    await logoutAll.waitFor()
    await navigation.getByRole('link', { name: '会话', exact: true }).click()
    await page.getByText('会话 · 本机', { exact: true }).waitFor()
    await openSettings.click()
    await page.waitForURL(`${origin}${base}/settings?section=security`)
    await logoutAll.waitFor()

    await backToSettings.click()
    await openSecurity.waitFor()
    await navigation.getByRole('link', { name: '会话', exact: true }).click()
    await page.getByText('会话 · 本机', { exact: true }).waitFor()
    await openSettings.click()
    await page.waitForURL(`${origin}${base}/settings`)
    await openSecurity.waitFor()
    await navigation.getByRole('link', { name: '会话', exact: true }).click()

    await page.setViewportSize({ width: 1440, height: 850 })
    const sidebar = page.getByRole('complementary', { name: '工作区侧边栏' })
    if (mode === 'single') {
      const heading = sidebar.getByRole('button', { name: `${singleRunnerName} 的项目`, exact: true })
      await heading.getByTitle('在线', { exact: true }).waitFor()
      await heading.getByText(/^(?:<1|\d+) ms$/, { exact: true }).waitFor()
      assert.equal(await heading.getByText('自建 Hub', { exact: true }).count(), 0)
      assert.equal(await page.getByText('OpenCode 不可用', { exact: true }).count(), 0)
      await sidebar.getByRole('button', { name: '筛选会话', exact: true }).press('Enter')
      const runner = page.getByRole('menuitemradio', { name: new RegExp(singleRunnerName) })
      await runner.getByText(/^(?:<1|\d+) ms$/).waitFor()
      assert.equal(await runner.getByText('自建 Hub', { exact: true }).count(), 0)
      await page.keyboard.press('Escape')
    }
    await sidebar.getByTitle('会话 · 本机', { exact: true }).click()
    const tab = page.getByRole('tab', { selected: true })
    await tab.getByText(mode === 'single' ? singleRunnerName : '本机', { exact: true }).waitFor()
  } finally {
    await context.close()
  }
}

async function checkTurnFork(browser, origin, width) {
  const context = await browser.newContext({ viewport: { width, height: 850 }, serviceWorkers: 'block' })
  const branchId = '00000000-0000-4000-8000-000000000003'
  const source = { ...summary(runners[1]), contextWindow: 475_000 }
  const branch = { ...source, id: branchId, title: `${source.title} 分支` }
  const history = ['first', 'later'].map((id) => ({
    id: `turn-${id}`,
    status: 'completed',
    items: [item(`prompt-${id}`, 'user', `问题 ${id}`), item(`reply-${id}`, 'assistant', `回应 ${id}`)],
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
      '复制本轮对话',
    )
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { value: undefined })
      const target = document.createElement('textarea')
      target.id = 'fixture-chat-paste-target'
      document.body.append(target)
    })
    const pasteTarget = page.locator('#fixture-chat-paste-target')
    await page.getByRole('button', { name: '复制本轮对话', exact: true }).first().click()
    await page.getByRole('button', { name: '已复制', exact: true }).waitFor()
    await pasteTarget.press('ControlOrMeta+v')
    assert.equal(await pasteTarget.inputValue(), '**用户**\n\n问题 first\n\n**助手**\n\n回应 first\n')
    await pasteTarget.fill('')
    await page.getByRole('button', { name: '复制消息', exact: true }).first().click()
    await pasteTarget.press('ControlOrMeta+v')
    assert.equal(await pasteTarget.inputValue(), '问题 first')
    await pasteTarget.evaluate((target) => target.remove())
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

async function checkChatSend(browser, origin) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    serviceWorkers: 'block',
  })
  const session = {
    ...summary(runners[1]),
    id: 'agy:send-smoke',
    provider: 'antigravity',
    title: 'Antigravity 发送测试',
    model: 'gemini-mock',
    reasoningEffort: 'low',
  }
  const endpoint = `/r/build/api/sessions/${encodeURIComponent(session.id)}`
  const history = []
  const commands = []
  const interrupts = []
  const transport = new EventEmitter()
  let modelRequests = 0
  const inspected = []
  const inspection = Promise.withResolvers()
  try {
    await context.route(/\/(?:r\/[^/]+\/)?api\//, (route) => {
      const { pathname, searchParams } = new URL(route.request().url())
      if (pathname === `${endpoint}/open`) return route.fulfill({ json: session })
      if (pathname === endpoint) return route.fulfill({ json: { session, turns: history } })
      if (pathname === '/r/build/api/providers/antigravity/models') {
        const models = [
          { id: 'gemini-mock', displayName: 'Gemini Mock', efforts: ['low', 'high'] },
          { id: 'gemini-second', displayName: 'Gemini Second' },
          { id: 'gemini-auto', displayName: 'Gemini Auto' },
        ]
        if (searchParams.has('model')) {
          inspected.push(searchParams.get('model'))
          if (searchParams.get('model') === 'gemini-auto') {
            if (inspected.length === 1) return route.fulfill({ status: 503, json: { error: 'offline' } })
            models[2].efforts = []
            return route.fulfill({ json: { data: models } })
          }
          models[1].efforts = ['low', 'high']
          return inspection.promise.then(() => route.fulfill({ json: { data: models } }))
        }
        modelRequests++
        return route.fulfill({ json: { data: modelRequests === 1 ? [] : models } })
      }
      return routeHttp(route)
    })
    await context.routeWebSocket(/\/r\/build\/ws$/, (route) => {
      route.onMessage((raw) => {
        const message = JSON.parse(raw)
        if (message.type === 'ping') route.send(JSON.stringify({ type: 'pong' }))
        if (message.type === 'subscribe' && message.threadId === session.id) transport.emit('subscribed')
        if (message.type === 'interrupt') interrupts.push(message)
        if (message.type !== 'startTurn') return
        commands.push(message)
        transport.emit('send', {
          route,
          reply: (response) => route.send(JSON.stringify({ ...response, requestId: message.clientRequestId })),
        })
      })
      route.send(JSON.stringify({ type: 'hello' }))
    })
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    page.on('pageerror', (error) => faults.push(error.message))
    await page.clock.install()
    await Promise.all([
      once(transport, 'subscribed', { signal: AbortSignal.timeout(8000) }),
      page.goto(`${origin}/r/build/chat/${encodeURIComponent(session.id)}`),
    ])
    const draft = page.getByRole('textbox', { name: '输入任务' })
    const sendButton = page.getByRole('button', { name: '发送', exact: true })
    const modelPicker = page.getByRole('button', { name: /^选择模型 · Antigravity/ })
    const modelPanel = page.getByRole('dialog', { name: '选择模型', exact: true })
    const retryModels = modelPanel.getByRole('button', { name: '重新获取 Antigravity 模型' })
    await modelPicker.click()
    await retryModels.waitFor()
    await retryModels.click()
    await modelPanel.getByRole('button', { name: 'Antigravity · Gemini Mock', exact: true }).waitFor()
    await modelPanel.getByRole('button', { name: '关闭模型选择', exact: true }).click()
    const quotaPicker = page.getByRole('button', { name: '账号剩余额度 82%' })
    await quotaPicker.waitFor()
    const quotaPanel = page.getByRole('dialog', { name: '账号额度', exact: true })
    async function dismissQuotaAt(action) {
      const [target, quotaTarget] = await Promise.all([action.boundingBox(), quotaPicker.boundingBox()])
      assert.ok(target && quotaTarget && (await action.isEnabled()))
      const gapStart = quotaTarget.x + quotaTarget.width
      assert.ok(target.x - gapStart >= 16)
      await page.touchscreen.tap((gapStart + target.x) / 2, target.y + target.height / 2)
      assert.equal(await quotaPanel.isVisible(), false)
      await quotaPicker.tap()
      await quotaPanel.waitFor()
      await page.touchscreen.tap(target.x + target.width / 2, target.y + target.height / 2)
      await quotaPanel.waitFor({ state: 'hidden' })
    }
    async function send(text) {
      await draft.fill(text)
      const [[command]] = await Promise.all([
        once(transport, 'send', { signal: AbortSignal.timeout(8000) }),
        sendButton.click(),
      ])
      return command
    }

    const sentText = '延迟确认的指令'
    await draft.fill(sentText)
    await dismissQuotaAt(sendButton)
    assert.equal(commands.length, 0, 'dismissing quota must keep the draft unsent')
    assert.equal(await draft.inputValue(), sentText)
    const confirmed = await send(sentText)
    const sending = page.getByRole('button', { name: '发送中…', exact: true })
    await sending.waitFor()
    assert.equal(await sending.isDisabled(), true)
    await draft.press('Control+Enter')
    await page.getByText('正在等待 AGY 启动回合…', { exact: true }).waitFor()
    assert.equal(commands.length, 1)
    assert.equal(commands[0].model, undefined)
    assert.equal(commands[0].effort, undefined)
    assert.equal(await draft.inputValue(), sentText)
    const turnId = 'agy:send-smoke:turn:0'
    const prompt = item('accepted-prompt', 'user', sentText)
    const event = { threadId: session.id, turnId }
    history.push({ id: turnId, status: 'completed', items: [prompt] })
    sendEvent(confirmed.route, { ...event, kind: 'turn.started' })
    sendEvent(confirmed.route, { ...event, kind: 'item.completed', item: prompt })
    confirmed.reply({ type: 'ack', ok: true, data: { turnId } })
    await page.getByText(sentText, { exact: true }).waitFor()
    await page.waitForFunction(() => document.querySelector('textarea')?.value === '')
    await dismissQuotaAt(page.getByRole('button', { name: '中断当前任务', exact: true }))
    assert.equal(interrupts.length, 0, 'dismissing quota must keep the turn running')
    sendEvent(confirmed.route, { ...event, kind: 'turn.completed', status: 'completed' })
    assert.equal(await sending.count(), 0)

    await page
      .locator('input[type=file]')
      .setInputFiles({ name: 'fixture.png', mimeType: 'image/png', buffer: imageBytes })
    const attachment = page.getByRole('img', { name: '待发送图片 1' })
    await attachment.waitFor()
    await modelPicker.tap()
    await modelPanel.getByRole('button', { name: 'Antigravity · Gemini Auto', exact: true }).tap()
    await modelPanel.getByRole('button', { name: '重试', exact: true }).tap()
    await modelPanel.waitFor({ state: 'hidden' })
    assert.equal(await modelPicker.getAttribute('title'), 'Antigravity · Gemini Auto')
    await modelPicker.tap()
    const secondModel = modelPanel.getByRole('button', { name: 'Antigravity · Gemini Second', exact: true })
    await secondModel.tap()
    await secondModel.and(page.locator('[aria-pressed=true]')).waitFor()
    assert.equal(await modelPanel.getByRole('button', { name: '高', exact: true }).count(), 0)
    inspection.resolve()
    await modelPanel.getByRole('button', { name: '高', exact: true }).tap()
    await modelPanel.waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: '账号剩余额度 19%' }).waitFor()
    assert.deepEqual(inspected, ['gemini-auto', 'gemini-auto', 'gemini-second'])
    const rejected = await send('被 AGY 拒绝的指令')
    assert.equal(commands[1].model, 'gemini-second')
    assert.equal(commands[1].effort, 'high')
    rejected.reply({ type: 'nack', error: '模拟 AGY 拒绝发送' })
    await page.getByRole('alert').filter({ hasText: '模拟 AGY 拒绝发送' }).waitFor()
    assert.equal(await draft.inputValue(), '被 AGY 拒绝的指令')
    assert.equal(await attachment.isVisible(), true)
    assert.equal(await sendButton.isEnabled(), true)

    const disconnectedText = '确认丢失的指令'
    const disconnected = await send(disconnectedText)
    history.push({
      id: 'agy:send-smoke:turn:1',
      status: 'completed',
      items: [item('missed-prompt', 'user', disconnectedText)],
    })
    const reconnected = once(transport, 'subscribed', { signal: AbortSignal.timeout(8000) })
    await disconnected.route.close({ code: 1011, reason: 'fixture disconnect' })
    const unconfirmed = page.getByRole('status').filter({ hasText: '发送状态待确认' })
    await unconfirmed.waitFor()
    await reconnected
    await page.getByText(disconnectedText, { exact: true }).waitFor()
    assert.equal(await draft.inputValue(), disconnectedText)
    assert.equal(commands.length, 3)

    const timedOutText = '等待确认超时的指令'
    await send(timedOutText)
    await sending.waitFor()
    await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === endpoint),
      page.clock.fastForward(120_000),
    ])
    await unconfirmed.waitFor()
    assert.equal(await draft.inputValue(), timedOutText)
    assert.equal(commands.length, 4)
    console.log('Mock AGY send feedback and reconnect smoke passed.')
  } finally {
    inspection.resolve()
    await context.close()
  }
}

async function checkModelPicker(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 850 }, serviceWorkers: 'block' })
  const session = {
    ...summary(runners[1]),
    conversationManaged: true,
    status: 'working',
    model: 'gpt-6.3-astra',
    reasoningEffort: 'high',
    sandbox: 'danger-full-access',
    approvalPolicy: 'never',
  }
  const agentNames = {
    codex: 'Codex',
    claude: 'Claude Code',
    opencode: 'OpenCode',
    antigravity: 'Antigravity',
    gemini: 'Gemini CLI',
    qwen: 'Qwen Code',
    cursor: 'Cursor CLI',
    roo: 'Roo Code',
    aider: 'Aider',
    kilo: 'Kilo Code',
  }
  const providers = Object.entries(agentNames).map(([id, displayName]) => ({
    id,
    displayName,
    available: id !== 'aider',
    conversationSwitch: true,
    conversationReceipts: true,
  }))
  const catalogues = {
    codex: [
      {
        id: 'gpt-6.3-astra',
        displayName: 'GPT-6.3-Astra',
        efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
      },
    ],
    claude: [
      { id: 'claude-opus-4.7', displayName: 'Claude Opus 4.7', efforts: ['low', 'high'], defaultEffort: 'high' },
    ],
    opencode: [{ id: 'claude-opus-4.7', displayName: 'Claude Opus 4.7', efforts: ['medium'] }],
  }
  const base = '/r/build'
  const endpoint = `${base}/api/sessions/${session.id}`
  const modelRequests = new Map()
  try {
    await context.route(/\/(?:r\/[^/]+\/)?api\//, (route) => {
      const { pathname } = new URL(route.request().url())
      if (pathname === `${endpoint}/open`) return route.fulfill({ json: session })
      if (pathname === endpoint) return route.fulfill({ json: { session, turns: [] } })
      if (pathname === `${base}/api/providers`) return route.fulfill({ json: { data: providers, default: 'codex' } })
      const match = pathname.match(/^\/r\/build\/api\/providers\/([^/]+)\/models$/)
      if (match) {
        const id = match[1]
        modelRequests.set(id, (modelRequests.get(id) ?? 0) + 1)
        return route.fulfill({
          json: { data: catalogues[id] ?? [{ id: `${id}-model`, displayName: `${agentNames[id]} Model` }] },
        })
      }
      return routeHttp(route)
    })
    await context.routeWebSocket(/\/r\/build\/ws$/, (route) => {
      route.onMessage((raw) => {
        if (JSON.parse(raw).type === 'ping') route.send(JSON.stringify({ type: 'pong' }))
      })
      route.send(JSON.stringify({ type: 'hello' }))
    })
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    page.on('pageerror', (error) => faults.push(error.message))
    await page.goto(`${origin}${base}/chat/${session.id}`)
    const draft = page.getByRole('textbox', { name: '输入任务' })
    const picker = page.getByRole('button', { name: /^选择模型 · / })
    const dialog = page.getByRole('dialog', { name: '选择模型', exact: true })
    const filters = dialog.getByRole('navigation', { name: '按 Agent 筛选' })
    const search = dialog.getByRole('searchbox', { name: '搜索模型或 Agent' })
    const modelList = dialog.getByRole('region', { name: '模型列表' })
    const recent = modelList.getByRole('region', { name: '最近使用', exact: true })
    const opus = modelList.getByRole('button', { name: 'Claude Code · Claude Opus 4.7', exact: true })
    const favorite = modelList.getByRole('button', { name: '收藏 Claude Code · Claude Opus 4.7', exact: true })
    await draft.press('Control+Shift+M')
    await filters.getByRole('button', { name: /^Kilo Code/ }).waitFor()
    assert.equal(await filters.getByRole('button').count(), 11)
    assert.equal(await search.evaluate((input) => document.activeElement === input), true)
    const currentModel = recent.getByRole('button', { name: 'Codex · GPT-6.3-Astra', exact: true })
    await currentModel.waitFor()
    const persistent = dialog.getByRole('button', { name: '持续推理', exact: true })
    const hint = persistent.getByRole('tooltip')
    await persistent.hover()
    await hint.waitFor()
    await page.mouse.move(0, 0)
    await hint.waitFor({ state: 'hidden' })
    assert.equal(await currentModel.getAttribute('aria-pressed'), 'true')
    assert.equal(await modelList.getByRole('button', { name: 'Codex · GPT-6.3-Astra', exact: true }).count(), 1)
    await search.press('ArrowRight')
    assert.equal(await filters.getByRole('button', { name: /^Codex/ }).getAttribute('aria-pressed'), 'true')
    await search.fill('op4')
    await modelList.getByRole('button', { name: 'OpenCode · Claude Opus 4.7', exact: true }).waitFor()
    await favorite.click()
    await search.fill('')
    await modelList.getByRole('region', { name: '收藏', exact: true }).getByText('Claude Opus 4.7').waitFor()
    await search.fill('claude code opus')
    await opus.waitFor()
    await search.press('ArrowDown')
    await search.press('Enter')
    const effort = dialog.getByRole('group', { name: '思考强度', exact: true })
    const high = effort.getByRole('button', { name: '高', exact: true })
    const low = effort.getByRole('button', { name: '低', exact: true })
    const focused = page.locator(':focus')
    await high.and(focused).waitFor()
    assert.equal(await high.getAttribute('aria-pressed'), 'true')
    assert.equal(await effort.getByRole('button', { name: '中', exact: true }).count(), 0)
    await page.keyboard.press('ArrowLeft')
    await low.and(focused).waitFor()
    await page.keyboard.press('Enter')
    await dialog.waitFor({ state: 'hidden' })
    await page.getByRole('status').filter({ hasText: '下一轮 · Claude Code · Claude Opus 4.7 · 低' }).waitFor()
    await picker.click()
    await opus.click()
    await low.and(focused).waitFor()
    await effort.getByRole('button', { name: '自动', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.match(await picker.getAttribute('title'), /思考强度 自动/)
    await page.getByRole('button', { name: '撤销模型切换', exact: true }).click()
    await page.getByRole('button', { name: '选择模型 · Codex · GPT-6.3-Astra', exact: true }).waitFor()

    await page.reload()
    const quotaTrigger = page.getByRole('button', { name: /^账号剩余额度/ })
    await page.getByRole('button', { name: '账号剩余额度 28%' }).waitFor()
    assert.equal(await quotaTrigger.innerText(), '')
    await quotaTrigger.hover()
    assert.equal(await quotaTrigger.getAttribute('title'), '账号剩余额度 28%')
    const ring = quotaTrigger.locator('[aria-hidden]')
    assert.equal((await ring.boundingBox()).width, 16)
    assert.match(await ring.evaluate((element) => getComputedStyle(element).backgroundImage), /28%/)
    const ringColor = () => quotaTrigger.locator('[aria-hidden]').evaluate((ring) => getComputedStyle(ring).color)
    const warningColor = await ringColor()
    await quotaTrigger.click()
    const quota = page.getByRole('dialog', { name: '账号额度' })
    await quota.getByText('5 小时').waitFor()
    await quota.getByText('每周').waitFor()
    await quota.getByRole('button', { name: '刷新额度' }).click()
    await quota.getByText('17%').waitFor()
    assert.notEqual(await ringColor(), warningColor)
    await page.keyboard.press('Escape')
    const stop = page.getByRole('button', { name: '中断当前任务', exact: true })
    const permission = page.getByRole('combobox', { name: '权限', exact: true })
    const fits = (label) => label.evaluate((element) => element.scrollWidth <= element.clientWidth)
    for (const width of [320, 360, 390, 430]) {
      await page.setViewportSize({ width, height: 820 })
      await page
        .getByRole('button', { name: /^账号剩余额度/ })
        .and(page.locator('.size-11'))
        .waitFor()
      const [modelTarget, quotaTarget, stopTarget, permissionTarget] = await Promise.all(
        [picker, quotaTrigger, stop, permission].map((control) => control.boundingBox()),
      )
      assert.equal(quotaTarget.y, modelTarget.y)
      assert.equal(quotaTarget.y, stopTarget.y)
      assert.equal(quotaTarget.y, permissionTarget.y)
      assert.ok(quotaTarget.width >= 44 && quotaTarget.height >= 44)
      assert.equal(modelTarget.x - (permissionTarget.x + permissionTarget.width), 2)
      assert.ok(stopTarget.x - (quotaTarget.x + quotaTarget.width) >= 16)
      assert.equal((await ring.boundingBox()).width, 18)
      if (width >= 360) assert.ok(await fits(permission.getByText('完全访问', { exact: true })))
      if (width >= 390) assert.ok(await fits(picker.getByText(/GPT-6\.3-Astra/)))
    }
    await page.setViewportSize({ width: 390, height: 820 })
    await picker.click()
    await recent.getByRole('button', { name: '取消收藏 Claude Code · Claude Opus 4.7', exact: true }).waitFor()
    assert.equal(await persistent.innerText().then((text) => text.trim()), '∞')
    for (const id of ['codex', 'claude', 'opencode', 'antigravity']) {
      assert.equal(modelRequests.get(id), 1, `${id} should reuse its catalogue after reload`)
    }
    assert.equal(
      await effort.evaluate((group) => new Set([...group.querySelectorAll('button')].map((b) => b.offsetTop)).size),
      1,
    )
    await persistent.dispatchEvent('pointerdown', { pointerType: 'touch' })
    await hint.waitFor()
    await persistent.dispatchEvent('pointerup', { pointerType: 'touch' })
    await hint.waitFor({ state: 'hidden' })
    await persistent.dispatchEvent('click', { detail: 1 })
    assert.equal(await persistent.getAttribute('aria-pressed'), 'false')
    await persistent.click()
    await dialog.waitFor({ state: 'hidden' })
    await picker.click()
    assert.equal(await persistent.getAttribute('aria-pressed'), 'true')
    const scope = dialog.getByRole('button', { name: /全部 Agent · 10.*切换 Agent/ })
    await scope.click()
    await modelList.waitFor({ state: 'hidden' })
    assert.equal(await scope.getAttribute('aria-expanded'), 'true')
    await filters.getByRole('button', { name: /^Kilo Code/ }).click()
    await modelList.getByRole('button', { name: 'Kilo Code · Kilo Code Model', exact: true }).waitFor()
    assert.equal(await filters.isVisible(), false)
    assert.equal(await modelList.getByRole('button', { name: /^Codex · / }).count(), 0)
    const bounds = await dialog.boundingBox()
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390 && bounds.y >= 0 && bounds.y + bounds.height <= 820)
    await modelList.getByRole('button', { name: 'Kilo Code · Kilo Code Model', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await picker.getAttribute('title'), 'Kilo Code · Kilo Code Model')
    await picker.click()
    await modelList.getByRole('button', { name: 'Codex · 默认模型', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await picker.getAttribute('title'), 'Codex · 默认模型')
    console.log('Model picker keyboard, reasoning efforts, bookmarks, filters and next-turn selection smoke passed.')
  } finally {
    await context.close()
  }
}

async function checkMobileChatPresentation(browser, origin) {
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

async function checkRunnerUpdates(browser, origin, width) {
  const context = await browser.newContext({ viewport: { width, height: 850 }, serviceWorkers: 'block' })
  const fleet = [
    { ...runners[0], sharedInstall: true },
    { ...runners[1], activeTasks: false },
    ...[
      { id: 'idle', name: '空闲执行机', activeTasks: false, workbenchEnabled: false },
      { id: 'busy', name: '繁忙执行机', activeTasks: true },
      { id: 'legacy', name: '旧版执行机' },
      { id: 'offline', name: '离线执行机', online: false },
      ...Array.from({ length: 4 }, (_, index) => ({ id: `current-${index}`, name: `已更新执行机 ${index}` })),
    ].map((entry) => ({ online: true, lastSeen: null, ...entry })),
  ]
  const attempts = new Map()
  const jobs = new Map()
  let submissionCount = 0
  let hubSubmissionCount = 0
  let hubJob
  let hubPrepared = true
  let runnerPrepared = true
  let resumeLegacy
  const slowLegacy = new Promise((resolve) => {
    resumeLegacy = resolve
  })
  let resumeSubmission
  const slowSubmission = new Promise((resolve) => {
    resumeSubmission = resolve
  })
  let resumeHubSubmission
  const slowHubSubmission = new Promise((resolve) => {
    resumeHubSubmission = resolve
  })
  const github = 'https://github.com/aiveos-app/aiveos'
  const release = (channel, webVersion = '0.3.0') => {
    const tag = channel === 'latest' ? 'latest' : `v0.2.0-${webVersion}`
    const commit = (channel === 'latest' ? 'a' : 'b').repeat(40)
    const detailsUrl = `${github}/releases/tag/${tag}`
    return { serverVersion: '0.2.0', webVersion, channel, tag, commit, detailsUrl }
  }
  const hubRelease = release('stable')
  const buildRelease = release('stable', '0.3.1')
  const developmentRelease = release('latest')
  const fixture = { requests: [], buildHealth: 200 }
  try {
    await context.route(`${github}/**`, (route) => route.fulfill({ body: 'Release fixture' }))
    await context.route(/\/(?:r\/[^/]+\/)?api\//, async (route) => {
      const { pathname } = new URL(route.request().url())
      if (pathname === '/api/runners') return route.fulfill({ json: { default: 'local', data: fleet } })
      if (pathname === '/api/system/update') {
        const channel = 'stable'
        if (route.request().method() === 'POST') {
          hubSubmissionCount++
          await slowHubSubmission
          hubJob = { id: 'job-hub', status: 'running', phase: 'downloading', target: { channel } }
          return route.fulfill({ status: 202, json: { job: hubJob } })
        }
        return route.fulfill({
          json: {
            scope: 'hub',
            supported: true,
            current: { serverVersion: '0.1.0', channel },
            channel,
            latest: hubRelease,
            preparation: hubPrepared ? 'ready' : 'preparing',
            updateAvailable: hubPrepared && !hubJob,
            job: hubJob ?? null,
          },
        })
      }
      const [, id, endpoint] = /^\/r\/([^/]+)(\/api\/.*)$/.exec(pathname) ?? []
      const runner = fleet.find((runner) => runner.id === id)
      if (runner && endpoint === '/api/system/update') {
        const channel = id === 'idle' ? 'latest' : 'stable'
        const latest = id === 'build' ? buildRelease : release(channel)
        if (route.request().method() === 'POST') {
          const body = route.request().postDataJSON()
          submissionCount++
          attempts.set(id, body)
          assert.deepEqual(
            { channel: body.channel, tag: body.tag, commit: body.commit },
            {
              channel,
              tag: latest.tag,
              commit: latest.commit,
            },
          )
          await slowSubmission
          if (id === 'build' && body.requireIdle) return route.fulfill({ status: 409, json: { error: 'runner_busy' } })
          const job = { id: `job-${id}`, status: 'running', phase: 'restarting', target: { channel } }
          jobs.set(id, job)
          return route.fulfill({ status: 202, json: { job } })
        }
        const job = jobs.get(id)
        const status = {
          scope: 'runner',
          supported: !runner.sharedInstall,
          sharedInstall: !!runner.sharedInstall,
          current: { serverVersion: '0.1.0', channel },
          channel,
          activeTasks: runner.activeTasks,
          latest: id === 'legacy' ? { ...latest, detailsUrl: undefined } : latest,
          ...(id === 'idle' && !job ? { latestFromCache: true, feedError: 'feed_timeout' } : {}),
          ...(id === 'build' && !job ? { preparation: runnerPrepared ? 'ready' : 'preparing' } : {}),
          updateAvailable:
            !runner.sharedInstall && !id.startsWith('current-') && !job && (id !== 'build' || runnerPrepared),
          job: job ? { ...job, status: 'succeeded', phase: 'done' } : null,
        }
        if (id !== 'legacy' || job) return route.fulfill({ json: status })
        await slowLegacy
        await route.fulfill({ json: status }).catch(() => undefined)
        return
      }
      if (endpoint === '/api/providers') return route.fulfill({ json: { default: null, data: [] } })
      if (runner && ['/api/sessions', '/api/projects'].includes(endpoint)) return route.fulfill({ json: { data: [] } })
      return routeHttp(route, 'multi', fixture)
    })
    await context.routeWebSocket(/\/r\/[^/]+\/ws$/, (route) => {
      route.send(JSON.stringify({ type: 'hello', subscribed: [], pendingApprovalIds: [] }))
    })
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)
    page.on('pageerror', (error) => faults.push(error.message))
    if (width < 600) await page.clock.install()
    const section = page.getByRole('region', { name: '更新', exact: true })
    const notice = page.getByRole('link', { name: /有新版本/ })
    const agentsPath = '/settings?runner=build&section=agents'
    await page.goto(`${origin}${width < 600 ? '/r/build/' : agentsPath}`)
    if (width >= 600) await page.getByRole('tab', { name: '代理', exact: true, selected: true }).waitFor()
    await notice.and(page.locator('[title*="Hub"][title*="构建机"]')).waitFor()
    if (width >= 600) await page.setViewportSize({ width: 1024, height: 850 })
    const title = page.locator('header').getByText(width < 600 ? '会话' : 'AiveOS', { exact: true })
    const titleBox = await title.boundingBox()
    const noticeBox = await notice.boundingBox()
    const headerBox = await page.locator('header').filter({ has: notice }).boundingBox()
    assert.ok(titleBox.y >= 0 && noticeBox.y + noticeBox.height <= headerBox.y + headerBox.height)
    assert.equal(headerBox.height, width < 600 ? 53 : 47, 'update notice preserves the toolbar height')
    assert.match(await notice.getAttribute('aria-label'), /有新版本/)
    assert.equal(await notice.innerText(), '')
    if (width < 600) assert.ok(noticeBox.width >= 44 && noticeBox.height >= 44, 'mobile update touch target')
    const icon = notice.locator('svg')
    await icon.waitFor()
    const iconBox = await icon.boundingBox()
    assert.ok(iconBox.x >= titleBox.x + titleBox.width, 'update icon to the right of the header title')
    assert.ok(Math.abs(iconBox.y + iconBox.height / 2 - (titleBox.y + titleBox.height / 2)) <= 2)
    const [red, green, blue] = await icon.evaluate((svg) => {
      const context = document.createElement('canvas').getContext('2d')
      context.fillStyle = getComputedStyle(svg).stroke
      context.fillRect(0, 0, 1, 1)
      return [...context.getImageData(0, 0, 1, 1).data]
    })
    assert.ok(red >= green && green > blue + 50 && green >= red * 0.45, 'yellow update icon')
    assert.equal(await page.getByRole('button', { name: /^(稍后升级|升级)$/ }).count(), 0)
    await notice.click()
    if (width >= 600) {
      await page.getByRole('tab', { name: '更新', exact: true, selected: true }).waitFor()
      assert.equal(await page.getByRole('combobox', { name: '设置执行机' }).textContent(), '构建机')
      await page.setViewportSize({ width, height: 850 })
    } else {
      await page.waitForURL(`${origin}/r/build/settings?section=updates`)
    }
    await section.getByText('更新包已就绪', { exact: true }).nth(1).waitFor()
    assert.deepEqual(
      await section
        .getByRole('link', { name: '查看更新说明', exact: true })
        .evaluateAll((links) => links.map((a) => a.href)),
      [buildRelease.detailsUrl, hubRelease.detailsUrl],
    )
    assert.equal(await page.getByRole('dialog').count(), 0)
    assert.equal(submissionCount + hubSubmissionCount, 0)

    hubPrepared = false
    runnerPrepared = false
    await page.goto(`${origin}${width < 600 ? '/r/build/settings' : agentsPath}`)
    if (width >= 600) {
      await page.getByRole('tab', { name: '更新', exact: true }).click()
    } else {
      await page.getByRole('button', { name: /^更新(?:\s|$)/ }).click()
      await page.waitForURL(`${origin}/r/build/settings?section=updates`)
    }
    await section.getByText('正在后台准备更新', { exact: true }).first().waitFor()
    assert.equal(await notice.count(), 0)
    assert.equal(await section.getByRole('button', { name: '升级', exact: true }).count(), 0)
    const openBatch = section.getByRole('button', { name: '批量更新', exact: true })
    await openBatch.click()
    const updates = page.getByRole('dialog', { name: '更新执行机', exact: true })
    const runnerBox = (name) => updates.getByRole('checkbox', { name, exact: true })
    const all = updates.getByRole('button', { name: '全部更新', exact: true })
    const slowRow = updates
      .getByRole('listitem')
      .filter({ has: page.getByRole('checkbox', { name: '旧版执行机', exact: true }) })
    async function reopenWhileSubmitting() {
      await updates.getByText('正在提交更新，可以关闭窗口', { exact: true }).waitFor()
      await updates.getByRole('button', { name: '关闭', exact: true }).click()
      await updates.waitFor({ state: 'hidden' })
      await openBatch.click()
      await updates.getByText('提交中', { exact: true }).first().waitFor()
      assert.equal(await all.isDisabled(), true)
      resumeSubmission()
    }
    await slowRow.getByText('检查中', { exact: true }).waitFor()
    await updates.getByText('后台准备中', { exact: true }).waitFor()
    assert.equal(await runnerBox('构建机').isDisabled(), true)
    hubPrepared = true
    runnerPrepared = true
    if (width < 600) await page.clock.fastForward(5_500)
    await updates.getByRole('button', { name: '更新所选 (2)', exact: true }).waitFor()
    await updates.getByText('最新开发版 · 0.2.0 / 0.3.0 · 缓存', { exact: true }).waitFor()
    const developmentLink = updates.getByRole('link', { name: '查看更新说明', exact: true })
    assert.equal(await developmentLink.getAttribute('href'), developmentRelease.detailsUrl)
    assert.equal(await runnerBox('构建机').isChecked(), true)
    assert.equal(await runnerBox('空闲执行机').isChecked(), true)
    assert.equal(await runnerBox('繁忙执行机').isChecked(), false)
    assert.equal(await runnerBox('旧版执行机').isChecked(), false)
    assert.equal(await runnerBox('离线执行机').isDisabled(), true)
    assert.equal(await runnerBox('本机').isDisabled(), true)
    assert.equal(await runnerBox('已更新执行机 0').isDisabled(), true)
    assert.equal(await all.isDisabled(), true)

    if (width >= 600) {
      await runnerBox('繁忙执行机').check()
      await updates.getByRole('button', { name: '更新所选 (3)', exact: true }).click()
      const confirm = page.getByRole('dialog', { name: '确认更新所选 Runner', exact: true })
      await confirm.getByText(/重启.*打断正在执行的任务/).waitFor()
      await confirm.getByText('即将更新 3 台 Runner', { exact: true }).waitFor()
      const buildTarget = confirm.getByRole('listitem').filter({ hasText: '构建机' })
      assert.equal(
        await buildTarget.getByRole('link', { name: '查看更新说明' }).getAttribute('href'),
        buildRelease.detailsUrl,
      )
      assert.equal(
        await confirm.getByRole('link', { name: '查看更新说明' }).last().getAttribute('href'),
        developmentRelease.detailsUrl,
      )
      resumeLegacy()
      assert.equal(attempts.size, 0)
      await confirm.getByRole('button', { name: '确认更新', exact: true }).click()
      await reopenWhileSubmitting()
      await updates.getByText('Runner 正在处理任务，未开始更新', { exact: true }).waitFor()
      await updates.getByText('更新成功', { exact: true }).nth(1).waitFor()
      assert.equal(attempts.get('idle').requireIdle, true)
      assert.equal(attempts.get('idle').channel, 'latest')
      assert.equal(attempts.get('build').requireIdle, true)
      assert.equal(attempts.get('busy').requireIdle, undefined)
      assert.equal(attempts.has('legacy'), false)
    } else {
      await page.clock.fastForward(16_000)
      await slowRow.getByText('检查超时', { exact: true }).waitFor()
      assert.equal(await all.isEnabled(), true)
      resumeLegacy()
      await slowRow.getByRole('button', { name: '重试 旧版执行机', exact: true }).click()
      await slowRow.getByText('任务状态未知', { exact: true }).waitFor()
      assert.equal(await slowRow.getByRole('link').count(), 0)
      await all.click()
      const confirm = page.getByRole('dialog', { name: '确认全部更新', exact: true })
      await confirm.getByText(/重启.*打断正在执行的任务/).waitFor()
      await confirm.getByText('即将更新 4 台 Runner').waitFor()
      assert.equal(attempts.size, 0)
      await confirm.getByRole('button', { name: '返回', exact: true }).click()
      assert.equal(await runnerBox('旧版执行机').isChecked(), false)
      await updates.getByRole('button', { name: '全部更新', exact: true }).click()
      await confirm.getByRole('button', { name: '确认更新', exact: true }).click()
      await reopenWhileSubmitting()
      await updates.getByText('更新成功', { exact: true }).first().waitFor()
      assert.deepEqual([...attempts.keys()].sort(), ['build', 'busy', 'idle', 'legacy'])
      assert.ok([...attempts.values()].every(({ requireIdle }) => requireIdle === undefined))
    }
    assert.equal(submissionCount, attempts.size)
    await updates.getByRole('button', { name: '关闭', exact: true }).click()
    await section.getByRole('button', { name: '升级', exact: true }).click()
    const hubUpdate = page.getByRole('dialog', { name: '升级 Hub', exact: true })
    const [releaseTab] = await Promise.all([
      context.waitForEvent('page'),
      hubUpdate.getByRole('link', { name: '查看更新说明', exact: true }).click(),
    ])
    await releaseTab.waitForURL(hubRelease.detailsUrl)
    await releaseTab.close()
    assert.equal(hubSubmissionCount, 0)
    await hubUpdate.getByRole('button', { name: '确认升级', exact: true }).click()
    await hubUpdate.getByText('正在提交升级…', { exact: true }).waitFor()
    await hubUpdate.getByRole('button', { name: '关闭', exact: true }).first().click()
    await hubUpdate.waitFor({ state: 'hidden' })
    await section.getByText('正在提交升级', { exact: true }).waitFor()
    resumeHubSubmission()
    await section.getByText('下载中', { exact: true }).waitFor()
  } finally {
    resumeLegacy()
    resumeSubmission()
    resumeHubSubmission()
    await context.close()
  }
}

async function checkInspectorSessionActivity(browser, origin) {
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
    assert.equal(await recent.getByRole('listitem').count(), 8)
    const initialBuildLists = buildLists
    const initialLocalLists = localLists
    discovered = true
    sendEvent(sockets.get('build'), { kind: 'session.status', threadId: agy.id, status: 'working' })
    const activeAgy = active.getByRole('button', { name: agy.title, exact: true })
    await activeAgy.locator('img[src*="antigravity.png"]').waitFor()
    await activeAgy.click({ button: 'right' })
    await page.getByRole('menuitem', { name: '在左侧定位会话', exact: true }).waitFor()
    await page.keyboard.press('Escape')
    assert.equal(buildLists, initialBuildLists + 1)
    assert.equal(localLists, initialLocalLists)
    sendEvent(sockets.get('build'), { kind: 'session.status', threadId: agy.id, status: 'idle' })
    await activeAgy.waitFor({ state: 'hidden' })
    await recent.getByText(agy.title, { exact: true }).waitFor()
    assert.equal(buildLists, initialBuildLists + 1)
  } finally {
    await context.close()
  }
}

async function checkSessionFavorites(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 850 }, serviceWorkers: 'block' })
  const saved = new Map(
    runners.map((runner) => [runner.id, { ...summary(runner), title: '收藏测试 · ' + runner.name, pinned: false }]),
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
      if (suffix === '/' + threadId + '/open' && session) return route.fulfill({ json: session })
      if (suffix !== '/' + threadId || !session) return routeHttp(route)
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
    await page.goto(origin + '/workbench')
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
      '重命名',
      '收藏',
      '置顶',
      '归档',
      '删除会话',
    ])
    await menu.getByRole('menuitem', { name: '分屏打开', exact: true }).click()
    await page
      .getByRole('region', { name: buildTitle + ' · 构建机', exact: true })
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

async function checkSettings(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 850 }, serviceWorkers: 'block' })
  const fixture = { buildHealth: 500, removedBuild: false, requests: [] }
  const modelRequests = []
  const codexGlobal = '/r/build/api/codex/global'
  const mcp = { revision: '1', servers: [] }
  const plugin = {
    id: 'fixtures@tests',
    name: '测试插件',
    marketplace: 'tests',
    enabled: false,
    installed: false,
    available: true,
  }
  const hooks = { enabled: false, revision: '1', file: null, inline: '{}', hooks: [], warnings: [] }
  const claudeProjects = ['/repo/main', '/repo/alternate']
  const disabledClaudeProjects = new Set()
  const opencodeGlobal = '/r/build/api/opencode/global'
  const opencodeSources = ['/home/runner/.config/opencode/opencode.json', '/home/runner/settings.jsonc']
  const opencodeMcp = []
  const agyGlobal = '/r/build/api/antigravity/global'
  const agyPlugins = []
  const agyLogin = '/r/build/api/agents/antigravity/native-login'
  const agyAuthUrl = 'https://accounts.google.com/o/oauth2/auth?state=browser-fixture'
  let agyPending = null
  let agyAccount = null
  try {
    await context.route(/\/(?:r\/[^/]+\/)?api\//, (route) => {
      const { pathname, searchParams } = new URL(route.request().url())
      const method = route.request().method()
      if (pathname === '/r/local/api/providers/codex/models') {
        modelRequests.push(searchParams.get('refresh'))
        if (modelRequests.length === 2)
          return route.fulfill({ json: { data: [{ id: 'codex-mock', displayName: 'Updated', efforts: ['high'] }] } })
        if (modelRequests.length > 2) return route.fulfill({ status: 503, json: { error: 'offline' } })
      }
      if (pathname === '/r/build/api/providers') {
        return route.fulfill({
          json: {
            default: 'codex',
            data: [
              { id: 'codex', available: true },
              { id: 'claude', displayName: 'Claude Code', available: true },
              { id: 'opencode', displayName: 'OpenCode', available: true },
              { id: 'antigravity', displayName: 'Antigravity', available: true },
            ],
          },
        })
      }
      if (pathname === opencodeGlobal + '/mcp') {
        const source = new URL(route.request().url()).searchParams.get('source') ?? opencodeSources[1]
        if (method === 'GET') {
          return route.fulfill({
            json: {
              revision: source,
              source,
              sources: opencodeSources,
              servers: opencodeMcp.filter((server) => server.source === source),
            },
          })
        }
        const change = route.request().postDataJSON()
        assert.equal(change.source, opencodeSources[0])
        assert.equal(change.revision, change.source)
        assert.deepEqual(JSON.parse(change.text), { type: 'remote', url: 'https://mcp.example.test/api' })
        opencodeMcp.push({ name: change.name, source: change.source, transport: 'http', enabled: true, editable: true })
        return route.fulfill({ json: { ok: true } })
      }
      if (pathname === agyGlobal + '/plugins') {
        if (method === 'GET') return route.fulfill({ json: { plugins: agyPlugins, loadErrors: 0 } })
        assert.deepEqual(route.request().postDataJSON(), { action: 'installFromSource', source: 'fixture-plugin' })
        agyPlugins.push({
          id: 'fixture-plugin',
          name: 'Fixture Plugin',
          installed: true,
          enabled: true,
          available: true,
          marketplace: 'antigravity-plugins-official',
        })
        return route.fulfill({ json: { ok: true } })
      }
      if (pathname === '/r/build/api/claude/global/mcp') {
        if (method === 'GET') {
          const project = new URL(route.request().url()).searchParams.get('project') ?? claudeProjects[0]
          return route.fulfill({
            json: {
              project,
              projects: claudeProjects,
              revision: 'claude-mcp',
              servers: [
                {
                  name: 'claude-fixture',
                  transport: 'http',
                  enabled: !disabledClaudeProjects.has(project),
                  editable: true,
                },
              ],
            },
          })
        }
        const change = route.request().postDataJSON()
        assert.deepEqual(change, {
          name: 'claude-fixture',
          action: 'toggle',
          revision: 'claude-mcp',
          enabled: false,
          project: claudeProjects[1],
        })
        disabledClaudeProjects.add(change.project)
        return route.fulfill({ json: { ok: true } })
      }
      if (pathname === codexGlobal + '/mcp') {
        if (method === 'GET') return route.fulfill({ json: mcp })
        const change = route.request().postDataJSON()
        assert.equal(change.revision, '1')
        assert.equal(change.action, 'save')
        assert.deepEqual(JSON.parse(change.text), { url: 'https://mcp.example.test/api' })
        mcp.servers.push({ name: change.name, transport: 'http', enabled: true, editable: true })
        return route.fulfill({ json: { ok: true } })
      }
      if (pathname === codexGlobal + '/mcp-status')
        return route.fulfill({ json: { auth: 'unsupported', connected: true, tools: ['find_fixture'] } })
      if (pathname === codexGlobal + '/plugins') {
        if (method === 'GET') return route.fulfill({ json: { plugins: [plugin], loadErrors: 0 } })
        assert.deepEqual(route.request().postDataJSON(), { action: 'install', id: plugin.id })
        plugin.installed = true
        plugin.enabled = true
        return route.fulfill({ json: { ok: true } })
      }
      if (pathname === codexGlobal + '/hooks') {
        if (method === 'GET') return route.fulfill({ json: hooks })
        assert.deepEqual(route.request().postDataJSON(), { action: 'toggle', revision: '1', enabled: true })
        hooks.enabled = true
        return route.fulfill({ json: { ok: true } })
      }
      if (pathname.endsWith('/api/agent-profiles')) {
        return route.fulfill({
          json: {
            data: { codex: [], antigravity: [] },
            active: { codex: null, antigravity: null },
            native: { antigravity: { id: 'native', name: '执行机现有配置', active: true } },
          },
        })
      }
      if (pathname === agyLogin) {
        return route.fulfill({
          json: { available: true, authenticated: Boolean(agyAccount), account: agyAccount, pending: agyPending },
        })
      }
      if (pathname === `${agyLogin}/start`) {
        agyPending = { loginId: 'agy-browser-fixture', authUrl: agyAuthUrl, expiresAt: Date.now() + 300_000 }
        return route.fulfill({ json: agyPending })
      }
      if (pathname === `${agyLogin}/cancel`) {
        assert.deepEqual(route.request().postDataJSON(), { loginId: agyPending.loginId })
        agyPending = null
        return route.fulfill({ status: 204 })
      }
      if (pathname === `${agyLogin}/submit`) {
        assert.deepEqual(route.request().postDataJSON(), { loginId: agyPending.loginId, code: '4/fixture-code' })
        agyPending = null
        agyAccount = 'agy-fixture@example.test'
        return route.fulfill({ json: { available: true, authenticated: true, account: agyAccount, pending: null } })
      }
      if (pathname.endsWith('/api/codex/global')) {
        return route.fulfill({ json: { codexHome: '', entries: [], warnings: [], memoryEnabled: null } })
      }
      if (/\/api\/agents\/(?:codex|antigravity)\/network-proxy$/.test(pathname)) {
        return route.fulfill({ json: { supported: true, managed: true, url: '', noProxy: '' } })
      }
      return routeHttp(route, 'multi', fixture)
    })
    await context.routeWebSocket(/\/r\/[^/]+\/ws$/, routeSocket)
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)
    page.on('pageerror', (error) => faults.push(error.message))
    await page.goto(`${origin}/workbench?runner=local&thread=${threadId}`)
    const localPane = page.getByRole('region', { name: '会话 · 本机 · 本机', exact: true })
    await localPane.locator('textarea').fill('设置前草稿')
    await localPane.getByRole('button', { name: /^选择模型 · .* · Codex mock$/ }).waitFor()

    const openSettings = page
      .getByRole('navigation', { name: '工作区导航' })
      .getByRole('button', { name: '设置', exact: true })
    const settingsCategory = (name) =>
      page.getByRole('tablist', { name: '设置分类' }).getByRole('tab', { name, exact: true })
    const target = page.getByRole('combobox', { name: '设置执行机' })
    const system = settingsCategory('系统')
    const retry = page.getByRole('button', { name: '重试读取系统信息' })
    async function switchTarget(name) {
      await target.click()
      await page.getByRole('option', { name: new RegExp(`^${name}`) }).click()
    }
    async function expectVersion(name) {
      await page.getByRole('button', { name: '版本信息详情' }).click()
      const details = page.getByRole('dialog', { name: '版本信息' })
      await details.getByText(`fixture-${name}`, { exact: true }).first().waitFor()
      await page.keyboard.press('Escape')
      await details.waitFor({ state: 'hidden' })
    }
    async function expectAgentRunner(name, checkExtensions = false) {
      await settingsCategory('代理').click()
      await page.getByRole('button', { name: 'codex详情', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: `codex | ${name}`, exact: true })
      if (name === '本机') {
        const refresh = dialog.getByRole('button', { name: '拉取模型', exact: true })
        await refresh.click()
        await dialog.getByRole('status').filter({ hasText: '已更新 1 个模型' }).waitFor()
        await refresh.click()
        await dialog.getByRole('alert').filter({ hasText: '继续使用缓存' }).waitFor()
      }
      if (checkExtensions) {
        await dialog.getByRole('button', { name: /^MCP 服务/ }).click()
        const mcpSheet = page.getByRole('dialog', { name: 'MCP 服务', exact: true })
        await mcpSheet.getByRole('button', { name: '添加 HTTP', exact: true }).click()
        await mcpSheet.getByRole('textbox', { name: '服务名称', exact: true }).fill('fixture-mcp')
        await mcpSheet
          .getByRole('textbox', { name: '服务配置 JSON', exact: true })
          .fill('{"url":"https://mcp.example.test/api"}')
        await mcpSheet.getByRole('button', { name: '保存', exact: true }).click()
        await mcpSheet.getByRole('heading', { name: 'fixture-mcp', exact: true }).waitFor()
        await mcpSheet.getByRole('button', { name: '检查连接', exact: true }).click()
        await mcpSheet.getByText('find_fixture', { exact: true }).waitFor()
        await mcpSheet.getByRole('button', { name: '关闭', exact: true }).click()

        await dialog.getByRole('button', { name: /^插件/ }).click()
        const pluginsSheet = page.getByRole('dialog', { name: '插件', exact: true })
        await pluginsSheet.getByRole('button', { name: '插件目录', exact: true }).click()
        await pluginsSheet.getByRole('button', { name: '安装', exact: true }).click()
        await pluginsSheet.getByText('已启用', { exact: true }).waitFor()
        await pluginsSheet.getByRole('button', { name: '关闭', exact: true }).click()

        await dialog.getByRole('button', { name: /^Hooks/ }).click()
        const hooksSheet = page.getByRole('dialog', { name: 'Hooks', exact: true })
        await hooksSheet.getByRole('button', { name: '启用 Hooks', exact: true }).click()
        await hooksSheet.getByRole('button', { name: '停用 Hooks', exact: true }).waitFor()
        await hooksSheet.getByRole('button', { name: '关闭', exact: true }).click()
      }
      await dialog.getByRole('button', { name: '关闭', exact: true }).click()
      await dialog.waitFor({ state: 'hidden' })
    }

    await openSettings.click()
    await expectAgentRunner('本机')
    await system.click()
    await expectVersion('local')
    await page.waitForURL(`${origin}/settings?runner=local`)
    const workbenchTabs = page.getByRole('tablist', { name: '文件标签', exact: true })
    await workbenchTabs.getByRole('tab', { name: /会话 · 本机/ }).click()
    await localPane.locator('textarea').waitFor()
    const updatedPicker = localPane.getByRole('button', { name: /^选择模型 · .* · Updated$/ })
    assert.match(await updatedPicker.getAttribute('title'), /思考强度 高/)
    assert.deepEqual(modelRequests, [null, '1', '1'])
    assert.equal(await localPane.locator('textarea').inputValue(), '设置前草稿')
    await localPane.getByRole('tab', { name: /^设置/ }).click()
    await system.waitFor()
    assert.equal(await system.getAttribute('aria-selected'), 'true')
    assert.equal(await target.textContent(), '本机')
    await target.click()
    const targetOption = page.getByRole('option', { name: /^构建机/ })
    await targetOption.getByText(/^(?:<1|\d+) ms$/).waitFor()
    assert.equal(await targetOption.getByText('自建 Hub', { exact: true }).count(), 0)
    await page.keyboard.press('Escape')
    await switchTarget('构建机')
    await page.waitForURL(`${origin}/settings?runner=build`)
    assert.equal(await system.getAttribute('aria-selected'), 'true')
    await page.getByText('无法读取版本信息', { exact: true }).waitFor()
    async function retryBuildHealth(status) {
      fixture.buildHealth = status
      await Promise.all([
        page.waitForResponse(
          (response) => new URL(response.url()).pathname === '/r/build/api/health' && response.status() === status,
        ),
        retry.click(),
      ])
    }
    await retryBuildHealth(503)
    await page.getByText('当前执行机离线', { exact: true }).waitFor()
    await retryBuildHealth(200)
    await expectVersion('build')
    const buildHealthRequests = fixture.requests.filter((request) => request === 'GET /r/build/api/health').length

    await expectAgentRunner('构建机', true)
    await page.getByRole('button', { name: 'Claude Code详情', exact: true }).click()
    const claudeDialog = page.getByRole('dialog', { name: 'Claude Code | 构建机', exact: true })
    await claudeDialog.getByRole('button', { name: /^MCP 服务/ }).click()
    const claudeMcpSheet = page.getByRole('dialog', { name: 'MCP 服务', exact: true })
    const projectPicker = claudeMcpSheet.getByRole('combobox', { name: '项目', exact: true })
    await projectPicker.selectOption(claudeProjects[1])
    await claudeMcpSheet.getByRole('button', { name: '停用', exact: true }).click()
    await claudeMcpSheet.getByRole('button', { name: '启用', exact: true }).waitFor()
    await projectPicker.selectOption(claudeProjects[0])
    await claudeMcpSheet.getByRole('button', { name: '停用', exact: true }).waitFor()
    await claudeMcpSheet.getByRole('button', { name: '关闭', exact: true }).click()
    await claudeDialog.getByRole('button', { name: '关闭', exact: true }).click()

    await page.getByRole('button', { name: 'OpenCode详情', exact: true }).click()
    const opencodeDialog = page.getByRole('dialog', { name: 'OpenCode | 构建机', exact: true })
    await opencodeDialog.getByRole('button', { name: /^MCP 服务/ }).click()
    const opencodeMcpSheet = page.getByRole('dialog', { name: 'MCP 服务', exact: true })
    await opencodeMcpSheet.getByRole('combobox', { name: '配置文件' }).selectOption(opencodeSources[0])
    await opencodeMcpSheet.getByRole('button', { name: '添加 HTTP', exact: true }).click()
    await opencodeMcpSheet.getByRole('textbox', { name: '服务名称', exact: true }).fill('opencode-fixture')
    const opencodeEditor = opencodeMcpSheet.getByRole('textbox', { name: '服务配置 JSON', exact: true })
    assert.equal(JSON.parse(await opencodeEditor.inputValue()).type, 'remote')
    await opencodeEditor.fill('{"type":"remote","url":"https://mcp.example.test/api"}')
    await opencodeMcpSheet.getByRole('button', { name: '保存', exact: true }).click()
    await opencodeMcpSheet.getByRole('heading', { name: 'opencode-fixture', exact: true }).waitFor()
    await opencodeMcpSheet.getByRole('button', { name: '关闭', exact: true }).click()
    await opencodeDialog.getByRole('button', { name: '关闭', exact: true }).click()

    await page.getByRole('button', { name: 'Antigravity详情', exact: true }).click()
    const agyDialog = page.getByRole('dialog', { name: 'Antigravity | 构建机', exact: true })
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
    const loginButton = agyDialog.getByRole('button', { name: 'Google 登录', exact: true })
    const loginSheet = page.getByRole('dialog', { name: '沿用执行机配置', exact: true })
    const openLogin = async () => {
      await loginButton.click()
      await loginSheet.getByRole('button', { name: '获取授权链接', exact: true }).click()
      await loginSheet.getByRole('link', { name: '打开授权页', exact: true }).waitFor()
    }
    await openLogin()
    const cancelled = page.waitForResponse((response) => new URL(response.url()).pathname === `${agyLogin}/cancel`)
    await loginSheet.getByRole('button', { name: '关闭', exact: true }).click()
    assert.equal((await cancelled).status(), 204)
    await loginSheet.waitFor({ state: 'hidden' })
    await openLogin()
    await loginSheet.getByRole('button', { name: '复制授权链接', exact: true }).click()
    await loginSheet.getByRole('button', { name: '已复制', exact: true }).waitFor()
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), agyAuthUrl)
    await loginSheet.getByRole('textbox', { name: /粘贴授权码/ }).fill(' 4/fixture-code ')
    await loginSheet.getByRole('button', { name: '完成登录', exact: true }).click()
    await loginSheet.getByText('agy-fixture@example.test', { exact: true }).waitFor()
    await loginSheet.getByRole('button', { name: '关闭', exact: true }).click()
    await agyDialog.getByRole('button', { name: /^插件/ }).click()
    const agyPluginSheet = page.getByRole('dialog', { name: '插件', exact: true })
    await agyPluginSheet.getByRole('button', { name: '安装插件', exact: true }).click()
    await agyPluginSheet.getByRole('textbox', { name: '插件来源', exact: true }).fill('fixture-plugin')
    await agyPluginSheet.getByRole('button', { name: '安装', exact: true }).click()
    await agyPluginSheet.getByRole('heading', { name: 'Fixture Plugin', exact: true }).waitFor()
    await agyPluginSheet.getByRole('button', { name: '关闭', exact: true }).click()
    await agyDialog.getByRole('button', { name: '关闭', exact: true }).click()

    await settingsCategory('更新').click()
    await page.getByRole('tabpanel', { name: '更新' }).getByRole('button', { name: 'Hub详情' }).waitFor()
    assert.ok(fixture.requests.includes('GET /r/build/api/system/update'))
    assert.ok(fixture.requests.includes('GET /api/system/update'))

    const management = settingsCategory('执行机器')
    await management.click()
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
    await page.getByRole('button', { name: '添加执行机', exact: true }).click()
    const addRunner = page.getByRole('dialog', { name: '添加执行机', exact: true })
    await addRunner.getByRole('textbox').fill('安装测试执行机')
    await addRunner.getByRole('button', { name: '添加并生成安装命令' }).click()
    const install = page.getByRole('dialog', { name: '执行机已添加 · 安装测试执行机', exact: true })
    const command = install.getByRole('textbox', { name: '安装命令', exact: true })
    assert.match(await command.inputValue(), /runner-install\.ps1/)
    await install.getByRole('textbox', { name: 'Hub 地址' }).fill('invalid')
    assert.ok(await install.getByRole('button', { name: '复制安装命令' }).isDisabled())
    await install.getByRole('textbox', { name: 'Hub 地址' }).fill('https://hub.example.com:8443/')
    await install.getByRole('button', { name: 'Linux / macOS' }).click()
    const shellInstall = await command.inputValue()
    assert.match(shellInstall, /runner-install\.sh/)
    assert.ok(shellInstall.includes('install-fixture:' + 'x'.repeat(48)))
    assert.ok(shellInstall.includes('--hub-url=https://hub.example.com:8443'))
    assert.ok(shellInstall.includes('--runner-token-file='))
    await install.getByRole('button', { name: '复制安装命令' }).click()
    await install.getByRole('button', { name: '已复制' }).waitFor()
    assert.equal((await page.evaluate(() => navigator.clipboard.readText())).replaceAll('\r\n', '\n'), shellInstall)
    const download = page.waitForEvent('download')
    await install.getByRole('button', { name: '下载脚本' }).click()
    const file = await download
    assert.equal(file.suggestedFilename(), 'aiveos-install-fixture-install.sh')
    assert.equal(readFileSync(await file.path(), 'utf8'), '#!/bin/sh\n' + shellInstall + '\n')
    await install.getByRole('button', { name: '关闭' }).click()
    await page.getByRole('button', { name: '构建机 的操作', exact: true }).click()
    await page.getByRole('button', { name: '删除执行机', exact: true }).click()
    await page.getByRole('button', { name: '确认删除', exact: true }).click()
    await page.getByRole('button', { name: '构建机 的操作', exact: true }).waitFor({ state: 'hidden' })
    assert.equal(await management.getAttribute('aria-selected'), 'true')
    await page.waitForURL(`${origin}/settings?runner=local`)
    assert.ok(fixture.requests.includes('DELETE /api/runners/build'))
    await system.click()
    await expectVersion('local')
    assert.equal(
      fixture.requests.filter((request) => request === 'GET /r/build/api/health').length,
      buildHealthRequests,
    )

    await page.getByRole('button', { name: '关闭 设置', exact: true }).click()
    await localPane.locator('textarea').waitFor()
    assert.equal(await localPane.locator('textarea').inputValue(), '设置前草稿')
    await openSettings.click()
    await system.waitFor()
    assert.equal(await system.getAttribute('aria-selected'), 'true')
    await workbenchTabs.getByRole('tab', { name: /会话 · 本机/ }).click()
    await localPane.locator('textarea').waitFor()
    await page.goto(`${origin}/settings?runner=local&section=security`)
    const security = settingsCategory('安全')
    await security.waitFor()
    assert.equal(await security.getAttribute('aria-selected'), 'true')
    assert.equal(new URL(page.url()).searchParams.get('section'), 'security')
    await system.click()
    await page.waitForURL(`${origin}/settings?runner=local`)
    await security.click()
    await page.getByRole('button', { name: '登出所有设备', exact: true }).click()
    await page.getByRole('button', { name: '确认登出所有设备', exact: true }).click()
    await page.locator('#login-pin').waitFor()
    assert.ok(fixture.requests.includes('POST /api/auth/logout-all'))
  } finally {
    await context.close()
  }
}

async function checkMemoryExperienceFilters(browser, origin) {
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

async function checkAdaptedFeatures(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })
  const sessionRoots = { local: cwd + '/worktree-a', build: cwd + '/worktree-b' }
  const folders = { local: 'scratch', build: 'scratch' }
  const projectNames = { local: [], build: [] }
  const createdEntries = { local: new Map(), build: new Map() }
  const createRequests = []
  const moveRequests = []
  const sourceRefresh = Promise.withResolvers()
  const uploads = new Map()
  const uploadRequests = []
  let lostUploadAck = false
  const task = (id, output) => ({
    id,
    kind: 'tool',
    name: 'manage_task',
    title: 'status',
    status: 'done',
    input: { Action: 'status', TaskId: 'synthetic/task-79' },
    output,
  })
  const tasks = [
    task('status-1'),
    {
      id: 'update-plan',
      kind: 'tool',
      name: 'update_steps',
      title: '更新计划',
      status: 'done',
      input: {
        steps: [
          { title: 'First step', status: 'done' },
          { title: 'Second step', status: 'in_progress' },
        ],
      },
    },
    { id: 'task-command', kind: 'command', command: 'npm test', status: 'done', exitCode: 0, output: '' },
    task('status-2'),
    {
      ...task('status-3', 'Task: synthetic/task-80\nStatus: DONE\nLog: /fixture/log.txt'),
      input: { Action: 'status', TaskId: 'synthetic/task-80' },
    },
  ]
  try {
    await context.route(/\/(?:r\/[^/]+\/)?api\//, async (route) => {
      const { pathname, searchParams } = new URL(route.request().url())
      const match = /^\/r\/(local|build)(\/api\/.*)$/.exec(pathname)
      if (!match) return routeHttp(route)
      const [, runner, endpoint] = match
      const session = { ...summary(runners.find((value) => value.id === runner)), cwd: sessionRoots[runner] }
      if (endpoint === '/api/projects') {
        if (route.request().method() === 'PATCH') {
          const renamed = route.request().postDataJSON()
          assert.equal(renamed.path, sessionRoots[runner])
          projectNames[runner] = [renamed]
          return route.fulfill({ json: renamed })
        }
        return route.fulfill({
          json: {
            data: [{ id: 'root', name: '项目', path: cwd, isGitRepo: true }],
            names: projectNames[runner],
          },
        })
      }
      if (endpoint === '/api/sessions') return route.fulfill({ json: { data: [session] } })
      if (endpoint === '/api/sessions/' + threadId + '/open') return route.fulfill({ json: session })
      if (endpoint === '/api/sessions/' + threadId)
        return route.fulfill({ json: { session, turns: [{ id: 'adapted', status: 'completed', items: tasks }] } })
      const prefix = '/api/files/uploads'
      if (endpoint === prefix + '/capabilities') {
        return route.fulfill({ json: { chunkBytes: 1024 * 1024, webRtc: false } })
      }
      if (endpoint === prefix + '/check') {
        const { entries } = route.request().postDataJSON()
        return route.fulfill({
          json: {
            conflicts: entries
              .filter((entry) => entry.relativePath === '同名.txt')
              .map((entry) => ({
                relativePath: entry.relativePath,
                reason: 'exists',
                canReplace: true,
              })),
          },
        })
      }
      if (endpoint === prefix) {
        const request = route.request().postDataJSON()
        uploadRequests.push({ runner, ...request })
        const key = runner + ':' + request.id
        let upload = uploads.get(key)
        if (!upload) {
          upload = { ...request, offset: 0, state: 'pending' }
          uploads.set(key, upload)
        }
        return route.fulfill({ json: { state: upload.state, offset: upload.offset, entry: upload.entry } })
      }
      if (endpoint.startsWith(prefix + '/')) {
        const [, id, action] = endpoint.slice(prefix.length).split('/')
        const upload = uploads.get(runner + ':' + id)
        if (!upload) return route.fulfill({ status: 404, json: { error: 'upload_not_found' } })
        if (action === 'chunk') {
          assert.equal(Number(searchParams.get('offset')), upload.offset)
          upload.offset += route.request().postDataBuffer().length
          if (upload.relativePath === '拖放.txt' && !lostUploadAck) {
            lostUploadAck = true
            return route.abort('failed')
          }
        } else if (action === 'complete') {
          assert.equal(upload.offset, upload.size)
          assert.equal(route.request().postDataJSON().policy, upload.relativePath === '同名.txt' ? 'keepBoth' : 'ask')
          const name = upload.relativePath === '同名.txt' ? '同名 (1).txt' : upload.relativePath
          upload.entry = { path: upload.directory + '/' + name, name, type: 'file', size: upload.size }
          upload.state = 'complete'
          const entries = createdEntries[runner].get(upload.directory) ?? []
          createdEntries[runner].set(upload.directory, [...entries, upload.entry])
        }
        return route.fulfill({ json: { state: upload.state, offset: upload.offset, entry: upload.entry } })
      }
      if (endpoint === '/api/files') {
        const method = route.request().method()
        if (method === 'POST') {
          const { path, name, type } = route.request().postDataJSON()
          createRequests.push({ runner, path, name, type })
          const entries = createdEntries[runner].get(path) ?? []
          if (
            (path === sessionRoots[runner] && name === folders[runner]) ||
            entries.some((entry) => entry.name === name)
          )
            return route.fulfill({ status: 409, json: { error: 'file name already exists' } })
          const entry = { name, path: path + '/' + name, type, ...(type === 'file' ? { size: 0 } : {}) }
          createdEntries[runner].set(path, [...entries, entry])
          return route.fulfill({ status: 201, json: entry })
        }
        if (method === 'PATCH' || method === 'DELETE') {
          const body = route.request().postDataJSON()
          if (method === 'PATCH' && body.directory) {
            moveRequests.push({ runner, ...body })
            const parent = body.path.slice(0, body.path.lastIndexOf('/'))
            const from = createdEntries[runner].get(parent) ?? []
            const into = createdEntries[runner].get(body.directory) ?? []
            const source = from.find((entry) => entry.path === body.path)
            assert.ok(source)
            const replacement = { ...source, path: body.directory + '/' + source.name }
            createdEntries[runner].set(
              parent,
              from.filter((entry) => entry !== source),
            )
            createdEntries[runner].set(body.directory, [...into, replacement])
            return route.fulfill({ json: replacement })
          }
          assert.equal(body.type, 'directory')
          assert.equal(body.path, sessionRoots[runner] + '/' + folders[runner])
          if (method === 'PATCH') {
            folders[runner] = body.name
            return route.fulfill({
              json: { type: 'directory', path: sessionRoots[runner] + '/' + body.name, name: body.name },
            })
          }
          assert.equal(body.confirmed, true)
          folders[runner] = null
          return route.fulfill({ json: { ok: true } })
        }
        const path = searchParams.get('path')
        if (moveRequests.length === 1 && path === sessionRoots.build + '/scripts') await sourceRefresh.promise
        const added = createdEntries[runner].get(path) ?? []
        if (path === sessionRoots[runner]) {
          return route.fulfill({
            json: {
              data: [
                ...(folders[runner]
                  ? [{ name: folders[runner], path: path + '/' + folders[runner], type: 'directory' }]
                  : []),
                ...added,
              ],
            },
          })
        }
        if (path === sessionRoots[runner] + '/' + folders[runner]) {
          return route.fulfill({
            json: { data: [{ name: 'child.txt', path: path + '/child.txt', type: 'file' }, ...added] },
          })
        }
        return route.fulfill({ json: { data: added } })
      }
      if (endpoint === '/api/files/content')
        return route.fulfill({
          json: { path: searchParams.get('path'), text: 'fixture', bytes: 7, truncated: false, rev: '1' },
        })
      if (endpoint === '/api/files/diff') return route.fulfill({ json: { diff: '' } })
      if (endpoint === '/api/git/status') {
        const repoRoot = searchParams.get('root')
        return route.fulfill({
          json: {
            isRepo: true,
            repoRoot,
            branch: 'main',
            stagedRevision: 'fixture-index-one',
            upstream: null,
            ahead: 0,
            behind: 0,
            files: [
              {
                path: 'same.txt',
                fullPath: repoRoot + '/same.txt',
                index: 'M',
                working: 'M',
                staged: true,
                unstaged: true,
                untracked: false,
              },
            ],
          },
        })
      }
      if (endpoint === '/api/git/diff') {
        const staged = searchParams.get('staged')
        const added = staged === 'true' ? 'ready' : staged === 'false' ? 'draft' : 'all'
        return route.fulfill({
          json: {
            diff:
              'diff --git a/same.txt b/same.txt\n--- a/same.txt\n+++ b/same.txt\n@@ -1 +1 @@\n-old\n+' + added + '\n',
          },
        })
      }
      if (endpoint === '/api/preview/ports')
        return route.fulfill({ json: { data: [{ port: 5173, address: '127.0.0.1' }] } })
      return routeHttp(route)
    })
    await context.routeWebSocket(/\/r\/[^/]+\/ws$/, routeSocket)
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)
    await page.addInitScript(
      ({ threadId, roots }) => {
        const clipboard = {
          writeText: async (text) => {
            window.fixtureCopied = text
          },
        }
        Object.defineProperty(navigator, 'clipboard', {
          get: () => (window.fixtureClipboardDisabled ? undefined : clipboard),
        })
        if (sessionStorage.getItem('adapted-test')) return
        sessionStorage.setItem('adapted-test', 'true')
        localStorage.setItem(
          'aiveos.workbench.runners.v1',
          JSON.stringify({
            tabs: ['local', 'build'].map((runner) => ({
              id: 'runner:' + runner + ':chat:' + threadId,
              kind: 'chat',
              threadId,
              title: runner === 'local' ? '会话 · 本机' : '会话 · 构建机',
              runnerId: runner,
              cwd: roots[runner],
            })),
            paneIds: ['runner:local:chat:' + threadId],
            activeTabId: 'runner:local:chat:' + threadId,
            sidebarTab: 'files',
            sidebarOpen: true,
          }),
        )
      },
      { threadId, roots: sessionRoots },
    )
    await page.goto(origin + '/workbench')
    const sidebar = page.getByRole('complementary', { name: '工作区侧边栏' })
    const root = (path) =>
      sidebar
        .locator('span[title]')
        .and(sidebar.getByTitle(path, { exact: true }))
        .filter({ visible: true })
    const row = (name) => sidebar.getByRole('treeitem', { name, exact: true })
    const follow = sidebar.getByRole('button', { name: '跟随会话', exact: true })
    const nav = page.getByRole('navigation', { name: '工作区导航' })
    await root(sessionRoots.local).waitFor()
    await row('scratch').waitFor()
    await nav.getByRole('button', { name: '会话', exact: true }).click()
    const localProject = sidebar
      .getByRole('button')
      .filter({ has: page.locator('span', { hasText: 'worktree-a' }) })
      .and(sidebar.getByTitle(sessionRoots.local, { exact: true }))
    await localProject.click({ button: 'right' })
    await page.getByRole('menuitem', { name: '重命名项目', exact: true }).click()
    const rename = page.getByRole('dialog', { name: '重命名项目' })
    await rename.getByRole('textbox', { name: '项目名称' }).fill('AiveOS 正式工程')
    await rename.getByRole('button', { name: '保存', exact: true }).click()
    await sidebar.getByText('AiveOS 正式工程', { exact: true }).waitFor()
    assert.deepEqual(projectNames.local, [{ path: sessionRoots.local, name: 'AiveOS 正式工程' }])
    assert.equal(projectNames.build.length, 0)
    await page.reload()
    await sidebar.getByText('AiveOS 正式工程', { exact: true }).waitFor()
    await nav.getByRole('button', { name: '文件', exact: true }).click()
    await root(sessionRoots.local).waitFor()
    assert.equal(await follow.getAttribute('aria-pressed'), 'true')
    await page.getByRole('region', { name: '更新计划', exact: true }).getByText('1/2', { exact: true }).waitFor()
    const taskGroup = page.getByRole('button', { name: '已运行 1 条命令 · 调用 2 次工具', exact: true })
    await taskGroup.waitFor()
    assert.equal(await taskGroup.getAttribute('aria-expanded'), 'false')
    const task79 = page.getByRole('button', { name: /任务管理.*task-79.*2 次.*任务状态未知/ })
    assert.equal(await task79.count(), 0)
    await taskGroup.click()
    await task79.waitFor()
    await page.getByRole('button', { name: /任务管理.*task-80.*已完成/ }).click()
    await page.getByRole('button', { name: '复制日志路径' }).waitFor()
    await follow.click()
    await page.getByRole('tab').filter({ hasText: '会话 · 构建机' }).click()
    await root(sessionRoots.local).waitFor()
    const pinnedRequest = page.waitForRequest((request) => {
      const url = new URL(request.url())
      return url.pathname === '/r/local/api/files' && url.searchParams.get('path') === sessionRoots.local
    })
    await sidebar.getByRole('button', { name: '刷新文件树' }).click()
    await pinnedRequest
    await follow.click()
    await root(sessionRoots.build).waitFor()
    await row('scratch').waitFor()
    const diffRequest = page.waitForRequest((request) => {
      const url = new URL(request.url())
      return url.pathname === '/r/build/api/git/diff' && url.searchParams.get('path') === sessionRoots.build
    })
    const explorerMore = sidebar.getByRole('button', { name: '资源管理器更多操作', exact: true })
    await explorerMore.click()
    await page.getByRole('menuitem', { name: '查看当前目录改动', exact: true }).click()
    await diffRequest
    await sidebar.getByText('已暂存 · 1', { exact: true }).waitFor()
    await page.getByText('+all', { exact: true }).waitFor()
    await page.getByRole('button', { name: '关闭 全部改动 · worktree-b' }).click()
    const beforeSuggestion = sent.length
    const beforeTurns = turns.get('build').length
    const titleField = sidebar.getByRole('textbox', { name: '提交信息' })
    await sidebar.getByRole('button', { name: '请 Agent 拟提交信息' }).click()
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll('textarea')).some((t) => t.value.includes('+ready')),
    )
    assert.equal(await titleField.inputValue(), '')
    await page.getByRole('button', { name: '发送', exact: true }).click()
    const useSuggestion = sidebar.getByRole('button', { name: '采用建议 · fix: 核对会话提交范围' })
    await useSuggestion.waitFor()
    assert.equal(await titleField.inputValue(), '')
    await useSuggestion.click()
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll('textarea')).some((t) => t.value === 'fix: 核对会话提交范围'),
    )
    assert.equal(await titleField.inputValue(), 'fix: 核对会话提交范围')
    assert.equal(sent.length, beforeSuggestion + 1)
    assert.equal(sent.at(-1).runner, 'build')
    assert.equal(turns.get('build').length, beforeTurns + 1)
    sent.length = beforeSuggestion
    turns.get('build').length = beforeTurns
    await nav.getByRole('button', { name: '文件', exact: true }).click()
    await root(sessionRoots.build).waitFor()

    await sidebar.getByRole('button', { name: '新建文件', exact: true }).click()
    const fileName = sidebar.getByRole('textbox', { name: '文件名', exact: true })
    await fileName.fill('取消.txt')
    await fileName.press('Escape')
    await fileName.waitFor({ state: 'hidden' })
    assert.equal(createRequests.length, 0)

    await sidebar.getByRole('button', { name: '新建文件夹', exact: true }).click()
    const folderName = sidebar.getByRole('textbox', { name: '文件夹名', exact: true })
    await folderName.fill('scratch')
    await folderName.press('Enter')
    await sidebar.getByRole('alert').getByText('同名文件或文件夹已存在。', { exact: true }).waitFor()
    assert.equal(await folderName.inputValue(), 'scratch')
    await folderName.fill('scripts')
    await folderName.press('Enter')
    await row('scripts').waitFor()
    await row('scripts').click({ button: 'right' })
    await page.getByRole('menuitem', { name: '新建文件', exact: true }).click()
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '文件名')
    assert.equal(await row('scripts').getAttribute('aria-expanded'), 'true')
    await fileName.fill('说明.md')
    await fileName.press('Enter')
    await row('说明.md').waitFor()
    await page.getByRole('region', { name: '说明.md · 构建机', exact: true }).waitFor()
    assert.deepEqual(createRequests.slice(1), [
      { runner: 'build', path: sessionRoots.build, name: 'scripts', type: 'directory' },
      { runner: 'build', path: sessionRoots.build + '/scripts', name: '说明.md', type: 'file' },
    ])

    const scripts = `${sessionRoots.build}/scripts`
    const scratch = `${sessionRoots.build}/scratch`
    const moveRow = (directory) => row('说明.md').and(sidebar.locator(`[data-drop-directory="${directory}"]`))
    const editor = page.getByRole('region', { name: '说明.md · 构建机', exact: true })
    await editor.getByRole('button', { name: '编辑文件' }).click()
    await editor.getByRole('textbox', { name: '文件内容' }).fill('未保存的草稿')
    await moveRow(scripts).dragTo(row('scratch'))
    await sidebar.getByRole('alert').filter({ hasText: '请先完成文件编辑或等待保存完成，再移动。' }).waitFor()
    assert.equal(moveRequests.length, 0)
    await editor.getByRole('button', { name: '取消编辑' }).click()
    await page.getByRole('button', { name: '放弃修改', exact: true }).click()

    const movedRead = page.waitForRequest((request) => {
      const url = new URL(request.url())
      return url.pathname === '/r/build/api/files/content' && url.searchParams.get('path') === `${scratch}/说明.md`
    })
    await Promise.all([moveRow(scripts).dragTo(row('scratch')), moveRow(scratch).waitFor(), movedRead])
    assert.equal(await moveRow(scripts).count(), 0)
    sourceRefresh.resolve()
    assert.equal(uploadRequests.length, 0)
    await moveRow(scratch).click({ button: 'right' })
    await page.getByRole('menuitem', { name: '移动到…', exact: true }).click()
    const picker = page.getByRole('dialog', { name: '移动 说明.md', exact: true })
    await picker.getByRole('button', { name: 'scripts', exact: true }).click()
    await picker.getByRole('button', { name: '移到此文件夹', exact: true }).click()
    await moveRow(scripts).waitFor()
    await moveRow(scratch).waitFor({ state: 'hidden' })
    assert.deepEqual(moveRequests, [
      { runner: 'build', path: `${scripts}/说明.md`, directory: scratch, type: 'file' },
      { runner: 'build', path: `${scratch}/说明.md`, directory: scripts, type: 'file' },
    ])
    await row('scratch').click()
    await page.getByRole('button', { name: '关闭 说明.md', exact: true }).click()

    await row('scripts').focus()
    await explorerMore.click()
    await page.getByRole('menuitem', { name: '上传', exact: true }).press('ArrowRight')
    await page.getByRole('menuitem', { name: '上传文件夹', exact: true }).waitFor()
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('menuitem', { name: '上传文件', exact: true }).click()
    await (await chooser).setFiles({ name: '同名.txt', mimeType: 'text/plain', buffer: Buffer.from('fixture') })
    const transfer = await page.evaluateHandle(() => {
      const data = new DataTransfer()
      data.items.add(new File(['drag and drop'], '拖放.txt'))
      return data
    })
    await row('scripts').dispatchEvent('drop', { dataTransfer: transfer })
    await transfer.dispose()
    await sidebar.getByRole('button', { name: '上传队列', exact: true }).click()
    const uploadQueue = page.getByRole('dialog', { name: '上传队列', exact: true })
    await uploadQueue.getByText('构建机', { exact: true }).first().waitFor()
    await uploadQueue.getByRole('button', { name: '保留两份', exact: true }).click()
    await uploadQueue.getByText('已完成', { exact: true }).nth(1).waitFor()
    assert.equal(lostUploadAck, true)
    assert.ok(
      uploadRequests.every(
        (upload) => upload.runner === 'build' && upload.directory === sessionRoots.build + '/scripts',
      ),
    )
    await uploadQueue.getByRole('button', { name: '关闭', exact: true }).click()
    await row('同名 (1).txt').waitFor()
    await row('拖放.txt').waitFor()

    await row('scratch').click({ button: 'right' })
    const copy = page.getByRole('menuitem', { name: '复制相对路径', exact: true })
    const box = await copy.boundingBox()
    await copy.click()
    const notice = page.getByRole('status').filter({ hasText: '已复制路径' })
    await notice.waitFor()
    const noticeBox = await notice.boundingBox()
    assert.ok(Math.abs(noticeBox.x - (box.x + box.width / 2)) < 40)
    assert.equal(await page.evaluate(() => window.fixtureCopied), 'scratch')
    await notice.waitFor({ state: 'hidden' })
    await page.evaluate(() => {
      window.fixtureClipboardDisabled = true
      const target = document.createElement('textarea')
      target.id = 'fixture-paste-target'
      document.body.append(target)
    })
    const pasteTarget = page.locator('#fixture-paste-target')
    await pasteTarget.fill('clipboard before copying a folder path')
    await pasteTarget.press('ControlOrMeta+a')
    await pasteTarget.press('ControlOrMeta+c')
    for (const [label, expected] of [
      ['复制相对路径', 'scratch'],
      ['复制绝对路径', `${sessionRoots.build}/scratch`],
    ]) {
      await row('scratch').click({ button: 'right' })
      await page.getByRole('menuitem', { name: label, exact: true }).click()
      await notice.waitFor()
      await pasteTarget.fill('')
      await pasteTarget.press('ControlOrMeta+v')
      assert.equal(await pasteTarget.inputValue(), expected, label)
      await notice.waitFor({ state: 'hidden' })
    }
    await page.evaluate(() => {
      document.execCommand = () => true
    })
    await row('scratch').click({ button: 'right' })
    await copy.click()
    await page.getByRole('status').filter({ hasText: '复制失败，请重试' }).waitFor()
    await page.evaluate(() => {
      delete document.execCommand
    })

    await row('scratch').click()
    await row('child.txt').click()
    const filePane = page.getByRole('region', { name: 'child.txt · 构建机', exact: true })
    await filePane.waitFor()
    await filePane.getByRole('button', { name: '更多文件操作', exact: true }).click()
    await page.getByRole('menuitem', { name: '复制路径', exact: true }).click()
    await page.getByRole('menuitem', { name: '已复制', exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await pasteTarget.fill('')
    await pasteTarget.press('ControlOrMeta+v')
    assert.equal(await pasteTarget.inputValue(), sessionRoots.build + '/scratch/child.txt')
    await pasteTarget.evaluate((target) => {
      target.remove()
      window.fixtureClipboardDisabled = false
    })
    await row('scratch').click({ button: 'right' })
    await page.getByRole('menuitem', { name: '更名', exact: true }).click()
    await page.getByRole('textbox', { name: '新文件夹名' }).fill('renamed')
    await page.getByRole('button', { name: '确认更名' }).click()
    await row('renamed').waitFor()
    await row('child.txt').waitFor()
    await row('renamed').click({ button: 'right' })
    await page.getByRole('menuitem', { name: '删除', exact: true }).click()
    await page.getByRole('button', { name: '确认删除' }).last().click()
    await row('renamed').waitFor({ state: 'hidden' })
    await page.getByRole('region', { name: 'child.txt · 构建机', exact: true }).waitFor({ state: 'hidden' })
    await page.getByRole('tab').filter({ hasText: '会话 · 构建机' }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: '关闭其他标签页', exact: true }).click()
    await page.getByRole('tab').filter({ hasText: '会话 · 本机' }).waitFor({ state: 'hidden' })

    await page.close()
    const mobile = await context.newPage()
    await mobile.setViewportSize({ width: 390, height: 820 })
    await mobile.goto(origin + '/r/build/files')
    await mobile.getByRole('button', { name: '文件操作', exact: true }).click()
    await mobile.getByRole('menuitem', { name: '新建文件夹', exact: true }).click()
    const mobileCreate = mobile.getByRole('dialog', { name: '新建文件夹', exact: true })
    await mobileCreate.getByRole('textbox', { name: '文件夹名', exact: true }).fill('手机目录')
    await mobileCreate.getByRole('button', { name: '创建', exact: true }).click()
    await mobile.getByRole('button', { name: '手机目录', exact: true }).waitFor()
    assert.deepEqual(createRequests.at(-1), { runner: 'build', path: cwd, name: '手机目录', type: 'directory' })
    await mobile.getByRole('button', { name: '文件操作', exact: true }).click()
    const mobileChooser = mobile.waitForEvent('filechooser')
    await mobile.getByRole('menuitem', { name: '上传文件', exact: true }).click()
    await (await mobileChooser).setFiles({
      name: '手机上传.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('mobile'),
    })
    await mobile.getByRole('button', { name: '手机上传.txt 6 B', exact: true }).waitFor()
    assert.equal(uploadRequests.at(-1).directory, cwd)

    await mobile.getByRole('button', { name: '改动', exact: true }).click()
    const drafts = mobile.getByRole('textbox', { name: '提交信息' })
    await drafts.fill('保留提交草稿')
    const parts = mobile.getByRole('button', { name: 'same.txt 部分暂存 修改', exact: true })
    assert.equal(await parts.count(), 2)
    const stage = await mobile.getByRole('button', { name: '暂存 same.txt', exact: true }).boundingBox()
    assert.ok(stage.width >= 44 && stage.height >= 44)
    const selectFile = mobile.getByRole('checkbox', { name: '选择 same.txt' })
    assert.equal(await selectFile.count(), 0)
    await mobile.getByRole('button', { name: '多选', exact: true }).click()
    await selectFile.check()
    assert.equal(await mobile.getByRole('button', { name: /提交已暂存/ }).count(), 0)
    await mobile.getByRole('button', { name: '暂存选中 (1)' }).waitFor()
    await parts.first().click()
    await mobile.getByRole('button', { name: '仅看修改' }).click()
    assert.ok((await mobile.getByText('+draft', { exact: true }).boundingBox()).height <= 26)
    await mobile.getByRole('button', { name: '返回改动' }).click()
    assert.ok(await selectFile.isChecked())
    await mobile.getByRole('button', { name: '取消', exact: true }).click()
    await parts.last().click()
    await mobile.getByText('+ready', { exact: true }).waitFor()
    assert.equal(await mobile.getByText('+draft', { exact: true }).count(), 0)
    await mobile.getByRole('button', { name: '返回改动' }).click()
    assert.equal(await drafts.inputValue(), '保留提交草稿')
    await parts.first().click()
    await mobile.getByText('+draft', { exact: true }).waitFor()
    await mobile.getByRole('button', { name: '返回改动' }).click()
    await mobile.getByRole('button', { name: '预览', exact: true }).click()
    await mobile.getByRole('button', { name: ':5173 监听中' }).waitFor()
    await mobile.getByRole('textbox', { name: '开发服务地址' }).fill('https://example.invalid')
    await mobile.getByRole('button', { name: '打开', exact: true }).click()
    await mobile.getByRole('alert').filter({ hasText: '本机 HTTP 地址' }).waitFor()

    const mount = '/api/preview-app/' + 'a'.repeat(48)
    let pageLoads = 0
    await mobile.route('**/api/preview-session', (route) => {
      assert.equal(route.request().postDataJSON().runner, 'build')
      assert.equal(route.request().postDataJSON().port, 5173)
      return route.fulfill({ json: { mount } })
    })
    await mobile.route('**' + mount + '/**', (route) => {
      pageLoads++
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><meta charset="utf-8"><p>订单预览</p><script>parent.postMessage({type:"aiveos-preview",kind:"ready",width:innerWidth,height:innerHeight},location.origin)</script>',
      })
    })
    await mobile.getByRole('textbox', { name: '开发服务地址' }).fill('5173/orders?key=hidden#private')
    await mobile.getByRole('button', { name: '打开', exact: true }).click()
    const preview = mobile.locator('iframe[title="端口 5173 预览"]')
    await preview.contentFrame().getByText('订单预览').waitFor()
    assert.equal(await preview.getAttribute('sandbox'), 'allow-scripts allow-forms')
    assert.ok((await preview.boundingBox()).height > 820 * 0.85)
    await mobile.getByRole('button', { name: '预览选项', exact: true }).click()
    await mobile.getByRole('menuitem', { name: '全屏预览', exact: true }).click()
    await mobile.getByRole('button', { name: '退出全屏' }).click()
    await mobile.getByRole('button', { name: '返回服务列表' }).click()
    await mobile.getByRole('button', { name: '命名服务 5173' }).click()
    await mobile.getByRole('textbox', { name: '服务名称' }).fill('订单前端')
    await mobile.getByRole('button', { name: '保存服务名称' }).click()
    await mobile.getByRole('button', { name: '固定服务 5173' }).click()
    await mobile.getByText('已固定', { exact: true }).waitFor()
    assert.equal(await mobile.evaluate(() => JSON.stringify(localStorage).includes('key=hidden')), false)
    await mobile.getByRole('button', { name: '返回预览' }).click()
    await preview.contentFrame().getByText('订单预览').waitFor()
    assert.equal(pageLoads, 1)
    await mobile.getByRole('button', { name: '预览选项', exact: true }).click()
    await mobile.getByRole('menuitem', { name: '反馈给 Agent', exact: true }).click()
    const feedback = mobile.getByRole('dialog', { name: '反馈给 Agent' })
    await feedback.getByText(/localhost:5173\/orders/).waitFor()
    assert.equal((await feedback.innerText()).includes('key=hidden'), false)
    await feedback.getByRole('button', { name: '取消反馈' }).click()

    console.log('Adapted editor, explorer, Git, preview and AGY presentation smoke passed.')
  } finally {
    sourceRefresh.resolve()
    await context.close()
  }
}

async function checkWorkbenchRecording(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 850 }, serviceWorkers: 'block' })
  try {
    const reportPath = recordingReportPath
    const report = recordingReport
    const mount = '/api/preview-app/' + '9'.repeat(48)
    await context.route(/\/(?:r\/[^/]+\/)?api\//, (route) => {
      const url = new URL(route.request().url())
      if (url.pathname.startsWith(mount + '/')) {
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: '<!doctype html><h1>录制样例应用</h1><script>parent.postMessage({type:"aiveos-preview",kind:"ready"},location.origin)</script>',
        })
      }
      if (url.pathname === '/api/preview-session') return route.fulfill({ json: { mount } })
      if (url.pathname === `/r/local/api/sessions/${threadId}`) {
        const text = `[样例报告](sandbox:${reportPath}) · [样例应用](http://localhost:5173/orders)`
        return route.fulfill({
          json: {
            session: summary(runners[0]),
            turns: [
              { id: 'recording-example', status: 'completed', items: [item('recording-links', 'assistant', text)] },
            ],
          },
        })
      }
      if (url.pathname === '/r/local/api/files/content' && url.searchParams.get('path') === reportPath) {
        return route.fulfill({
          json: { path: reportPath, text: report, bytes: Buffer.byteLength(report), truncated: false },
        })
      }
      if (url.pathname === '/r/local/api/files/download') return route.continue()
      return routeHttp(route)
    })
    await context.routeWebSocket(/\/r\/[^/]+\/ws$/, routeSocket)
    await context.addInitScript(() => {
      if (window.top !== window) return
      const capture = { surface: 'window', targets: [], frames: 0, stops: 0, audio: null, resize: false }
      window.fixtureRecording = capture
      window.RestrictionTarget = {
        async fromElement(target) {
          capture.targets.push(target instanceof HTMLIFrameElement ? target.title : target.className)
          return target
        },
      }
      Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
        async value(options) {
          capture.audio = options.audio
          capture.frames = 0
          capture.resize = false
          // Simulate the managed browser picker while recording real video frames.
          const canvas = document.createElement('canvas')
          canvas.width = 160
          canvas.height = 90
          const draw = canvas.getContext('2d')
          const timer = window.setInterval(() => {
            if (capture.resize && canvas.width === 160) {
              canvas.width = 94
              canvas.height = 118
            }
            draw.fillStyle = capture.resize ? '#22953c' : '#1854b7'
            draw.fillRect(0, 0, canvas.width, canvas.height)
            capture.frames++
          }, 50)
          const stream = canvas.captureStream(20)
          const [track] = stream.getVideoTracks()
          track.getSettings = () => ({ displaySurface: capture.surface })
          track.restrictTo = async () => {}
          const stop = track.stop.bind(track)
          track.stop = () => {
            window.clearInterval(timer)
            capture.stops++
            stop()
          }
          return stream
        },
      })
    })
    const page = await context.newPage()
    const faults = []
    let downloads = 0
    page.on('pageerror', (error) => faults.push(error.message))
    page.on('download', () => downloads++)
    await page.goto(origin + '/workbench')
    const sidebar = page.getByRole('complementary', { name: '工作区侧边栏' })
    await sidebar.getByTitle('会话 · 本机', { exact: true }).click()
    async function select(menu, name) {
      await page.getByRole('button', { name: menu, exact: true }).click()
      await page.getByRole('menuitem', { name, exact: true }).click()
    }
    const sessionMenu = '更多会话操作'
    const fileMenu = '更多文件操作'
    const appMenu = '预览选项'
    assert.equal(await page.getByRole('button', { name: '录制会话', exact: true }).count(), 0)
    await select(sessionMenu, '录制会话')
    const denied = page.getByRole('dialog', { name: '无法录制' })
    await denied.getByRole('alert').filter({ hasText: '选择当前 AiveOS 标签页' }).waitFor()
    assert.deepEqual(await page.evaluate(() => window.fixtureRecording.targets), [])
    assert.equal(await page.evaluate(() => window.fixtureRecording.stops), 1)
    await denied.getByRole('button', { name: '关闭', exact: true }).click()
    await denied.waitFor({ state: 'hidden' })
    await page.waitForFunction(() => document.body.style.pointerEvents !== 'none')
    await page.evaluate(() => {
      window.fixtureRecording.surface = 'browser'
    })

    async function start(menu, name) {
      await select(menu, name)
      await page.getByRole('button', { name: '停止录制', exact: true }).waitFor()
      await page.waitForFunction(() => window.fixtureRecording.frames >= 6)
    }

    const viewer = page.getByRole('dialog', { name: '录制预览' })
    const stop = page.getByRole('button', { name: '停止录制', exact: true })
    await start(sessionMenu, '录制会话')
    const framesBeforeResize = await page.evaluate(() => {
      window.fixtureRecording.resize = true
      return window.fixtureRecording.frames
    })
    await page.waitForFunction((before) => window.fixtureRecording.frames >= before + 12, framesBeforeResize)
    await stop.click()
    const player = viewer.locator('video[src^="blob:"]')
    const playback = await player.evaluate(async (video) => {
      video.muted = true
      await video.play()
      const canvas = document.createElement('canvas')
      canvas.width = video.videoWidth
      canvas.height = video.videoHeight
      const context = canvas.getContext('2d', { willReadFrequently: true })
      const sizes = new Set()
      let blue = false
      let green = false
      for (let i = 0; i < 60 && !video.ended; i++) {
        sizes.add(video.videoWidth + 'x' + video.videoHeight)
        context.drawImage(video, 0, 0, canvas.width, canvas.height)
        const [r, g, b] = context.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data
        blue ||= b > r + 60 && b > g + 50
        green ||= g > r + 60 && g > b + 50
        await new Promise((resolve) => setTimeout(resolve, 30))
      }
      return { sizes: [...sizes], blue, green, ended: video.ended }
    })
    assert.deepEqual(playback, { sizes: ['160x90'], blue: true, green: true, ended: true })
    assert.equal(downloads, 0, 'stopping a recording must only open its preview')
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      viewer.getByRole('button', { name: '下载视频', exact: true }).click(),
    ])
    assert.match(download.suggestedFilename(), /\.(?:mp4|webm)$/)
    assert.ok(readFileSync(await download.path()).length > 0, 'the recording must contain video data')
    await viewer.getByRole('button', { name: '关闭', exact: true }).click()
    await viewer.waitFor({ state: 'hidden' })

    await page.getByRole('link', { name: '样例报告', exact: true }).click()
    await page.frameLocator('iframe[title="预览 recording-demo.html"]').getByRole('heading').waitFor()
    assert.equal(await page.getByRole('button', { name: '录制预览', exact: true }).count(), 0)
    const [reportDownload] = await Promise.all([page.waitForEvent('download'), select(fileMenu, '下载文件')])
    assert.equal(reportDownload.suggestedFilename(), 'recording-demo.html')
    assert.equal(readFileSync(await reportDownload.path(), 'utf8'), report)
    await start(fileMenu, '录制预览')
    await page.getByRole('button', { name: '源码', exact: true }).click()
    await viewer.locator('video[src^="blob:"]').waitFor()
    await viewer.getByRole('button', { name: '关闭', exact: true }).click()
    await viewer.waitFor({ state: 'hidden' })

    await page.getByRole('button', { name: '在执行机预览', exact: true }).click()
    await page.frameLocator('iframe[title="端口 5173 预览"]').getByRole('heading', { name: '录制样例应用' }).waitFor()
    await start(appMenu, '录制预览')
    await stop.click()
    await viewer.locator('video[src^="blob:"]').waitFor()
    const capture = await page.evaluate(() => window.fixtureRecording)
    assert.match(capture.targets[0], /workbench-chat-scroll/)
    assert.deepEqual(capture.targets.slice(1), ['预览 recording-demo.html', '端口 5173 预览'])
    assert.equal(capture.stops, 4)
    assert.equal(capture.audio, false)
    assert.equal(downloads, 2)
    assert.deepEqual(faults, [])
    console.log('Workbench session, HTML and app recording smoke passed.')
  } finally {
    await context.close()
  }
}

const vite = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  server: { host: '127.0.0.1', port: 0, open: false, watch: null, hmr: false },
  plugins: [
    {
      name: 'workbench-download-fixture',
      configureServer(server) {
        server.middlewares.use('/r/local/api/files/download', (req, res, next) => {
          if (new URL(req.url, 'http://localhost').searchParams.get('path') !== recordingReportPath) return next()
          res.setHeader('Content-Type', 'application/octet-stream')
          res.setHeader('Content-Disposition', 'attachment; filename="recording-demo.html"')
          res.end(recordingReport)
        })
      },
    },
  ],
})

let browser
try {
  await vite.listen()
  const { port } = vite.httpServer.address()
  const origin = `http://127.0.0.1:${port}`
  const executablePath = [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  ].find(existsSync)
  browser = await chromium.launch({ executablePath, headless: true })
  await checkWorkbenchRecording(browser, origin)
  await checkTabScrolling(browser, origin)
  await checkMobileRunnerSwitch(browser, origin)
  await checkSplitPanes(browser, origin)
  await checkMemoryExperienceFilters(browser, origin)
  await checkModelPicker(browser, origin)
  await checkChatSend(browser, origin)
  await checkAdaptedFeatures(browser, origin)
  const context = await browser.newContext({ viewport: { width: 1440, height: 850 }, serviceWorkers: 'block' })
  await context.route(/\/(?:r\/[^/]+\/)?api\//, (route) => routeHttp(route))
  await context.routeWebSocket(/\/r\/[^/]+\/ws(?:\/terminal(?:\?.*)?)?$/, routeSocket)
  const page = await context.newPage()
  page.setDefaultTimeout(12_000)
  page.on('pageerror', (error) => faults.push(error.message))
  await page.goto(`${origin}/`)
  await page.waitForURL('**/workbench')
  const sidebar = page.getByRole('complementary', { name: '工作区侧边栏' })
  const search = sidebar.getByRole('searchbox', { name: '搜索会话标题' })
  const localProjects = sidebar.getByRole('button', { name: '本机 的项目', exact: true })
  const buildProjects = sidebar.getByRole('button', { name: '构建机 的项目', exact: true })
  await buildProjects.getByTitle('在线', { exact: true }).waitFor()
  await buildProjects.getByText(/^(?:<1|\d+) ms$/, { exact: true }).waitFor()
  assert.equal((await buildProjects.getAttribute('aria-describedby')) !== null, true)
  await sidebar.getByTitle('会话 · 本机', { exact: true }).waitFor()
  await sidebar.getByTitle('会话 · 构建机', { exact: true }).waitFor()
  await buildProjects.click()
  assert.equal(await buildProjects.getAttribute('aria-expanded'), 'false')
  await sidebar.getByTitle('会话 · 构建机', { exact: true }).waitFor({ state: 'hidden' })
  assert.ok(await sidebar.getByTitle('会话 · 本机', { exact: true }).isVisible())
  await search.fill('构建机')
  await sidebar.getByTitle('会话 · 本机', { exact: true }).waitFor({ state: 'hidden' })
  await sidebar.getByTitle('会话 · 构建机', { exact: true }).waitFor()
  assert.deepEqual(
    searches.sort((first, second) => first.runner.localeCompare(second.runner)),
    [
      { runner: 'build', search: '构建机' },
      { runner: 'local', search: '构建机' },
    ],
  )
  await search.clear()
  await sidebar.getByTitle('会话 · 本机', { exact: true }).waitFor()
  await sidebar.getByTitle('会话 · 构建机', { exact: true }).waitFor({ state: 'hidden' })
  await buildProjects.press('Enter')
  await sidebar.getByTitle('会话 · 构建机', { exact: true }).waitFor()

  await page.keyboard.press('ControlOrMeta+k')
  const palette = page.getByRole('dialog', { name: '命令面板' })
  const paletteSearch = palette.getByRole('combobox', { name: '搜索会话或命令' })
  await paletteSearch.fill('会话 · 本机')
  await palette.getByRole('option', { name: /^会话 · 本机 本机$/ }).waitFor()
  await paletteSearch.press('Enter')
  await palette.waitFor({ state: 'hidden' })
  const buildSession = sidebar.getByTitle('会话 · 构建机', { exact: true })
  const sessionMenu = page.getByRole('menu', { name: '会话操作', exact: true })
  await buildSession.click({ button: 'right' })
  assert.equal(await buildSession.getAttribute('aria-current'), null)
  await sessionMenu.getByRole('menuitem', { name: '置顶', exact: true }).click()
  await buildSession.getByLabel('已置顶').waitFor()
  assert.deepEqual([...pins], [['build', true]])
  await buildSession.press('Shift+F10')
  await sessionMenu.getByRole('menuitem', { name: '取消置顶', exact: true }).click()
  await buildSession.getByLabel('已置顶').waitFor({ state: 'hidden' })
  await buildSession.click({ button: 'right' })
  await sessionMenu.getByRole('menuitem', { name: '重命名', exact: true }).click()
  const rename = page.getByRole('dialog', { name: '重命名会话', exact: true })
  assert.equal(await rename.getByRole('textbox').inputValue(), '会话 · 构建机')
  await rename.getByRole('button', { name: '关闭', exact: true }).click()
  await buildSession.click({ button: 'right' })
  await sessionMenu.getByRole('menuitem', { name: '删除会话', exact: true }).click()
  await page.getByText('删除这个会话？', { exact: true }).waitFor()
  await page.getByRole('button', { name: '取消', exact: true }).click()
  await buildSession.click({ button: 'right' })
  await sessionMenu.getByRole('menuitem', { name: '分屏打开', exact: true }).click()
  const local = page.getByRole('region', { name: '会话 · 本机 · 本机', exact: true })
  const build = page.getByRole('region', { name: '会话 · 构建机 · 构建机', exact: true })
  await local.locator('textarea').waitFor()
  await build.locator('textarea').waitFor()
  await local.getByRole('tab', { selected: true }).getByText('本机', { exact: true }).waitFor()
  await build.getByRole('tab', { selected: true }).getByText('构建机', { exact: true }).waitFor()
  await buildProjects.click()
  await buildSession.waitFor({ state: 'hidden' })
  await page.keyboard.press('ControlOrMeta+b')
  await build.getByRole('tab', { selected: true }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '在左侧定位会话', exact: true }).click()
  await buildSession.waitFor()
  assert.equal(await buildSession.getAttribute('aria-current'), 'true')
  const footer = page.getByRole('contentinfo', { name: '焦点分屏状态栏', exact: true })
  await local.locator('textarea').click()
  await footer.getByText('本机 已连接', { exact: true }).waitFor()
  await footer.getByText(/^(?:<1|\d+) ms$/).waitFor()
  await build.locator('textarea').click()
  await footer.getByText('构建机 已连接', { exact: true }).waitFor()
  await footer.getByText(/^(?:<1|\d+) ms$/).waitFor()
  const runnerMenu = page.getByRole('menu', { name: 'Runner 操作', exact: true })
  const renameRunner = page.getByRole('dialog', { name: '重命名 Runner', exact: true })
  const runnerNameInput = renameRunner.getByRole('textbox', { name: 'Runner 名称', exact: true })
  const saveRunnerName = renameRunner.getByRole('button', { name: '保存', exact: true })
  await buildProjects.click({ button: 'right' })
  await runnerMenu.getByRole('menuitem', { name: '重命名 Runner', exact: true }).click()
  assert.equal(await runnerNameInput.inputValue(), '构建机')
  assert.ok(await saveRunnerName.isDisabled())
  await runnerNameInput.fill('保存失败')
  await saveRunnerName.click()
  await renameRunner.getByRole('alert').waitFor()
  assert.equal(await runnerNameInput.inputValue(), '保存失败')
  await runnerNameInput.fill('构建工作站')
  await runnerNameInput.press('Enter')
  await renameRunner.waitFor({ state: 'hidden' })
  const renamedRunner = sidebar.getByRole('button', { name: '构建工作站 的项目', exact: true })
  await renamedRunner.waitFor()
  const renamedRunnerPane = page.getByRole('region', { name: '会话 · 构建机 · 构建工作站', exact: true })
  await renamedRunnerPane.getByRole('tab', { selected: true }).getByText('构建工作站', { exact: true }).waitFor()
  assert.equal(await renamedRunner.getAttribute('aria-expanded'), 'true')
  await renamedRunner.press('Shift+F10')
  await runnerMenu.getByRole('menuitem', { name: '重命名 Runner', exact: true }).click()
  await runnerNameInput.fill('构建机')
  await saveRunnerName.click()
  await buildProjects.waitFor()
  await build.locator('textarea').waitFor()
  await page.getByRole('button', { name: '右侧检查器', exact: true }).click()
  const inspector = page.getByRole('complementary', { name: '检查器', exact: true })
  const active = inspector.getByRole('region', { name: '活跃 Agent', exact: true })
  const recent = inspector.getByRole('region', { name: '最近 Agent', exact: true })
  await recent.getByText('会话 · 构建机', { exact: true }).waitFor()
  const generatedTitle = '从首条消息生成的标题'
  titles.set('build', generatedTitle)
  sendEvent(sockets.get('build'), { kind: 'thread.title', threadId, title: generatedTitle })
  await sidebar.getByTitle(generatedTitle, { exact: true }).waitFor()
  await recent.getByText(generatedTitle, { exact: true }).waitFor()
  const generatedPane = page.getByRole('region', { name: `${generatedTitle} · 构建机`, exact: true })
  await generatedPane.getByRole('tab', { selected: true }).getByText(generatedTitle, { exact: true }).waitFor()
  async function renameBuildSession(row, title) {
    await row.click({ button: 'right' })
    await sessionMenu.getByRole('menuitem', { name: '重命名', exact: true }).click()
    await rename.getByRole('textbox').fill(title)
    await rename.getByRole('button', { name: '保存', exact: true }).click()
    const updatedRow = sidebar.getByTitle(title, { exact: true })
    await updatedRow.waitFor()
    return updatedRow
  }
  const newTitle = '构建会话新标题'
  await renameBuildSession(recent.getByRole('button', { name: new RegExp(`^${generatedTitle}`) }), newTitle)
  const renamedPane = page.getByRole('region', { name: `${newTitle} · 构建机`, exact: true })
  const renamedTab = renamedPane.getByRole('tab', { selected: true }).getByText(newTitle, { exact: true })
  await renamedTab.waitFor()
  await recent.getByText(newTitle, { exact: true }).waitFor()
  assert.deepEqual([...titles], [['build', newTitle]])
  await local.getByRole('tab', { selected: true }).getByText('会话 · 本机', { exact: true }).waitFor()
  await recent.getByText('会话 · 本机', { exact: true }).waitFor()
  sendEvent(sockets.get('build'), { kind: 'session.status', threadId, status: 'waitingInput' })
  await renamedPane.getByRole('tab', { selected: true }).getByTitle('等待处理', { exact: true }).waitFor()
  const activeRow = active.getByRole('button', { name: newTitle, exact: true })
  await activeRow.waitFor()
  await renamedTab.waitFor()
  await activeRow.click({ button: 'right' })
  await sessionMenu.getByRole('menuitem', { name: '重命名', exact: true }).click()
  const sessionName = rename.getByRole('textbox', { name: '会话名称', exact: true })
  assert.equal(await sessionName.inputValue(), newTitle)
  await sessionName.fill('保存会话失败')
  await sessionName.press('Enter')
  await rename.getByRole('alert').getByText('无法保存会话名称', { exact: true }).waitFor()
  await sessionName.fill('活跃会话新标题')
  await sessionName.press('Enter')
  await rename.waitFor({ state: 'hidden' })
  await active.getByRole('button', { name: '活跃会话新标题', exact: true }).waitFor()
  await sidebar.getByTitle('活跃会话新标题', { exact: true }).waitFor()
  const activePane = page.getByRole('region', { name: '活跃会话新标题 · 构建机', exact: true })
  await activePane.getByRole('tab', { selected: true }).getByText('活跃会话新标题', { exact: true }).waitFor()
  assert.deepEqual([...titles], [['build', '活跃会话新标题']])
  sendEvent(sockets.get('build'), { kind: 'session.status', threadId, status: 'idle' })
  await renameBuildSession(sidebar.getByTitle('活跃会话新标题', { exact: true }), '会话 · 构建机')
  await recent.getByText('会话 · 构建机', { exact: true }).waitFor()
  await inspector.getByRole('button', { name: '关闭检查器', exact: true }).click()
  const localBox = await local.boundingBox()
  const buildBox = await build.boundingBox()
  assert.ok(
    Math.abs(localBox.y - buildBox.y) <= 2 && buildBox.x >= localBox.x + localBox.width - 2,
    'side-by-side panes',
  )
  await selectLayout(page, '上下分屏')
  const top = await local.boundingBox()
  const bottom = await build.boundingBox()
  assert.ok(Math.abs(top.x - bottom.x) <= 2 && bottom.y >= top.y + top.height - 2, 'stacked panes')
  await selectLayout(page, '四分屏')
  assert.equal(await page.getByRole('region', { name: /^空白分屏 / }).count(), 2)
  await selectLayout(page, '左右分屏')

  sendEvent(sockets.get('local'), {
    kind: 'diff.updated',
    threadId,
    turnId: 'desktop-diff',
    diff: [
      'diff --git a/src/one.ts b/src/one.ts',
      '--- a/src/one.ts',
      '+++ b/src/one.ts',
      '@@ -1 +1 @@',
      '-old one',
      '+new one',
      'diff --git a/docs/two.md b/docs/two.md',
      '--- a/docs/two.md',
      '+++ b/docs/two.md',
      '@@ -1 +1 @@',
      '-old two',
      '+new two',
    ].join('\n'),
  })
  await local.getByRole('button', { name: '查看改动', exact: true }).click()
  const turnDiff = page.getByRole('dialog', { name: '本轮文件改动', exact: true })
  await turnDiff.getByText('one.ts', { exact: true }).waitFor()
  await turnDiff.getByText('two.md', { exact: true }).waitFor()
  assert.ok((await turnDiff.boundingBox()).width >= 1000)
  assert.equal(await turnDiff.locator('details[open]').count(), 0)
  assert.equal(await turnDiff.getByText('+new one', { exact: true }).count(), 0)
  await turnDiff.getByText('one.ts', { exact: true }).click()
  await turnDiff.getByText('+new one', { exact: true }).waitFor()
  assert.equal(await turnDiff.getByText('+new two', { exact: true }).count(), 0)
  await turnDiff.getByText('two.md', { exact: true }).click()
  await turnDiff.getByText('+new two', { exact: true }).waitFor()
  await turnDiff.getByText('one.ts', { exact: true }).click()
  await turnDiff.getByText('+new one', { exact: true }).waitFor({ state: 'hidden' })
  assert.ok(await turnDiff.getByText('+new two', { exact: true }).isVisible())
  await turnDiff.getByRole('button', { name: '关闭', exact: true }).click()
  await local.getByRole('button', { name: '查看改动', exact: true }).click()
  await turnDiff.getByText('one.ts', { exact: true }).waitFor()
  assert.equal(await turnDiff.locator('details[open]').count(), 0)
  await turnDiff.getByRole('button', { name: '关闭', exact: true }).click()

  await submit(local, '本机输入', '本机 回复 本机输入')
  await submit(build, '构建机输入', '构建机 回复 构建机输入')
  assert.deepEqual(
    sent
      .filter(({ message }) => message.type === 'startTurn')
      .map(({ runner, message }) => [runner, message.threadId, message.input.at(-1).text]),
    [
      ['local', threadId, '本机输入'],
      ['build', threadId, '构建机输入'],
    ],
  )
  assert.equal(await local.getByText('构建机 回复 构建机输入').count(), 0)
  assert.equal(await build.getByText('本机 回复 本机输入').count(), 0)

  for (const runner of runners) {
    const approval = {
      threadId,
      turnId: 'approval-turn',
      requestId,
      itemId: 'tool',
      type: 'command',
      title: `${runner.name} 审批`,
      availableDecisions: ['accept'],
    }
    sendEvent(sockets.get(runner.id), { kind: 'approval.requested', approval })
  }
  await local.getByText('本机 审批').waitFor()
  await build.getByText('构建机 审批').waitFor()
  await local.getByRole('button', { name: /允许/ }).click()
  await local.getByText('本机 审批').waitFor({ state: 'hidden' })
  assert.ok(await build.getByText('构建机 审批').isVisible())
  await build.getByRole('button', { name: /允许/ }).click()
  await build.getByText('构建机 审批').waitFor({ state: 'hidden' })
  assert.deepEqual(
    sent
      .filter(({ message }) => message.type === 'answerApproval')
      .map(({ runner, message }) => [runner, message.requestId]),
    [
      ['local', requestId],
      ['build', requestId],
    ],
  )

  await local.locator('textarea').fill('本机草稿')
  await build.locator('textarea').fill('构建机草稿')
  await selectLayout(page, '单屏')
  await local.waitFor({ state: 'hidden' })
  const singlePaneTab = build.getByRole('tab', { selected: true })
  await singlePaneTab.getByText('构建机', { exact: true }).waitFor()
  await singlePaneTab.getByText('· same-path', { exact: true }).waitFor()
  assert.equal(await build.locator('textarea').inputValue(), '构建机草稿')
  await sidebar.getByTitle('会话 · 本机', { exact: true }).click()
  await local.locator('textarea').waitFor()
  assert.equal(await local.locator('textarea').inputValue(), '本机草稿')
  await selectLayout(page, '左右分屏')
  await build.locator('textarea').waitFor()
  assert.equal(await build.locator('textarea').inputValue(), '构建机草稿')

  runners[1].online = false
  sockets.get('build').close({ code: 1013, reason: 'runner unavailable' })
  await build.getByText(/连接已断开|正在连接服务器/).waitFor()
  await build.getByRole('button', { name: '发送', exact: true }).click()
  await build.getByText(/草稿已保留/).waitFor()
  assert.equal(await build.locator('textarea').inputValue(), '构建机草稿')
  await submit(local, '离线期间本机仍工作', '本机 回复 离线期间本机仍工作')
  await localProjects.click()
  assert.ok(await local.locator('textarea').isVisible())
  await page.reload()
  await local.locator('textarea').waitFor()
  assert.equal(await localProjects.getAttribute('aria-expanded'), 'false')
  await sidebar.getByTitle('会话 · 本机', { exact: true }).waitFor({ state: 'hidden' })
  await localProjects.click()
  await sidebar.getByTitle('会话 · 本机', { exact: true }).waitFor()
  await build.getByText('Runner 已离线', { exact: true }).waitFor()
  assert.equal(await page.locator('section.workbench-pane[data-pane]:visible').count(), 2)

  runners[1].online = true
  await build.locator('textarea').waitFor({ timeout: 20_000 })
  await submit(build, '恢复后的构建机输入', '构建机 回复 恢复后的构建机输入')

  await local.locator('textarea').click()
  const localFile = await openFile(page, sidebar, '本机', 'same.txt')
  await localFile.getByText('本机 文件内容').waitFor()
  const explorerMore = sidebar.getByRole('button', { name: '资源管理器更多操作', exact: true })
  await explorerMore.click()
  await page.getByRole('menuitemcheckbox', { name: '显示隐藏文件和目录', checked: false }).click()
  await sidebar.getByRole('treeitem', { name: '.gitignore', exact: true }).waitFor()
  await sidebar.getByRole('treeitem', { name: '.github', exact: true }).waitFor()
  await page.getByRole('menuitemcheckbox', { name: '显示隐藏文件和目录', checked: true }).waitFor()
  await page.keyboard.press('Escape')
  await build.locator('textarea').click()
  const buildFile = await openFile(page, sidebar, '构建机', 'same.txt', true)
  await buildFile.getByText('构建机 文件内容').waitFor()
  await localFile.getByRole('button', { name: '编辑文件' }).click()
  await localFile.getByRole('textbox', { name: '文件内容' }).fill('本机已编辑')
  await localFile.getByRole('button', { name: '保存文件' }).click()
  await localFile.getByText('本机已编辑').waitFor()
  assert.deepEqual(fileSaves, [{ runner: 'local', text: '本机已编辑' }])
  assert.ok(await buildFile.getByText('构建机 文件内容').isVisible())

  await buildFile.getByText('构建机 文件内容').click()
  const terminalToggle = page.getByRole('button', { name: '终端抽屉', exact: true })
  const terminal = page.getByRole('region', { name: '终端面板' })
  const terminalScope = terminal.getByRole('button', { name: '终端工作区' })
  const followPane = terminal.getByRole('button', { name: '跟随分屏' })
  const xtermInput = terminal.locator('.xterm:visible .xterm-helper-textarea')
  async function expectTerminalInput(key, runner) {
    await xtermInput.focus()
    const [[input]] = await Promise.all([
      once(terminalEvents, 'input', { signal: AbortSignal.timeout(8000) }),
      page.keyboard.press(key),
    ])
    assert.deepEqual(input, { runner, data: key })
  }
  await expectTerminalConnection(() => terminalToggle.click(), { runner: 'build', cwd, attachment: null })
  await page.waitForFunction(() => Object.values(sessionStorage).includes('terminal-build'))
  assert.equal(await followPane.getAttribute('aria-pressed'), 'true')
  await expectTerminalInput('b', 'build')
  await expectTerminalConnection(() => localFile.getByText('本机已编辑').click(), {
    runner: 'local',
    cwd,
    attachment: null,
  })
  await page.waitForFunction(() => Object.values(sessionStorage).includes('terminal-local'))
  await buildFile.getByText('构建机 文件内容').click()
  await expectTerminalInput('r', 'build')
  await localFile.getByText('本机已编辑').click()
  await expectTerminalInput('l', 'local')
  assert.equal(await terminalScope.getAttribute('title'), `本机 · ${cwd}`)

  await followPane.click()
  await buildFile.getByText('构建机 文件内容').click()
  const switchTerminal = terminal.getByRole('button', { name: '切换到当前会话的终端', exact: true })
  const usePinnedTerminal = terminal.getByRole('button', { name: '继续使用固定终端', exact: true })
  await usePinnedTerminal.waitFor()
  const beforeMismatch = terminalInputs.length
  // Try the real key path while the drawer has explicitly blocked input.
  await xtermInput.evaluate((textarea) => textarea.focus())
  await page.keyboard.press('x')
  await usePinnedTerminal.click()
  await expectTerminalInput('p', 'local')
  assert.equal(terminalInputs.length, beforeMismatch + 1)

  await localFile.getByText('本机已编辑').click()
  await buildFile.getByText('构建机 文件内容').click()
  await switchTerminal.click()
  await expectTerminalInput('s', 'build')
  assert.equal(await terminalScope.getAttribute('title'), `构建机 · ${cwd}`)
  await terminalToggle.click()
  await terminal.waitFor({ state: 'hidden' })

  await page.reload()
  await localFile.getByText('本机已编辑').waitFor()
  assert.equal(await terminalToggle.getAttribute('aria-pressed'), 'false')
  await expectTerminalConnection(() => terminalToggle.click(), { runner: 'build', cwd, attachment: 'terminal-build' })
  await expectTerminalConnection(
    async () => {
      await terminalScope.click()
      await page.getByRole('menuitem', { name: /本机/ }).click()
    },
    {
      runner: 'local',
      cwd,
      attachment: 'terminal-local',
    },
  )
  await terminalToggle.click()

  await localFile.getByRole('button', { name: '查看文件改动', exact: true }).click()
  const localDiff = page.getByRole('region', { name: '改动 · same.txt · 本机', exact: true })
  await localDiff.getByText('本机 的文件改动', { exact: false }).waitFor()
  await buildFile.getByRole('button', { name: '查看文件改动', exact: true }).click()
  const buildDiff = page.getByRole('region', { name: '改动 · same.txt · 构建机', exact: true })
  await buildDiff.getByText('构建机 的文件改动', { exact: false }).waitFor()
  assert.equal(await buildDiff.getByText('本机 的文件改动', { exact: false }).count(), 0)

  await localDiff.getByText('本机 的文件改动', { exact: false }).click()
  const localMedia = await openFile(page, sidebar, '本机', 'same.png')
  await localMedia.getByText('192 × 192', { exact: true }).waitFor()
  await buildDiff.getByText('构建机 的文件改动', { exact: false }).click()
  const buildMedia = await openFile(page, sidebar, '构建机', 'same.png')
  await buildMedia.getByText('192 × 192', { exact: true }).waitFor()
  assert.equal(
    await localMedia.getByRole('img', { name: 'same.png' }).getAttribute('src'),
    `/r/local/api/files/image?${new URLSearchParams({ path: imagePath })}`,
  )
  assert.equal(
    await buildMedia.getByRole('img', { name: 'same.png' }).getAttribute('src'),
    `/r/build/api/files/image?${new URLSearchParams({ path: imagePath })}`,
  )

  await explorerMore.click()
  await page.getByRole('menuitem', { name: '选择浏览目录', exact: true }).click()
  const directoryPicker = page.getByRole('dialog', { name: '选择浏览目录', exact: true })
  await directoryPicker.getByRole('textbox', { name: '目录路径' }).fill(emptyProjectCwd)
  await directoryPicker.getByRole('button', { name: '前往', exact: true }).click()
  await directoryPicker.getByRole('button', { name: '选择此文件夹' }).click()
  await sidebar.getByTitle(emptyProjectCwd, { exact: true }).waitFor()
  await sidebar.getByText('工作区为空', { exact: true }).waitFor()
  await explorerMore.click()
  await page.getByRole('menuitem', { name: '选择浏览目录', exact: true }).click()
  await directoryPicker.getByRole('textbox', { name: '目录路径' }).fill(cwd)
  await directoryPicker.getByRole('button', { name: '前往', exact: true }).click()
  await directoryPicker.getByRole('button', { name: '选择此文件夹' }).click()
  await sidebar.getByRole('treeitem', { name: 'same.txt', exact: true }).waitFor()

  await page.getByRole('navigation', { name: '工作区导航' }).getByRole('button', { name: '会话', exact: true }).click()
  const buildProviders = (url) => url.pathname === '/r/build/api/providers'
  const buildAntigravityModels = (url) => url.pathname === '/r/build/api/providers/antigravity/models'
  const missingAgy = '请在当前执行机安装 Antigravity CLI（agy）。'
  let rechecks = 0
  let modelChecks = 0
  await page.route(buildAntigravityModels, (route) => {
    modelChecks++
    return route.fulfill({ json: { data: [] } })
  })
  await page.route(buildProviders, (route) => {
    if (new URL(route.request().url()).searchParams.get('refresh') === 'antigravity') rechecks++
    return route.fulfill({
      json: {
        default: 'codex',
        data: [
          { id: 'codex', displayName: 'Codex', available: true },
          {
            id: 'antigravity',
            displayName: 'Antigravity',
            available: rechecks > 0,
            ...(rechecks ? { authenticated: true } : { detail: missingAgy }),
          },
        ],
      },
    })
  })
  await sidebar.getByRole('button', { name: '在 构建机 新建会话', exact: true }).click()
  const creation = page.getByRole('dialog', { name: '新建会话 · 构建机', exact: true })
  await creation.getByText(cwd, { exact: true }).waitFor()
  const previousSize = page.viewportSize()
  await page.setViewportSize({ width: 1280, height: 600 })
  assert.ok(await creation.locator('.scroll-y').evaluate((el) => el.scrollHeight <= el.clientHeight))
  await page.setViewportSize(previousSize)
  await creation.getByRole('button', { name: /Antigravity/ }).click()
  await creation.getByText(missingAgy, { exact: true }).waitFor()
  const start = creation.getByRole('button', { name: '开始', exact: true })
  assert.equal(await start.isDisabled(), true)
  assert.equal(modelChecks, 0)
  const models = page.waitForResponse((response) => buildAntigravityModels(new URL(response.url())))
  await creation.getByRole('button', { name: '重新检测代理', exact: true }).click()
  await models
  await creation.getByText(missingAgy, { exact: true }).waitFor({ state: 'hidden' })
  assert.equal(rechecks, 1)
  assert.equal(await start.isEnabled(), true)
  await creation.getByRole('button', { name: '关闭', exact: true }).click()
  await page.unroute(buildProviders)
  await page.unroute(buildAntigravityModels)
  const emptyProject = sidebar.getByTitle('D:/workspaces/empty-project', { exact: true })
  assert.equal(await emptyProject.getAttribute('aria-expanded'), 'false')
  await emptyProject.click({ button: 'right' })
  assert.equal(await emptyProject.getAttribute('aria-expanded'), 'false')
  await page
    .getByRole('menu', { name: '项目操作', exact: true })
    .getByRole('menuitem', { name: '在此目录新建会话' })
    .click()
  await creation.getByText(emptyProjectCwd, { exact: true }).waitFor()
  await creation.getByRole('button', { name: '只读', exact: true }).click()
  await creation.getByRole('button', { name: '严格', exact: true }).click()
  await creation.getByRole('button', { name: '开始', exact: true }).click()
  const createdChat = page.getByRole('region', { name: '新会话 · 构建机 · 构建机', exact: true })
  await createdChat.locator('textarea').waitFor()
  assert.deepEqual([...creations.keys()], ['build'])
  assert.equal(creations.get('build').options.cwd, emptyProjectCwd)
  assert.equal(creations.get('build').options.provider, 'codex')
  await sidebar.getByRole('button', { name: '在 构建机 新建会话', exact: true }).click()
  await creation.getByText(emptyProjectCwd, { exact: true }).waitFor()
  for (const name of ['只读', '严格']) {
    assert.equal(await creation.getByRole('button', { name: new RegExp(name) }).getAttribute('aria-pressed'), 'true')
  }
  await creation.getByRole('button', { name: '关闭', exact: true }).click()

  await selectLayout(page, '单屏')
  const buildProject = sidebar
    .locator(`[id="${await buildProjects.getAttribute('aria-controls')}"]`)
    .getByTitle(cwd, { exact: true })
  if ((await buildProject.getAttribute('aria-expanded')) === 'false') await buildProject.click()
  await sidebar.getByRole('button', { name: '分屏打开 会话 · 构建机', exact: true }).click()
  await build.getByRole('tab', { selected: true }).getByText('构建机', { exact: true }).waitFor()
  await createdChat.getByRole('tab', { selected: true }).getByText('构建机', { exact: true }).waitFor()
  await createdChat.locator('textarea').click()
  await selectLayout(page, '单屏')

  await page.setViewportSize({ width: 390, height: 820 })
  await page.waitForURL(`${origin}/r/build/chat/${newThreadId}`)
  await page.locator('textarea').waitFor()
  const sendTarget = await page.getByRole('button', { name: '发送', exact: true }).boundingBox()
  assert.ok(sendTarget.height >= 44 && sendTarget.width >= 44, 'mobile send touch target')
  const touchApproval = {
    threadId: newThreadId,
    turnId: 'approval-turn',
    requestId,
    itemId: 'tool',
    type: 'command',
    title: '手机审批',
    availableDecisions: ['accept'],
  }
  sendEvent(sockets.get('build'), { kind: 'approval.requested', approval: touchApproval })
  await page.getByText('手机审批').waitFor()
  const approve = page.getByRole('button', { name: /允许/ })
  const approveTarget = await approve.boundingBox()
  assert.ok(approveTarget.height >= 44 && approveTarget.width >= 44, 'mobile approval touch target')
  await approve.click()
  await page.getByText('手机审批').waitFor({ state: 'hidden' })
  const hasHorizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
  assert.equal(hasHorizontalOverflow, false)

  await context.close()
  await checkInspectorSessionActivity(browser, origin)
  await checkSessionFavorites(browser, origin)
  await checkSettings(browser, origin)
  await checkRunnerUpdates(browser, origin, 1440)
  await checkRunnerUpdates(browser, origin, 390)
  await checkLegacyBoot(browser, origin, 'standalone', '')
  await checkLegacyBoot(browser, origin, 'single', '/r/local')
  await checkTurnFork(browser, origin, 1440)
  await checkTurnFork(browser, origin, 390)
  await checkMobileChatPresentation(browser, origin)
  assert.deepEqual(faults, [])
  console.log('Multi-runner workbench smoke passed.')
} finally {
  await browser?.close()
  await vite.close()
}
