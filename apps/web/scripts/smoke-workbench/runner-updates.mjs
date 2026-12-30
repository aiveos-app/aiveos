import assert from 'node:assert/strict'
import { faults, runners } from './fixtures.mjs'
import { routeHttp } from './routes.mjs'

export async function checkRunnerUpdates(browser, origin, width) {
  const context = await browser.newContext({
    viewport: { width, height: 850 },
    serviceWorkers: 'block',
    timezoneId: 'Asia/Shanghai',
  })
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
  const hubRelease = { ...release('stable'), createdAt: '2024-12-23T16:08:30Z' }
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
    await section.getByRole('button', { name: 'Hub详情' }).click()
    const hubDetails = page.getByRole('dialog', { name: 'Hub', exact: true })
    await hubDetails.getByText('发布时间 2024-12-24 00:08', { exact: true }).waitFor()
    assert.equal(await hubDetails.locator('time').getAttribute('datetime'), hubRelease.createdAt)
    await hubDetails.getByRole('button', { name: '关闭' }).click()
    await hubDetails.waitFor({ state: 'hidden' })
    await section.getByRole('button', { name: 'Runner · 构建机详情' }).click()
    const runnerDetails = page.getByRole('dialog', { name: 'Runner · 构建机', exact: true })
    await runnerDetails.getByText('可用版本', { exact: true }).waitFor()
    assert.equal(await runnerDetails.getByText(/发布时间/).count(), 0)
    await runnerDetails.getByRole('button', { name: '关闭' }).click()
    await runnerDetails.waitFor({ state: 'hidden' })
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
    const developmentLink = updates
      .getByRole('listitem')
      .filter({ hasText: '空闲执行机' })
      .getByRole('link', { name: '查看更新说明', exact: true })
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
      const idleTarget = confirm.getByRole('listitem').filter({ hasText: '空闲执行机' })
      assert.equal(
        await idleTarget.getByRole('link', { name: '查看更新说明' }).getAttribute('href'),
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
