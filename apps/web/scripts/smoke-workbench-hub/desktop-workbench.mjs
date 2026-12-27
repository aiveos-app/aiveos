import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { base, cwd, event, pin, readMarker, requestId, runners, send, threadId, until } from './fixture.mjs'

export async function runDesktopWorkbenchChecks({
  page,
  context,
  url,
  online,
  startBridge,
  terminalReady,
  terminalInputs,
  terminalOutput,
  terminalExit,
}) {
  await page.goto(`${url}/workbench?runner=local&thread=${threadId}`)
  await page.locator('#login-pin').fill(pin)
  await page.getByRole('button', { name: '连接', exact: true }).click()
  const sidebar = page.getByRole('complementary', { name: '工作区侧边栏' })
  const navigation = page.getByRole('navigation', { name: '工作区导航' })
  const panes = page.locator('.workbench-panes')
  const local = panes.getByRole('region', { name: '会话 · 本机 · 本机', exact: true })
  const build = panes.getByRole('region', { name: '会话 · 构建机 · 构建机', exact: true })
  await local.locator('textarea').waitFor()
  await local.getByRole('button', { name: '账号剩余额度 73%' }).waitFor()
  assert.equal(await local.getByRole('button', { name: /^选择模型 · Codex/ }).innerText(), 'Fixture model')
  assert.equal(new URL(page.url()).searchParams.get('thread'), threadId)
  await sidebar.getByRole('button', { name: '分屏打开 会话 · 构建机', exact: true }).click()
  await build.locator('textarea').waitFor()
  const left = await local.boundingBox()
  const right = await build.boundingBox()
  assert.ok(left && right && right.x >= left.x + left.width - 2, 'chat panes should be side by side')

  const second = await context.newPage()
  second.setDefaultTimeout(8000)
  await second.setViewportSize({ width: 390, height: 820 })
  await second.goto(`${url}/r/local/`)
  const row = second.locator('[data-session-id]')
  await row.waitFor()
  const localTab = page.getByRole('tab').filter({ hasText: '会话 · 本机' })
  await sidebar.getByText('会话 · 本机', { exact: true }).click({ button: 'right' })
  await page.getByRole('menuitemcheckbox', { name: '紫色' }).click()
  await row.locator('[data-session-color="purple"]').waitFor()
  await localTab.locator('[data-session-color="purple"]').waitFor()
  const inspector = page.getByRole('complementary', { name: '检查器' })
  const toggleInspector = page.getByRole('button', { name: '右侧检查器', exact: true })
  await toggleInspector.click()
  const recent = inspector.getByRole('region', { name: '最近 Agent' })
  const active = inspector.getByRole('region', { name: '活跃 Agent' })
  await recent.locator('[data-session-color="purple"]').waitFor()
  await sidebar.getByText('会话 · 本机', { exact: true }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '收藏', exact: true }).click()
  await navigation.getByRole('button', { name: '收藏', exact: true }).click()
  const favorites = sidebar.getByRole('region', { name: '收藏会话' })
  await favorites.locator('[data-session-color="purple"]').waitFor()
  event(runners[0], { kind: 'session.status', threadId, status: 'working' })
  await active.locator('[data-session-color="purple"]').waitFor()
  await page.getByText('搜索会话或输入命令', { exact: true }).click()
  const searchResult = page.getByRole('option').filter({ hasText: '会话 · 本机' })
  await searchResult.locator('[data-session-color="purple"]').waitFor()
  assert.equal(
    await page.getByRole('tab').filter({ hasText: '会话 · 构建机' }).locator('[data-session-color]').count(),
    0,
  )
  await second.reload()
  await row.locator('[data-session-color="purple"]').waitFor()
  await row.getByRole('button', { name: '更多操作' }).click()
  await second.getByRole('button', { name: '蓝色', exact: true }).click()
  await searchResult.locator('[data-session-color="blue"]').waitFor()
  await page.keyboard.press('Escape')
  await localTab.locator('[data-session-color="blue"]').waitFor()
  await active.locator('[data-session-color="blue"]').waitFor()
  await favorites.locator('[data-session-color="blue"]').waitFor()
  await active.getByText('会话 · 本机', { exact: true }).click({ button: 'right' })
  await page.getByRole('menuitemcheckbox', { name: '绿色' }).click()
  await favorites.locator('[data-session-color="green"]').waitFor()
  await row.locator('[data-session-color="green"]').waitFor()
  event(runners[0], { kind: 'session.status', threadId, status: 'idle' })
  await recent.locator('[data-session-color="green"]').waitFor()
  await navigation.getByRole('button', { name: '会话', exact: true }).click()
  await sidebar.locator('[data-session-color="green"]').first().waitFor()
  await localTab.click({ button: 'right' })
  await page.getByRole('menuitemcheckbox', { name: '清除颜色' }).click()
  await row.locator('[data-session-color]').waitFor({ state: 'detached' })
  await inspector.locator('[data-session-color]').waitFor({ state: 'detached' })
  await sidebar.locator('[data-session-color]').waitFor({ state: 'detached' })
  await toggleInspector.click()
  await second.close()

  await send(local, '本机输入', '本机 回复 本机输入')
  await send(build, '构建机输入', '构建机 回复 构建机输入')
  assert.equal(await build.getByText('本机 回复 本机输入').count(), 0)
  assert.equal(await local.getByText('构建机 回复 构建机输入').count(), 0)
  assert.deepEqual(
    runners.map((runner) => runner.sent.find(({ type }) => type === 'startTurn').threadId),
    [threadId, threadId],
  )

  for (const runner of runners) {
    event(runner, {
      kind: 'approval.requested',
      approval: {
        threadId,
        turnId: 'approval-turn',
        requestId,
        itemId: 'tool',
        type: 'command',
        title: `${runner.name} 审批`,
        availableDecisions: ['accept'],
      },
    })
  }
  await local.getByText('本机 审批').waitFor()
  await build.getByText('构建机 审批').waitFor()
  await toggleInspector.click()
  const approvalRow = inspector.getByRole('button', { name: /会话 · 本机.*等待授权/ })
  await approvalRow.waitFor()
  await localTab.click({ button: 'right' })
  await page.getByRole('menuitemcheckbox', { name: '橙色' }).click()
  await approvalRow.locator('[data-session-color="orange"]').waitFor()
  await localTab.click({ button: 'right' })
  await page.getByRole('menuitemcheckbox', { name: '清除颜色' }).click()
  await approvalRow.locator('[data-session-color]').waitFor({ state: 'detached' })
  await toggleInspector.click()
  await local.getByRole('button', { name: /允许/ }).click()
  await local.getByText('本机 审批').waitFor({ state: 'hidden' })
  assert.ok(await build.getByText('构建机 审批').isVisible())
  await build.getByRole('button', { name: /允许/ }).click()
  await build.getByText('构建机 审批').waitFor({ state: 'hidden' })

  await build.locator('textarea').fill('构建机草稿')
  runners[1].stop()
  await until(async () => !(await online('build')), 'build reverse link down')
  await build
    .getByText(/连接已断开|正在连接服务器|Runner 已离线/)
    .first()
    .waitFor()
  await send(local, '另一台断线时继续工作', '本机 回复 另一台断线时继续工作')
  assert.equal(await build.locator('textarea').inputValue(), '构建机草稿')
  await page.reload()
  await build.getByText('Runner 已离线', { exact: true }).waitFor()
  assert.equal(await panes.locator('.workbench-pane[data-pane=agent]:visible').count(), 2)
  startBridge(runners[1])
  await until(() => online('build'), 'build reverse link restored')
  await build.locator('textarea').waitFor({ timeout: 25_000 })
  await send(build, '恢复后继续', '构建机 回复 恢复后继续')

  const localFile = panes.getByRole('region', { name: 'same.txt · 本机', exact: true })
  const buildFile = panes.getByRole('region', { name: 'same.txt · 构建机', exact: true })
  const files = sidebar.getByRole('tree', { name: '工作区文件' })
  async function openFileAlongside() {
    const row = files.getByRole('treeitem', { name: 'same.txt', exact: true })
    await row.hover()
    await row.getByRole('button', { name: '分屏打开 same.txt', exact: true }).click()
  }
  await local.locator('textarea').click()
  await navigation.getByRole('button', { name: '文件', exact: true }).click()
  await openFileAlongside()
  await localFile.getByText('本机 文件内容', { exact: true }).waitFor()
  await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === '/r/build/api/files' && response.ok()),
    build.locator('textarea').click(),
  ])
  await openFileAlongside()
  await buildFile.getByText('构建机 文件内容', { exact: true }).waitFor()
  await localFile.getByRole('button', { name: '编辑文件' }).click()
  await localFile.getByRole('textbox', { name: '文件内容' }).fill('本机已编辑')
  await localFile.getByRole('button', { name: '保存文件' }).click()
  await localFile.getByText('本机已编辑', { exact: true }).waitFor()
  assert.deepEqual(
    runners.map((runner) => readFileSync(runner.file, 'utf8')),
    ['本机已编辑', '构建机 文件内容'],
  )

  await localFile.getByText('本机已编辑', { exact: true }).click()
  const terminalToggle = page.getByRole('button', { name: '终端抽屉', exact: true })
  await terminalToggle.click()
  const terminal = page.getByRole('region', { name: '终端面板' })
  const terminalWorkspace = terminal.getByRole('button', { name: '终端工作区' })
  const followPane = terminal.getByRole('button', { name: '跟随分屏' })
  const input = terminal.locator('.xterm:visible .xterm-helper-textarea')
  async function waitForTerminal(runner) {
    await until(async () => terminalReady.has(runner.id), `${runner.id} native PTY ready`)
    const ready = terminalReady.get(runner.id)
    assert.equal(path.relative(path.join(base, runner.id), ready.cwd), '')
    assert.ok(ready.pid > 0)
    return ready
  }
  async function readNativeMarker(runner) {
    const previous = terminalOutput.get(runner.id)?.length ?? 0
    await input.focus()
    await page.keyboard.type(`${readMarker} ${runner.markerFile}`)
    await page.keyboard.press('Enter')
    await until(
      async () => terminalOutput.get(runner.id)?.slice(previous).includes(runner.marker),
      `${runner.id} native PTY reads its marker`,
    )
    assert.ok(
      runners.every((other) => other.id === runner.id || !terminalOutput.get(other.id)?.includes(runner.marker)),
    )
  }
  const localReady = await waitForTerminal(runners[0])
  assert.equal(await followPane.getAttribute('aria-pressed'), 'true')
  await buildFile.getByText('构建机 文件内容').click()
  const buildReady = await waitForTerminal(runners[1])
  assert.notEqual(localReady.pid, buildReady.pid)
  await readNativeMarker(runners[1])
  await localFile.getByText('本机已编辑', { exact: true }).click()
  await readNativeMarker(runners[0])
  assert.deepEqual(
    runners.map(({ terminals }) => terminals),
    [[{ cwd, id: null }], [{ cwd, id: null }]],
  )
  await followPane.click()
  await buildFile.getByText('构建机 文件内容').click()
  const switchTerminal = terminal.getByRole('button', { name: '切换到当前会话的终端', exact: true })
  const confirmPinned = terminal.getByRole('button', { name: '继续使用固定终端', exact: true })
  await confirmPinned.waitFor()
  const previousInput = terminalInputs.length
  await input.evaluate((textarea) => textarea.focus())
  await page.keyboard.press('x')
  await confirmPinned.click()
  await readNativeMarker(runners[0])
  const afterConfirmation = terminalInputs.slice(previousInput)
  assert.ok(afterConfirmation.length > 0)
  assert.ok(afterConfirmation.every(({ runner }) => runner === 'local'))
  const typed = afterConfirmation
    .map(({ data }) => data)
    .join('')
    .replaceAll('\x1b[I', '')
    .replaceAll('\x1b[O', '')
  assert.equal(typed, `${readMarker} ${runners[0].markerFile}\r`)

  await localFile.getByText('本机已编辑', { exact: true }).click()
  await buildFile.getByText('构建机 文件内容').click()
  await switchTerminal.click()
  await readNativeMarker(runners[1])

  await terminalToggle.click()
  await terminal.waitFor({ state: 'hidden' })
  await page.reload()
  await buildFile.getByText('构建机 文件内容').waitFor()
  terminalReady.clear()
  await terminalToggle.click()
  const attachedBuild = await waitForTerminal(runners[1])
  assert.ok(attachedBuild.attached)
  assert.equal(attachedBuild.id, buildReady.id)
  assert.equal(attachedBuild.pid, buildReady.pid)

  for (const runner of [...runners].reverse()) {
    await input.focus()
    await page.keyboard.type('exit')
    await page.keyboard.press('Enter')
    await until(async () => terminalExit.has(runner.id), `${runner.id} native PTY exited`)
    if (runner.id === 'build') {
      await terminalWorkspace.click()
      await page.getByRole('menuitem', { name: /^本机/ }).click()
      const attachedLocal = await waitForTerminal(runners[0])
      assert.ok(attachedLocal.attached)
      assert.equal(attachedLocal.id, localReady.id)
      assert.equal(attachedLocal.pid, localReady.pid)
      await confirmPinned.click()
    }
  }

  return { sidebar }
}
