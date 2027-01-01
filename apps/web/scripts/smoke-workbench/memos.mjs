import assert from 'node:assert/strict'
import { memoTargetKey, summarizeMemo } from '@aiveos/protocol/memos'
import { cwd, emptyProjectCwd, runners, summary, threadId } from './fixtures.mjs'
import {
  assertMobileMemoFullScreen,
  checkLiveTableEditing,
  checkLiveTablePreview,
  checkMobileSessionMemoSheet,
  liveTable,
} from './memo-live-preview.mjs'
import { checkMemoBackup, checkMemoMarkdownExport } from './memo-transfers.mjs'

function note(id, target) {
  return summarizeMemo({
    id,
    title: id,
    target,
    targetKey: memoTargetKey(target),
    content: '',
    tags: [],
    updatedAt: Date.now(),
  })
}

export async function checkMemoListNavigation(page, source, sidebar) {
  const session = { type: 'session', runnerId: 'build', sessionId: threadId }
  const project = { type: 'project', runnerId: 'local', projectPath: cwd }
  const summaries = {
    source: note('原会话笔记', session),
    other: note('同 ID 异机笔记', { ...session, runnerId: 'local' }),
    build: note('同路径异机项目笔记', { ...project, runnerId: 'build' }),
  }
  await page.evaluate(async (data) => {
    const { useMemoStore } = await import('/src/lib/memos.ts')
    const { api } = await import('/src/lib/api.ts')
    window.savedMemo = null
    const summaries = Object.fromEntries(Object.values(data).map((item) => [item.id, item]))
    useMemoStore.setState({
      summaries,
      loadMemo: async (id) => window.savedMemo ?? { ...summaries[id], content: '', version: 1 },
    })
    api.memoSummaries = async (query) => {
      window.searchTarget = query.targetKey
      return { data: Object.values(data) }
    }
  }, summaries)
  const list = sidebar.getByRole('region', { name: '备忘录列表' })
  const search = sidebar.getByRole('searchbox', { name: '搜索备忘录' })
  const reveal = async () => {
    await source.click({ button: 'right' })
    await page.getByRole('menuitem', { name: '备忘录', exact: true }).click()
    await list.getByText('原会话笔记', { exact: true }).waitFor()
    assert.equal(await list.getByRole('article').count(), 1)
    assert.equal(await page.getByRole('dialog').count(), 0)
  }
  await reveal()
  await search.fill('正文关键词')
  await page.waitForFunction(() => window.searchTarget)
  assert.equal(await page.evaluate(() => window.searchTarget), memoTargetKey(session))
  await list.getByText('原会话笔记', { exact: true }).waitFor()
  assert.equal(await list.getByRole('article').count(), 1)
  await reveal()
  assert.equal(await search.inputValue(), '')
  const create = sidebar.getByRole('button', { name: '新建备忘录', exact: true }).first()
  const chooser = page.getByRole('dialog', { name: '新建备忘录' })
  const machine = chooser.getByRole('combobox', { name: '关联机器' })
  const menu = page.getByRole('listbox')
  const selectMachine = async (name) => {
    await machine.click()
    await menu.getByRole('option', { name, exact: true }).click()
    await menu.waitFor({ state: 'hidden' })
    assert.equal(await machine.textContent(), name)
  }
  const category = (name) => chooser.getByRole('group', { name: '关联到' }).getByRole('button', { name, exact: true })
  const confirm = chooser.getByRole('button', { name: '创建并编辑' })
  await create.click()
  assert.equal(await category('会话').getAttribute('aria-pressed'), 'true')
  assert.equal(await machine.textContent(), '构建机')
  await machine.press('Enter')
  await menu.waitFor()
  assert.equal(await menu.getAttribute('data-slot'), 'select-content')
  assert.equal(await menu.getByRole('option', { name: '构建机' }).getAttribute('data-state'), 'checked')
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  await chooser.getByRole('group', { name: '选择会话' }).getByRole('button', { pressed: true }).waitFor()
  await chooser.getByRole('searchbox', { name: '搜索会话' }).fill('查无此项')
  await chooser.getByText('没有匹配的会话').waitFor()
  assert.equal(await confirm.isDisabled(), true)
  await page.keyboard.press('Escape')
  await chooser.waitFor({ state: 'hidden' })
  await sidebar.getByRole('button', { name: '清除关联筛选' }).click()
  await list.getByText('同 ID 异机笔记', { exact: true }).waitFor()
  await create.click()
  assert.equal(await category('全局').getAttribute('aria-pressed'), 'true')
  await chooser.getByRole('button', { name: '关闭' }).click()
  assert.equal(await page.evaluate(() => window.savedMemo), null)
  await checkMemoDeletion(page, sidebar, list)
  await page.getByRole('navigation', { name: '工作区导航' }).getByRole('button', { name: '会话', exact: true }).click()
  const local = sidebar.getByRole('button', { name: '本机 的项目', exact: true })
  const groups = sidebar.locator(`[id="${await local.getAttribute('aria-controls')}"]`)
  await groups.getByTitle(cwd, { exact: true }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '项目备忘录', exact: true }).click()
  await list.getByText('还没有备忘录', { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => window.savedMemo), null)
  await list.getByRole('button', { name: '新建备忘录' }).click()
  assert.equal(await category('项目').getAttribute('aria-pressed'), 'true')
  assert.equal(await machine.textContent(), '本机')
  assert.equal(await page.evaluate(() => window.savedMemo), null)
  const save = async (target) => {
    await confirm.click()
    await chooser.waitFor({ state: 'hidden' })
    const saved = await page.evaluate(() => window.savedMemo)
    assert.deepEqual(saved.target, target)
    return saved
  }
  const created = await save(project)
  assert.equal(created.targetSnapshot.projectPath, cwd)
  await create.click()
  assert.equal(await machine.textContent(), '本机')
  await selectMachine('构建机')
  assert.equal(await confirm.isDisabled(), true)
  await chooser.getByRole('searchbox', { name: '搜索项目' }).fill('空项目')
  await chooser.getByRole('button', { name: /空项目/ }).click()
  await save({ type: 'project', runnerId: 'build', projectPath: emptyProjectCwd })
  await create.click()
  await category('会话').click()
  await selectMachine('本机')
  assert.equal(await confirm.isDisabled(), true)
  const localTitle = summary(runners[0]).title
  await chooser.getByRole('searchbox', { name: '搜索会话' }).fill(localTitle)
  await chooser.getByRole('group', { name: '选择会话' }).getByText(localTitle, { exact: true }).click()
  const selected = await save({ ...session, runnerId: 'local' })
  assert.equal(selected.targetSnapshot.projectPath, cwd)
  await create.click()
  await category('机器').click()
  await selectMachine('构建机')
  await save({ type: 'runner', runnerId: 'build' })
  await create.click()
  await category('全局').click()
  assert.equal((await save({ type: 'global' })).targetSnapshot, undefined)
}

async function memoToolbarLayout(page) {
  const modes = page.getByRole('tablist', { name: '编辑模式' })
  return modes.evaluate((tabs) => {
    const bar = tabs.parentElement
    const formatting = bar.querySelector('[role="toolbar"]')
    const copy = bar.querySelector('[aria-label="复制 Markdown"]')
    const center = (el) => {
      const rect = el.getBoundingClientRect()
      return rect.y + rect.height / 2
    }
    const originalWidth = bar.style.width
    try {
      // Resize the pane without changing the desktop viewport.
      return [340, 510, 760].map((width) => {
        bar.style.width = `${width}px`
        return {
          height: bar.offsetHeight,
          actionsInFirstRow: center(copy) === center(tabs),
          formatBelow: center(formatting) > center(tabs),
          fits: [bar, formatting, copy.parentElement].every((el) => el.scrollWidth <= el.clientWidth),
        }
      })
    } finally {
      bar.style.width = originalWidth
    }
  })
}

async function checkMemoSave(page) {
  await page.evaluate(async () => {
    const { useMemoStore } = await import('/src/lib/memos.ts')
    window.memoSaves = []
    window.saveKeys = []
    window.addEventListener('keydown', (event) => {
      if (event.key === 's' && (event.ctrlKey || event.metaKey)) window.saveKeys.push(event.defaultPrevented)
    })
    useMemoStore.setState({
      updateMemo: async (id, patch) => {
        window.memoSaves.push(patch)
        if (window.memoSaves.length === 1) await new Promise((resolve) => (window.finishSave = resolve))
        return { ...useMemoStore.getState().summaries[id], ...patch, version: patch.expectedVersion + 1 }
      },
    })
  })
  const body = page.locator('.cm-content[aria-label="Markdown 备忘录编辑器"]')
  const layout = await memoToolbarLayout(page)
  assert.ok(layout.every((size) => size.actionsInFirstRow && size.fits))
  assert.deepEqual(
    layout.map((size) => size.formatBelow),
    [true, true, false],
  )
  await body.click()
  await page.keyboard.insertText('正文')
  await page.keyboard.press('Control+s')
  await page.keyboard.press('Control+s')
  const title = page.getByRole('textbox', { name: '备忘录标题' })
  await title.fill('保存后的标题')
  await title.press('Meta+s')
  assert.deepEqual(await page.evaluate(() => window.saveKeys), [true, true, true])
  assert.equal(await page.evaluate(() => window.memoSaves.length), 1)
  await page.evaluate(() => window.finishSave())
  await page.getByText('已保存', { exact: true }).waitFor()
  assert.deepEqual(await memoToolbarLayout(page), layout)
  assert.deepEqual(await page.evaluate(() => window.memoSaves), [
    { title: '原会话笔记', content: '正文', expectedVersion: 1 },
    { title: '保存后的标题', content: '正文', expectedVersion: 2 },
  ])
  await body.click()
  await page.keyboard.press('ControlOrMeta+a')
  const formatting = page.getByRole('toolbar', { name: '选中文本格式' })
  await formatting.getByRole('button', { name: '粗体' }).waitFor()
  assert.equal(await formatting.getByRole('button', { name: /发给.*会话/ }).count(), 0)
  await page.keyboard.press('ArrowRight')
}

async function checkMemoCodeBlocks(page) {
  const body = page.locator('.cm-content[aria-label="Markdown 备忘录编辑器"]')
  const markdown = (opening, firstLine) =>
    ['正文', '```ts', 'const n = 1', '```', '', opening, firstLine, 'port: 3000', '```', ''].join('\n')
  await body.press('ControlOrMeta+a')
  await page.keyboard.insertText(markdown('```bash title', 'host: example'))
  const header = body.locator('.memo-cm-code-start').nth(1)
  await header.getByTitle('编辑代码块语言').click()
  await page.keyboard.insertText('2')
  assert.equal(await header.textContent(), '```bash2 title')

  // Hit the start of the first code line after another block, where margins used to accumulate.
  const host = body.locator('.memo-cm-code-body').filter({ hasText: 'host: example' })
  await host.click({ position: { x: 16, y: 11 } })
  await page.keyboard.insertText('my_')
  await page.keyboard.press('ArrowUp')
  assert.equal(await header.textContent(), '```bash2 title')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('End')
  await page.keyboard.insertText('.org')
  await page.keyboard.press('Control+s')
  await page.getByText('已保存', { exact: true }).waitFor()
  assert.equal(
    await page.evaluate(() => window.memoSaves.at(-1).content),
    markdown('```bash2 title', 'my_host: example.org'),
  )
}

async function checkMemoConflict(page) {
  await page.evaluate(async () => {
    const { useMemoStore } = await import('/src/lib/memos.ts')
    const { ApiError } = await import('/src/lib/apiClient/http.ts')
    window.saveVersions = []
    useMemoStore.setState({
      updateMemo: async (id, patch) => {
        window.saveVersions.push(patch.expectedVersion)
        const memo = { ...window.savedMemo, id, pinned: true, updatedAt: Date.now() }
        if (patch.expectedVersion === 1) {
          throw new ApiError('conflict', 409, 'memo_version_conflict', { memo: { ...memo, version: 2 } })
        }
        if (patch.expectedVersion === 3) {
          throw new ApiError('conflict', 409, 'memo_version_conflict', {
            memo: { ...memo, title: '草稿', content: '其他正文', version: 4 },
          })
        }
        return { ...memo, ...patch, version: patch.expectedVersion + 1 }
      },
    })
  })
  const title = page.getByRole('textbox', { name: '备忘录标题' })
  await title.fill('草稿')
  await title.press('Control+s')
  await page.getByText('已保存', { exact: true }).waitFor()
  assert.deepEqual(await page.evaluate(() => window.saveVersions), [1, 2])
  await title.fill('我的草稿')
  await title.press('Control+s')
  const alert = page.getByRole('alert').filter({ hasText: 'v4' })
  await alert.waitFor()
  await title.press('Control+s')
  assert.equal(await title.inputValue(), '我的草稿')
  assert.deepEqual(await page.evaluate(() => window.saveVersions), [1, 2, 3])
  await alert.getByRole('button', { name: '覆盖服务端' }).click()
  await alert.waitFor({ state: 'hidden' })
  assert.deepEqual(await page.evaluate(() => window.saveVersions), [1, 2, 3, 4])
}

async function checkMemoDeletion(page, sidebar, list) {
  await page.evaluate(async () => {
    const { api } = await import('/src/lib/api.ts')
    const { useMemoStore } = await import('/src/lib/memos.ts')
    const trash = [{ id: 'older', title: '早先删除的笔记', content: '', deletedAt: Date.now() }]
    api.memos = async () => ({ data: trash })
    let failOnce = true
    useMemoStore.setState({
      deleteMemo: async (id, permanent) => {
        window.deletions.push([id, permanent])
        if (failOnce) {
          failOnce = false
          throw new Error('删除失败，请重试')
        }
        if (permanent) return
        const summaries = { ...useMemoStore.getState().summaries }
        trash.push({ ...summaries[id], content: '', deletedAt: Date.now() })
        delete summaries[id]
        useMemoStore.setState({ summaries })
      },
      emptyTrash: async () => window.deletions.push('empty'),
    })
  })
  const calls = () => page.evaluate(() => window.deletions)
  const dialog = page.getByRole('alertdialog')
  await sidebar.getByRole('button', { name: '筛选与安全设置' }).click()
  await page.getByText('仅看置顶', { exact: true }).waitFor()
  assert.equal(await page.getByText('仅看未完成').count(), 0)
  await page.keyboard.press('Escape')
  const card = list.getByRole('article').filter({ hasText: '原会话笔记' })
  const tabs = page.locator('.workbench-tab')
  const previousCount = await tabs.count()
  await card.getByText('原会话笔记', { exact: true }).click()
  await checkMemoSave(page)
  await checkLiveTableEditing(page)
  await checkMemoCodeBlocks(page)
  const savesBeforeDeletion = await page.evaluate(() => window.memoSaves.length)
  const tab = tabs.filter({ hasText: '保存后的标题' })
  await tab.waitFor()
  await card.click({ button: 'right' })
  const remove = page.getByRole('menuitem', { name: '删除备忘录', exact: true })
  await remove.waitFor()
  const sendToChat = page.getByRole('menuitem', { name: /发给.*会话/ })
  assert.equal(await sendToChat.count(), 0)
  assert.equal(await page.getByRole('menuitem', { name: /标为.*完成/ }).count(), 0)
  await remove.click()
  await dialog.getByText('原会话笔记', { exact: true }).waitFor()
  await dialog.getByRole('button', { name: '取消' }).click()
  assert.deepEqual(await calls(), [])
  assert.equal(await tab.isVisible(), true)
  await card.getByRole('button', { name: '更多操作' }).click()
  await remove.waitFor()
  assert.equal(await sendToChat.count(), 0)
  await remove.click()
  await dialog.getByText(/30 天内/).waitFor()
  assert.deepEqual(await calls(), [])
  const confirm = dialog.getByRole('button', { name: '确认删除' })
  await confirm.click()
  await dialog.getByRole('alert').waitFor()
  assert.equal(await tab.isVisible(), true)
  await page.locator('article h3').filter({ hasText: '原会话笔记' }).waitFor()
  await confirm.click()
  await dialog.waitFor({ state: 'hidden' })
  await card.waitFor({ state: 'detached' })
  await tab.waitFor({ state: 'detached' })
  assert.equal(await tabs.count(), previousCount)
  assert.equal(await page.evaluate(() => window.memoSaves.length), savesBeforeDeletion)
  const deleted = Array.from({ length: 2 }, () => ['原会话笔记', false])
  assert.deepEqual(await calls(), deleted)

  await sidebar.getByRole('button', { name: /^回收站/ }).click()
  const trash = page.getByRole('dialog', { name: '备忘录安全与备份' })
  const purge = trash.getByRole('button', { name: '彻底删除' }).first()
  await purge.click()
  await dialog.getByText(/无法恢复/).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(await calls(), deleted)
  await purge.click()
  await dialog.getByRole('button', { name: '彻底删除' }).click()
  await dialog.waitFor({ state: 'hidden' })
  await trash.getByText('早先删除的笔记').waitFor({ state: 'detached' })
  await trash.getByRole('button', { name: '清空回收站' }).click()
  await dialog.getByText(/全部备忘录/).waitFor()
  assert.deepEqual(await calls(), [...deleted, ['older', true]])
  await dialog.getByRole('button', { name: '确认清空' }).click()
  await trash.getByText('回收站为空').waitFor()
  assert.deepEqual(await calls(), [...deleted, ['older', true], 'empty'])
  await page.keyboard.press('Escape')
  await trash.waitFor({ state: 'hidden' })
}

export async function checkMemoDraft(page, width, source) {
  const target = { type: 'session', runnerId: 'build', sessionId: source.id }
  await page.evaluate(
    async (data) => {
      const summaries = Object.fromEntries(data.map((item) => [item.id, item]))
      const { useMemoStore } = await import('/src/lib/memos.ts')
      const { buildOptimisticMemo } = await import('/src/lib/memoStoreHelpers.ts')
      window.deletions = []
      useMemoStore.setState({
        indexLoaded: true,
        summaries,
        deleteMemo: async (...args) => window.deletions.push(args),
        vault: { ...useMemoStore.getState().vault, locked: false },
        syncDelta: async () => {},
        loadMemo: async (id) => ({ ...summaries[id], content: '列表预览正文', version: 1 }),
        createMemo: async (input) => {
          window.savedMemo = buildOptimisticMemo('fixture-memo', input)
          return window.savedMemo
        },
      })
    },
    [note('当前会话笔记', target), note('另一台机器的笔记', { ...target, runnerId: 'local' })],
  )
  assert.equal(await page.getByRole('button', { name: '会话备忘录', exact: true }).count(), 0)
  await page.getByRole('button', { name: '更多会话操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '会话备忘录', exact: true }).click()
  if (width === 1440) {
    const sidebar = page.getByRole('complementary', { name: '工作区侧边栏' })
    const list = sidebar.getByRole('region', { name: '备忘录列表' })
    await list.getByText('当前会话笔记', { exact: true }).waitFor()
    assert.equal(await list.getByRole('article').count(), 1)
    assert.equal(await sidebar.getByRole('button', { name: '清除关联筛选' }).textContent(), source.title)
    assert.equal(await page.getByRole('dialog').count(), 0)
    await page
      .getByRole('navigation', { name: '工作区导航' })
      .getByRole('button', { name: '会话', exact: true })
      .click()
  } else {
    await checkMobileSessionMemoSheet(page)
  }
  await page.evaluate(async () => {
    const { useMemoStore } = await import('/src/lib/memos.ts')
    useMemoStore.setState({ summaries: {} })
  })
  await page.getByRole('button', { name: '存为备忘录', exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: '新建备忘录' })
  const body = dialog.getByRole('textbox', { name: '备忘录正文' })
  await body.waitFor()
  assert.equal(await body.inputValue(), '回应 first')
  const targets = dialog.getByRole('group', { name: '关联到' }).getByRole('button')
  assert.equal(await targets.count(), 4)
  assert.equal(await targets.first().getAttribute('aria-pressed'), 'true')
  const colors = await targets.evaluateAll((buttons) => buttons.map((button) => getComputedStyle(button).color))
  assert.equal(new Set(colors).size, 4)
  assert.ok((await body.boundingBox()).height > 280)
  if (width === 1440) assert.ok((await dialog.boundingBox()).width >= 800)
  else await assertMobileMemoFullScreen(page, dialog)
  assert.equal(await dialog.evaluate((el) => el.scrollWidth > el.clientWidth), false)
  await dialog.getByRole('textbox', { name: '备忘录标题' }).fill('整理回答')
  const edited = `回应 first\n\n${liveTable}\n\n${'- [ ] 核对说明\n'.repeat(40)}`
  await body.fill(edited)
  await targets.nth(1).click()
  assert.equal(await targets.nth(1).getAttribute('aria-pressed'), 'true')
  assert.equal(await targets.first().getAttribute('aria-pressed'), 'false')
  assert.equal(await body.inputValue(), edited)
  await body.press(width === 1440 ? 'Control+s' : 'ControlOrMeta+Enter')
  const editor = page.getByRole('dialog', { name: '整理回答' })
  await editor.locator('.cm-content').waitFor()
  if (width !== 1440) await assertMobileMemoFullScreen(page, editor, true)
  await editor.getByRole('button', { name: '复制 Markdown' }).waitFor()
  await checkLiveTablePreview(editor)
  await checkMemoMarkdownExport(page, editor)
  assert.equal(await editor.getByRole('button', { name: /发给.*会话/ }).count(), 0)
  assert.equal(await editor.getByRole('button', { name: /标为.*完成/ }).count(), 0)
  await editor.getByRole('button', { name: '删除备忘录' }).click()
  const deletion = page.getByRole('alertdialog', { name: '删除备忘录？' })
  await deletion.getByText('整理回答').waitFor()
  if (width === 1440) await page.keyboard.press('Escape')
  else await deletion.getByRole('button', { name: '取消' }).click()
  await deletion.waitFor({ state: 'hidden' })
  assert.deepEqual(await page.evaluate(() => window.deletions), [])
  await editor.getByRole('textbox', { name: '备忘录标题' }).waitFor()
  assert.equal(await editor.getByRole('textbox', { name: '备忘录标题' }).inputValue(), '整理回答')
  const saved = await page.evaluate(() => window.savedMemo)
  assert.equal(saved.target.type, 'project')
  assert.equal(saved.content, edited)
  if (width === 1440) await checkMemoConflict(page)
  await page.keyboard.press('Escape')
  await editor.waitFor({ state: 'hidden' })
  await checkMemoBackup(page)
  if (width === 1440) {
    const inspector = page.getByRole('complementary', { name: '检查器' })
    const section = inspector.getByRole('region', { name: '上下文关联备忘录' })
    await inspector.getByText('代码改动', { exact: true }).waitFor()
    assert.equal(await section.count(), 0)
    const memo = summarizeMemo({
      ...saved,
      id: 'draft',
      target,
      targetKey: memoTargetKey(target),
      tags: [],
      updatedAt: Date.now(),
    })
    const setMemo = (item) =>
      page.evaluate(async (draft) => {
        const { useMemoStore } = await import('/src/lib/memos.ts')
        useMemoStore.setState({ summaries: { draft } })
      }, item)
    await setMemo(memo)
    await section.getByText('当前会话', { exact: true }).waitFor()
    assert.equal(await section.getByRole('button', { name: /^给「.*」添加备忘录$/ }).count(), 1)
    assert.equal(await section.getByText(/^(项目 · |机器 · |所属项目|所属机器)/).count(), 0)
    await setMemo({ ...memo, deletedAt: Date.now() })
    await section.waitFor({ state: 'detached' })
  }
}
