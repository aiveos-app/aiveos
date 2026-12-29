import assert from 'node:assert/strict'
import { once } from 'node:events'
import {
  creations,
  cwd,
  emptyProjectCwd,
  expectTerminalConnection,
  fileSaves,
  imagePath,
  newThreadId,
  openFile,
  requestId,
  selectLayout,
  sendEvent,
  sockets,
  terminalEvents,
  terminalInputs,
} from './fixtures.mjs'

export async function runMainWorkspaceFlows(page, origin, { sidebar, local, build, buildProjects }) {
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
  // Verify terminal selection auto-copies and right-click auto-pastes into the PTY.
  const xtermScreen = terminal.locator('.xterm:visible .xterm-screen')
  const screenBox = await xtermScreen.boundingBox()
  assert.ok(screenBox)
  await page.mouse.dblclick(screenBox.x + 18, screenBox.y + 8)
  const [[pastedInput]] = await Promise.all([
    once(terminalEvents, 'input', { signal: AbortSignal.timeout(8000) }),
    xtermScreen.click({ button: 'right', position: { x: 40, y: 24 } }),
  ])
  assert.deepEqual(pastedInput, { runner: 'build', data: 'copytoken' })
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
}
