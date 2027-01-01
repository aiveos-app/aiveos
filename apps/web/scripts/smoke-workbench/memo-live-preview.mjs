import assert from 'node:assert/strict'

export async function assertMobileMemoFullScreen(page, dialog, checkEditor = false) {
  await dialog.evaluate((el) => Promise.allSettled(el.getAnimations().map((animation) => animation.finished)))
  const viewport = page.viewportSize()
  const box = await dialog.boundingBox()
  assert.ok(box && viewport)
  assert.ok(box.x <= 1 && box.y <= 1, `expected full-screen origin, got (${box.x}, ${box.y})`)
  assert.ok(
    Math.abs(box.width - viewport.width) <= 2 && Math.abs(box.height - viewport.height) <= 2,
    `expected ${viewport.width}x${viewport.height}, got ${box.width}x${box.height}`,
  )
  if (checkEditor) {
    assert.ok((await dialog.locator('.memo-editor').boundingBox()).height > viewport.height * 0.85)
  }
}

export async function checkMobileSessionMemoSheet(page) {
  const sessionMemos = page.getByRole('dialog', { name: /^备忘录 · / })
  await sessionMemos.getByText('当前会话笔记', { exact: true }).waitFor()
  await assertMobileMemoFullScreen(page, sessionMemos)
  await sessionMemos.getByText('当前会话笔记', { exact: true }).click()
  const opened = page.getByRole('dialog', { name: '当前会话笔记' })
  await opened.locator('.cm-content').waitFor()
  await assertMobileMemoFullScreen(page, opened, true)
  await opened.getByRole('button', { name: '返回列表' }).click()
  await sessionMemos.getByText('当前会话笔记', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await sessionMemos.waitFor({ state: 'hidden' })
}

export const liveTable = [
  '| 期间 | 比例 | 类型 | 说明 | 备注 | 来源 |',
  '| :--- | ---: | :---: | --- | --- | --- |',
  '| 历史 Q4 | **92.37%** | `A` | a\\|b | | [详情](https://example.org) |',
].join('\n')

export async function checkLiveTablePreview(editor) {
  const table = editor.getByRole('table', { name: 'Markdown 表格' })
  await table.waitFor()
  assert.equal(await table.locator('th').count(), 6)
  assert.deepEqual(await table.locator('td').allTextContents(), ['历史 Q4', '92.37%', 'A', 'a|b', '', '详情'])
  assert.equal(await table.locator('strong').innerText(), '92.37%')
  assert.equal(await table.locator('code').innerText(), 'A')
  assert.equal(
    await table
      .locator('td')
      .nth(1)
      .evaluate((el) => getComputedStyle(el).textAlign),
    'right',
  )
  assert.equal(
    await table
      .locator('td')
      .nth(2)
      .evaluate((el) => getComputedStyle(el).textAlign),
    'center',
  )
  assert.ok(await editor.locator('.cm-scroller').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  const cell = table.locator('td').first()
  const before = await cell.boundingBox()
  await cell.click()
  if (await editor.locator('.memo-cell-sheet').isVisible()) {
    await editor.locator('.memo-cell-sheet').getByRole('button', { name: '编辑' }).click()
    assert.equal(await editor.locator('.memo-cell-input').inputValue(), '历史 Q4')
    await editor.locator('.memo-cell-sheet').getByRole('button', { name: '完成' }).click()
    const scroll = editor.locator('.memo-cm-table')
    const left = (await cell.boundingBox()).x
    await editor.getByRole('button', { name: '下一列' }).click()
    assert.ok(await scroll.evaluate((el) => el.scrollLeft > 0))
    assert.ok(Math.abs((await cell.boundingBox()).x - left) < 2)
  } else {
    assert.equal(await editor.locator('.memo-cell-input').inputValue(), '历史 Q4')
    const after = await cell.boundingBox()
    assert.ok(Math.abs(before.width - after.width) < 2)
    assert.ok(Math.abs(before.y - after.y) < 2)
    await editor.locator('.memo-cell-input').press('Escape')
    await editor.locator('.memo-cell-input').waitFor({ state: 'hidden' })
    assert.ok(await editor.isVisible())
  }
  assert.ok(await table.isVisible())
  const row = editor.locator('.cm-line').filter({ hasText: '**92.37%**' })
  await editor.getByRole('button', { name: '编辑表格源码' }).click()
  await table.waitFor({ state: 'hidden' })
  assert.equal(await row.textContent(), liveTable.split('\n')[2])
  await editor.getByRole('tab', { name: '实时' }).click()
  await table.waitFor()
  await editor.getByRole('tab', { name: '预览' }).click()
  const preview = editor.locator('.memo-preview')
  await preview.locator('.md-table-scroll').waitFor()
  assert.ok(await preview.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await editor.getByRole('tab', { name: '实时' }).click()
  await table.waitFor()
}

async function checkWidePreview(page) {
  const editor = page.locator('.memo-editor')
  const tab = (name) => editor.getByRole('tab', { name })
  await tab('预览').click()
  const preview = editor.locator('.memo-preview')
  const table = preview.locator('.md-table-scroll').last()
  await table.waitFor()
  assert.equal(await table.locator('td').first().innerText(), 'sample-model\n（开投机）')
  const [wide, narrow] = await editor.evaluate((el) => {
    const pane = el.querySelector('.memo-preview')
    const scroll = [...pane.querySelectorAll('.md-table-scroll')].at(-1)
    const original = el.style.width
    try {
      return [1133, 390].map((width) => {
        el.style.width = `${width}px`
        const singleLine = [...scroll.querySelectorAll('th, code, strong')].every((label) => {
          const range = document.createRange()
          range.selectNodeContents(label)
          return range.getClientRects().length === 1
        })
        return {
          singleLine,
          fits: pane.scrollWidth <= pane.clientWidth,
          localScroll: scroll.scrollWidth > scroll.clientWidth,
          width: scroll.clientWidth,
          prose: pane.querySelector('p').clientWidth,
        }
      })
    } finally {
      el.style.width = original
    }
  })
  assert.ok(wide.width > 1000 && wide.prose <= 720)
  assert.ok(wide.singleLine && wide.fits && !wide.localScroll)
  assert.ok(narrow.singleLine && narrow.fits && narrow.localScroll)
  await tab('分栏').click()
  await table.waitFor()
  assert.equal(await table.locator('br').count(), 1)
  assert.ok(await preview.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await tab('实时').click()
}

export async function checkLiveTableEditing(page) {
  const body = page.locator('.cm-content[aria-label="Markdown 备忘录编辑器"]')
  const markdown = [
    '统计\n====',
    '    const a = 1',
    '1. [参考](https://example.org/a(b) "标题")',
    '列一 | 列二\n--- | ---\n甲 | 乙',
    liveTable,
    `\`\`\`md\n${liveTable}\n\`\`\``,
    '正文',
  ].join('\n\n')
  await body.press('ControlOrMeta+a')
  await page.keyboard.insertText(markdown)
  const tables = body.locator('.memo-cm-table')
  await tables.nth(1).waitFor()
  assert.equal(await tables.count(), 2)
  assert.equal(await body.locator('.memo-cm-h1').innerText(), '统计')
  assert.equal(await body.locator('.memo-cm-ordinal').innerText(), '1.')
  assert.equal(
    await body.locator('.cm-line .memo-cm-link').first().getAttribute('data-href'),
    'https://example.org/a(b)',
  )
  assert.equal(await body.locator('.memo-cm-code-body').filter({ hasText: 'const a' }).count(), 1)
  const input = page.locator('.memo-cell-input')
  const t = tables.nth(1)
  const host = t.locator('..')
  const cell = t.locator('td').first()
  await cell.click()
  if (await page.locator('.memo-cell-sheet').isVisible()) await page.locator('.memo-cell-sheet button').click()
  await input.press('Home')
  await page.keyboard.insertText('242 ')
  assert.equal(await tables.count(), 2)
  await input.press('Tab')
  assert.equal(await input.inputValue(), '92.37%')
  await input.fill('94%')
  await input.press('Escape')
  assert.equal(await t.locator('strong').innerText(), '92.37%')
  assert.equal(await cell.innerText(), '242 历史 Q4')
  await cell.click()
  if (await page.locator('.memo-cell-sheet').isVisible()) await page.locator('.memo-cell-sheet button').click()
  await input.press('Control+s')
  await page.getByText('已保存', { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => window.memoSaves.at(-1).content), markdown.replace('历史 Q4', '242 历史 Q4'))
  await input.evaluate((el) => {
    const data = new DataTransfer()
    data.setData('text/plain', 'X\tY\nZ\t甲|乙')
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })
  await t.getByText('甲|乙', { exact: true }).waitFor()
  await host.getByRole('button', { name: '撤销' }).click()
  await cell.getByText('242 历史 Q4', { exact: true }).waitFor()
  await host.getByRole('button', { name: '重做' }).click()
  await t.getByText('甲|乙', { exact: true }).waitFor()
  await host.getByRole('button', { name: '撤销' }).click()
  await cell.getByText('242 历史 Q4', { exact: true }).waitFor()
  await page.getByRole('textbox', { name: '备忘录标题' }).click()
  await cell.click({ button: 'right' })
  await page.getByRole('menuitem', { name: '在下方插入行' }).click()
  await t.locator('tbody tr').nth(1).waitFor()
  await host.getByRole('button', { name: '撤销' }).click()
  await t.locator('tbody tr').nth(1).waitFor({ state: 'hidden' })
  await host.getByRole('button', { name: '在右侧插入列' }).click()
  await t.locator('th').nth(6).waitFor()
  await host.getByRole('button', { name: '表格操作' }).click()
  await page.getByRole('menuitem', { name: '删除表格' }).click()
  const confirm = page.getByRole('alertdialog', { name: '删除整个表格？' })
  await confirm.getByRole('button', { name: '取消' }).click()
  assert.equal(await t.locator('th').count(), 7)
  await host.getByRole('button', { name: '表格操作' }).click()
  await page.getByRole('menuitem', { name: '删除表格' }).click()
  await confirm.getByRole('button', { name: '删除表格' }).click()
  await t.waitFor({ state: 'hidden' })
  await body.press('Control+z')
  await t.waitFor()
  await body.press('ControlOrMeta+End')
  await page.keyboard.insertText(
    [
      '\n\n| 配方（投机模式） | 指标 | 目标 | 实测 | 结论 |',
      '|---|---|---|---|---|',
      '| `sample-model`<br>（开投机） | 4K Prefill（关 think） | `≥ 380` | **427.72 tok/s** | **PASS** |',
      '| | 256K 保留率 · 开 think | `≥ 70%` | **85.96%**（4K `9.69` → 255K `8.33`） | **PASS** |',
    ].join('\n'),
  )
  await checkWidePreview(page)
  await checkLiveDiagram(page, body)
}

async function checkLiveDiagram(page, body) {
  const initial = ['# 核心对象', '## 命令', '```mermaid\ngraph LR\n A-->B\n```', liveTable, '结尾'].join('\n\n')
  await body.press('ControlOrMeta+a')
  await page.keyboard.insertText(initial)
  const diagram = body.locator('.memo-diagram')
  const svg = diagram.locator('svg.flowchart')
  await svg.waitFor()
  await diagram.getByRole('button', { name: '查看代码' }).click()
  const code = diagram.getByRole('textbox', { name: 'Mermaid 源码' })
  await code.fill('not a diagram')
  await diagram.getByText(/图表渲染失败/).waitFor()
  assert.ok(await svg.isVisible())
  await code.fill('graph LR\n A-->C')
  await svg.getByText('C', { exact: true }).waitFor()
  await code.press('Control+s')
  await page.getByText('已保存', { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => window.memoSaves.at(-1).content), initial.replace('A-->B', 'A-->C'))
  await diagram.getByRole('button', { name: '展开完整图' }).click()
  await diagram.getByRole('button', { name: '放大图表' }).click()
  const dialog = page.getByRole('dialog', { name: 'Mermaid' })
  await dialog.getByRole('button', { name: '放大', exact: true }).click()
  await dialog.getByText('125%').waitFor()
  await dialog.getByRole('button', { name: '关闭图表' }).click()
  const outline = page.getByRole('navigation', { name: '备忘录大纲' })
  await page.getByRole('button', { name: '文档大纲' }).click()
  await outline.getByRole('button', { name: '折叠 核心对象' }).click()
  assert.equal(await outline.getByText('命令', { exact: true }).count(), 0)
  await outline.getByRole('button', { name: '展开 核心对象' }).click()
  await outline.getByText('命令', { exact: true }).waitFor()
  await outline.getByRole('button', { name: /期间 · 比例/ }).click()
  if (await outline.isVisible()) await outline.getByRole('button', { name: '关闭大纲' }).click()
}
