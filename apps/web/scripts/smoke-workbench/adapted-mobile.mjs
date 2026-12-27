import assert from 'node:assert/strict'
import { cwd } from './fixtures.mjs'

export async function runAdaptedMobileChecks(context, origin, { createRequests, uploadRequests }) {
  const mobile = await context.newPage()
  await mobile.setViewportSize({ width: 390, height: 820 })
  await mobile.goto(`${origin}/r/build/files`)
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

  const mount = `/api/preview-app/${'a'.repeat(48)}`
  let pageLoads = 0
  await mobile.route('**/api/preview-session', (route) => {
    assert.equal(route.request().postDataJSON().runner, 'build')
    assert.equal(route.request().postDataJSON().port, 5173)
    return route.fulfill({ json: { mount } })
  })
  await mobile.route(`**${mount}/**`, (route) => {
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
}
