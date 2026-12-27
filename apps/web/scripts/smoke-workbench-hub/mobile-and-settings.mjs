import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { runners, threadId, until } from './fixture.mjs'

export async function runMobileAndSettingsChecks({
  browser,
  context,
  page,
  sidebar,
  url,
  online,
  startBridge,
  errors,
}) {
  const mobile = await context.newPage()
  await mobile.setViewportSize({ width: 390, height: 820 })
  mobile.setDefaultTimeout(15_000)
  mobile.on('pageerror', (error) => errors.push(error.message))
  await mobile.goto(`${url}/workbench?runner=build&thread=${threadId}`, { waitUntil: 'commit' })
  await mobile.waitForURL(`**/r/build/chat/${threadId}`)
  await mobile.getByText('构建机 回复 恢复后继续', { exact: true }).waitFor()
  await mobile.getByRole('button', { name: '返回', exact: true }).click()
  const currentRunner = mobile.getByRole('combobox', { name: /^执行机器：构建机/ })
  const bootRequests = []
  mobile.on('request', (request) => {
    if (request.isNavigationRequest() || request.url().endsWith('/api/auth/me')) bootRequests.push(request.url())
  })
  await mobile.route('**/r/*/api/**', async (route) => {
    await delay(200)
    await route.continue()
  })
  runners[0].stop()
  await until(async () => !(await online('local')), 'target offline before switching')
  await currentRunner.click()
  await mobile.getByRole('option', { name: /^本机/ }).click()
  await mobile.waitForURL('**/r/local/')
  await mobile.getByText('执行机暂时无响应，正在重试…').waitFor()
  assert.equal(await mobile.getByText('还没有会话').count(), 0)
  startBridge(runners[0])
  await mobile.getByText('会话 · 本机', { exact: true }).waitFor()
  assert.equal(await mobile.getByText('会话 · 构建机', { exact: true }).count(), 0)

  const timings = []
  for (const runner of [...runners, ...runners, ...runners].reverse()) {
    await mobile.locator('#runner-select').click()
    const start = Date.now()
    await mobile.getByRole('option', { name: new RegExp(`^${runner.name}`) }).click()
    await mobile.waitForURL(`**/r/${runner.id}/`)
    await mobile.getByText(`会话 · ${runner.name}`, { exact: true }).waitFor()
    timings.push(Date.now() - start)
  }
  console.log('Mobile runner switch to visible list (ms)', timings)
  await mobile.goBack()
  await mobile.getByText('会话 · 构建机', { exact: true }).waitFor()
  await mobile.goForward()
  await mobile.getByText('会话 · 本机', { exact: true }).waitFor()
  assert.deepEqual(bootRequests, [])

  await mobile.close()
  const direct = await browser.newContext({
    viewport: { width: 390, height: 820 },
    storageState: await context.storageState(),
    serviceWorkers: 'block',
  })
  try {
    const phone = await direct.newPage()
    phone.setDefaultTimeout(20_000)
    phone.on('pageerror', (error) => errors.push(error.message))
    const offers = []
    phone.on('request', (request) => {
      if (request.url().endsWith('/api/workbench/peer')) offers.push(request.url())
    })
    await phone.goto(`${url}/r/local/`)
    for (const runner of [...runners, ...runners]) {
      await phone.getByText(`会话 · ${runner.name}`, { exact: true }).click()
      await phone.waitForURL(`**/r/${runner.id}/chat/${threadId}`)
      await phone.getByText(`${runner.name} 回复 ${runner.name}输入`, { exact: true }).waitFor()
      await phone.getByRole('button', { name: '返回', exact: true }).click()
      await phone.locator('#runner-select').click()
      await phone
        .getByRole('option', { name: new RegExp(`^${runner.name}`) })
        .getByText('P2P')
        .waitFor()
      const other = runners.find((item) => item !== runner)
      await phone.getByRole('option', { name: new RegExp(`^${other.name}`) }).click()
      await phone.waitForURL(`**/r/${other.id}/`)
    }
    assert.equal(offers.length, 2, 'returning to a runner reused the direct connection')
  } finally {
    await direct.close()
  }

  await page.goto(`${url}/settings`)
  await page.getByRole('tab', { name: '执行机器', exact: true }).click()
  const buildSwitch = page.getByRole('switch', { name: '在工作台启用 构建机' })
  const localSwitch = page.getByRole('switch', { name: '在工作台启用 本机' })
  await until(() => runners[1].sockets.size > 0, 'build workbench connected before switching off')
  await buildSwitch.click()
  await until(async () => (await buildSwitch.getAttribute('aria-checked')) === 'false', 'build switch off')
  await until(() => runners[1].sockets.size === 0, 'build workbench disconnected')
  assert.equal(await sidebar.getByText('构建机', { exact: true }).count(), 0)
  const buildStatus = buildSwitch.locator('..').getByRole('img', { name: '在线', exact: true })
  await buildStatus.hover()
  await page.getByRole('tooltip', { name: '在线', exact: true }).waitFor()

  const buildTraffic = []
  const recordBuildTraffic = (requestUrl) => {
    const request = new URL(requestUrl)
    if (/^\/r\/build\/(?:api\/|ws)/.test(request.pathname)) buildTraffic.push(request.pathname)
  }
  page.on('request', (request) => recordBuildTraffic(request.url()))
  page.on('websocket', (socket) => recordBuildTraffic(socket.url()))
  const disabledLink = await context.newPage()
  await disabledLink.setViewportSize({ width: 390, height: 820 })
  disabledLink.on('request', (request) => recordBuildTraffic(request.url()))
  disabledLink.on('websocket', (socket) => recordBuildTraffic(socket.url()))
  await disabledLink.goto(`${url}/r/build/chat/${threadId}`)
  await disabledLink.waitForURL('**/r/local/')
  await disabledLink.getByText('会话 · 本机', { exact: true }).waitFor()
  await delay(5_200)
  assert.deepEqual(buildTraffic, [])
  assert.equal(runners[1].sockets.size, 0)
  await disabledLink.close()

  const machineSettings = page.getByRole('region', { name: '执行机器', exact: true })
  assert.equal(await machineSettings.getByRole('button', { name: '检查更新' }).count(), 0)
  await page.getByRole('tab', { name: '更新', exact: true }).click()
  assert.deepEqual(buildTraffic, [])
  await page.getByRole('button', { name: '批量更新', exact: true }).click()
  const updater = page.getByRole('dialog', { name: '更新执行机' })
  const buildUpdate = updater.getByRole('listitem').filter({ has: page.getByText('构建机', { exact: true }) })
  await buildUpdate.getByText('不支持在线更新', { exact: true }).waitFor()
  assert.deepEqual(buildTraffic, ['/r/build/api/system/update'])
  await page.keyboard.press('Escape')

  await page.getByRole('tab', { name: '执行机器', exact: true }).click()
  await localSwitch.click()
  await until(() => runners[0].sockets.size === 0, 'local workbench disconnected')
  runners[1].updatesSupported = true
  await page.goto(`${url}/workbench?runner=build&thread=${threadId}`)
  await page.getByRole('heading', { name: '工作台没有已启用的执行机' }).waitFor()
  await page.getByRole('button', { name: '管理执行机' }).click()
  await page.getByRole('button', { name: '返回设置' }).click()
  await page.locator('[data-settings-section="updates"]').click()
  await page.getByRole('button', { name: '批量更新' }).click()
  await buildUpdate.getByText('空闲', { exact: true }).waitFor()
  await updater.getByRole('button', { name: '重新检查', exact: true }).click()
  await updater.getByRole('button', { name: '更新所选 (1)', exact: true }).click()
  const confirmation = page.getByRole('dialog', { name: '确认更新所选 Runner', exact: true })
  await confirmation.getByText('构建机', { exact: true }).waitFor()
  await confirmation.getByRole('button', { name: '确认更新', exact: true }).click()
  await buildUpdate.getByText('更新成功', { exact: true }).waitFor()
  assert.equal(runners[1].sockets.size, 0)
  assert.ok(buildTraffic.every((pathname) => pathname === '/r/build/api/system/update'))
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '返回设置' }).click()
  await page.locator('[data-settings-section="runners"]').click()
  await buildStatus.waitFor()
  await buildSwitch.click()
  await until(() => runners[1].sockets.size > 0, 'build workbench reconnected after switching on')
  assert.equal(runners[0].sockets.size, 0)
  assert.deepEqual(errors, [])
}
