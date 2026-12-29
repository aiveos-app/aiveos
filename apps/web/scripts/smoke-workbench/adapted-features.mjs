import assert from 'node:assert/strict'
import { runAdaptedMobileChecks } from './adapted-mobile.mjs'
import { setupAdaptedRoutes } from './adapted-routes.mjs'
import { cwd, sent, threadId, turns } from './fixtures.mjs'

export async function checkAdaptedFeatures(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })
  let sourceRefresh
  try {
    const state = await setupAdaptedRoutes(context)
    sourceRefresh = state.sourceRefresh
    const { sessionRoots, projectNames, createRequests, moveRequests, uploadRequests, getLostUploadAck } = state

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
              id: `runner:${runner}:chat:${threadId}`,
              kind: 'chat',
              threadId,
              title: runner === 'local' ? '会话 · 本机' : '会话 · 构建机',
              runnerId: runner,
              cwd: roots[runner],
            })),
            paneIds: [`runner:local:chat:${threadId}`],
            activeTabId: `runner:local:chat:${threadId}`,
            sidebarTab: 'files',
            sidebarOpen: true,
          }),
        )
      },
      { threadId, roots: sessionRoots },
    )
    await page.goto(`${origin}/workbench`)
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
    const goUp = sidebar.getByRole('button', { name: '返回上一级目录', exact: true })
    assert.equal(await goUp.count(), 0)
    await follow.click()
    await page.getByRole('tab').filter({ hasText: '会话 · 构建机' }).click()
    await root(sessionRoots.local).waitFor()
    const pinnedRequest = page.waitForRequest((request) => {
      const url = new URL(request.url())
      return url.pathname === '/r/local/api/files' && url.searchParams.get('path') === sessionRoots.local
    })
    await sidebar.getByRole('button', { name: '刷新文件树' }).click()
    await pinnedRequest
    await goUp.waitFor()
    assert.equal(await goUp.isDisabled(), false)
    await goUp.click()
    await root(cwd).waitFor()
    await row('worktree-a').waitFor()
    assert.equal(await goUp.isDisabled(), true)
    await follow.click()
    await root(sessionRoots.build).waitFor()
    assert.equal(await goUp.count(), 0)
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
    // Verify VS Code-style commit history graph resizer, fetch/pull actions, and commit diff
    const graphResizer = sidebar.getByRole('separator', { name: '调整提交图表高度', exact: true })
    await graphResizer.waitFor()
    const graphSection = sidebar.getByRole('region', { name: '提交历史图表', exact: true })
    const initialGraphHeight = (await graphSection.boundingBox()).height
    const resizerBox = await graphResizer.boundingBox()
    assert.ok(resizerBox && resizerBox.width > 120, 'resizer spans sidebar width')
    await page.mouse.move(resizerBox.x + resizerBox.width / 2, resizerBox.y + resizerBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(resizerBox.x + resizerBox.width / 2, resizerBox.y - 80, { steps: 6 })
    await page.mouse.up()
    const draggedGraphHeight = (await graphSection.boundingBox()).height
    assert.ok(draggedGraphHeight > initialGraphHeight + 40, 'mouse drag resizes commit graph')
    await graphResizer.focus()
    await page.keyboard.press('ArrowUp')
    const tallerGraphHeight = (await graphSection.boundingBox()).height
    assert.ok(tallerGraphHeight > draggedGraphHeight + 10)
    await sidebar.getByRole('button', { name: '获取远端更新', exact: true }).click()
    await sidebar.getByText('获取远端更新成功', { exact: true }).waitFor()
    await sidebar.getByRole('button', { name: '拉取', exact: true }).click()
    await sidebar.getByText('拉取成功', { exact: true }).waitFor()
    await sidebar.getByText('feat: initial commit history check').click()
    await sidebar.getByRole('button', { name: '完整改动' }).click()
    await page.getByText('+history-change', { exact: true }).waitFor()
    await page.getByRole('button', { name: '关闭 提交 a1b2c3d · feat: initial commit history check' }).click()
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
      { runner: 'build', path: `${sessionRoots.build}/scripts`, name: '说明.md', type: 'file' },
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
    assert.equal(getLostUploadAck(), true)
    assert.ok(
      uploadRequests.every(
        (upload) => upload.runner === 'build' && upload.directory === `${sessionRoots.build}/scripts`,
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
    assert.equal(await pasteTarget.inputValue(), `${sessionRoots.build}/scratch/child.txt`)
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
    await runAdaptedMobileChecks(context, origin, { createRequests, uploadRequests })

    console.log('Adapted editor, explorer, Git, preview and AGY presentation smoke passed.')
  } finally {
    sourceRefresh?.resolve()
    await context.close()
  }
}
