import assert from 'node:assert/strict'
import {
  pins,
  requestId,
  runners,
  searches,
  selectLayout,
  sendEvent,
  sent,
  sockets,
  submit,
  threadId,
  titles,
} from './fixtures.mjs'

export async function runMainSessionFlows(page, origin) {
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

  return { sidebar, local, build, buildProjects }
}
