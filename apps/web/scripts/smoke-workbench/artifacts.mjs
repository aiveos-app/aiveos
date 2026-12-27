import assert from 'node:assert/strict'
import { faults, sendEvent, sent, sockets, threadId } from './fixtures.mjs'
import { routeHttp, routeSocket } from './routes.mjs'

export async function checkArtifactReview(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 850 }, serviceWorkers: 'block' })
  try {
    await context.route(/\/(?:r\/[^/]+\/)?api\//, (route) => routeHttp(route))
    await context.routeWebSocket(/\/r\/[^/]+\/ws(?:\/terminal(?:\?.*)?)?$/, routeSocket)
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)
    page.on('pageerror', (error) => faults.push(error.message))

    await page.goto(`${origin}/r/local/chat/${threadId}`)
    await page.getByPlaceholder('给代理下达任务…').waitFor()

    const localSocket = sockets.get('local')
    assert.ok(localSocket, 'expected local runner websocket to be connected')

    // Emit two revisions of a Plan artifact + an AGY ArtifactMetadata document
    sendEvent(localSocket, { kind: 'turn.started', threadId, turnId: 'turn-art-1' })
    sendEvent(localSocket, {
      kind: 'item.completed',
      threadId,
      turnId: 'turn-art-1',
      item: {
        kind: 'plan',
        id: 'plan-rev-1',
        text: '# 数据库改造方案\n\n## 步骤一：结构调整\n直接删除 legacy_col 字段。\n\n## 步骤二：回填验证\n运行迁移脚本并核对行数。',
      },
    })
    sendEvent(localSocket, {
      kind: 'item.completed',
      threadId,
      turnId: 'turn-art-1',
      item: {
        kind: 'plan',
        id: 'plan-rev-2',
        text: '# 数据库改造方案\n\n## 步骤一：结构调整\n先新增 v2_col 列，随后清理 legacy_col 字段。\n\n## 步骤二：回填验证\n运行增量迁移脚本并核对核心指标。',
      },
    })
    sendEvent(localSocket, {
      kind: 'item.completed',
      threadId,
      turnId: 'turn-art-1',
      item: {
        kind: 'tool',
        id: 'tool-agy-artifact',
        name: 'write_file',
        title: 'architecture_plan.md',
        status: 'done',
        input: {
          Path: '/repos/same-path/brain/architecture_plan.md',
          Content: '# 网关架构方案\n\n使用独立连接池隔离高并发请求。',
          ArtifactMetadata: {
            Summary: '网关连接池隔离设计',
            UserFacing: true,
            RequestFeedback: true,
          },
        },
      },
    })
    sendEvent(localSocket, { kind: 'turn.completed', threadId, turnId: 'turn-art-1', status: 'completed' })

    // Open the Plan Artifact in the secondary split pane
    const reviewButtons = page.getByRole('button', { name: '审阅批注' })
    await reviewButtons.first().waitFor()
    await reviewButtons.first().click()

    const artifactRegion = page.getByRole('region', { name: '审阅交付物 · 数据库改造方案' })
    await artifactRegion.waitFor()
    await artifactRegion.getByText('运行增量迁移脚本并核对核心指标。').waitFor()

    // Verify revision switcher (v2 -> v1 -> v2)
    const revSelect = artifactRegion.getByRole('combobox', { name: '选择修订版本' })
    await revSelect.selectOption('1')
    await artifactRegion.getByText('直接删除 legacy_col 字段。').waitFor()
    await revSelect.selectOption('2')
    await artifactRegion.getByText('先新增 v2_col 列，随后清理 legacy_col 字段。').waitFor()

    // Test text selection popover annotation on block 2
    const targetBlock = artifactRegion.locator('[data-artifact-block="2"]')
    await targetBlock.evaluate((el) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      const textNode = walker.nextNode()
      if (!textNode) throw new Error('missing text node in block 2')
      const text = textNode.textContent || ''
      const idx = text.indexOf('legacy_col')
      const range = document.createRange()
      range.setStart(textNode, Math.max(0, idx))
      range.setEnd(textNode, Math.min(text.length, idx + 10))
      const sel = window.getSelection()
      sel.removeAllRanges()
      sel.addRange(range)
    })
    await targetBlock.dispatchEvent('mouseup')
    await artifactRegion.getByRole('button', { name: '批注选中内容' }).click()
    await artifactRegion.getByLabel('输入批注意见').fill('请保留 legacy_col 两个发布周期再清理')
    await artifactRegion.getByRole('button', { name: '加入批注清单' }).click()

    // Add a second annotation via block button
    await artifactRegion.getByRole('button', { name: '批注第 5 段' }).click()
    await artifactRegion.getByLabel('输入批注意见').fill('补充失败回滚校验步骤')
    await artifactRegion.getByRole('button', { name: '加入批注清单' }).click()
    await artifactRegion.getByText('待提交批注：2 条').waitFor()

    // Batch submit annotations to the chat agent
    const sentBefore = sent.length
    await artifactRegion.getByRole('button', { name: '提交修改意见（2）' }).click()
    await page.waitForFunction((prevLen) => window.__dummyWait || true, sentBefore)
    await page.waitForTimeout(200)
    assert.ok(sent.length > sentBefore, 'expected batch annotation prompt to be sent over WS')
    const batchText = sent.at(-1).message?.input?.[0]?.text ?? ''
    assert.match(batchText, /数据库改造方案/)
    assert.match(batchText, /请保留 legacy_col 两个发布周期再清理/)
    assert.match(batchText, /补充失败回滚校验步骤/)

    // Approve & Proceed button sends approval prompt and updates badge
    const sentBeforeApprove = sent.length
    await artifactRegion.getByRole('button', { name: '批准执行' }).click()
    await artifactRegion.getByText('已批准执行').waitFor()
    await page.waitForTimeout(200)
    assert.ok(sent.length > sentBeforeApprove, 'expected approval prompt to be sent over WS')
    assert.match(sent.at(-1).message?.input?.[0]?.text ?? '', /批准按此方案开始执行/)

    // Verify AGY ArtifactMetadata card opens its own Artifact tab
    await page.getByText('网关架构方案').waitFor()
    await page.getByRole('button', { name: '审阅批注' }).last().click()
    await page.getByRole('region', { name: '审阅交付物 · 网关架构方案' }).waitFor()

    // Verify Mobile full-screen ArtifactReviewDialog
    const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
    try {
      await mobileCtx.route(/\/(?:r\/[^/]+\/)?api\//, (route) => routeHttp(route))
      await mobileCtx.routeWebSocket(/\/r\/[^/]+\/ws(?:\/terminal(?:\?.*)?)?$/, routeSocket)
      const mobilePage = await mobileCtx.newPage()
      mobilePage.on('pageerror', (error) => faults.push(error.message))
      await mobilePage.goto(`${origin}/r/local/chat/${threadId}`)
      await mobilePage.getByPlaceholder('给代理下达任务…').waitFor()
      const mobileSocket = sockets.get('local')
      sendEvent(mobileSocket, { kind: 'turn.started', threadId, turnId: 'turn-art-mob' })
      sendEvent(mobileSocket, {
        kind: 'item.completed',
        threadId,
        turnId: 'turn-art-mob',
        item: { kind: 'plan', id: 'plan-mob-1', text: '# 移动端方案\n\n确认接口兼容性。' },
      })
      sendEvent(mobileSocket, { kind: 'turn.completed', threadId, turnId: 'turn-art-mob', status: 'completed' })
      await mobilePage.getByRole('button', { name: '审阅批注' }).first().click()
      await mobilePage.getByRole('region', { name: '审阅交付物 · 移动端方案' }).waitFor()
      await mobilePage.getByRole('button', { name: '关闭审阅面板' }).click()
    } finally {
      await mobileCtx.close()
    }

    console.log('Artifact and plan review pane, selection annotations and approval smoke passed.')
  } finally {
    await context.close()
  }
}
