import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  cwd,
  faults,
  item,
  recordingReport,
  recordingReportPath,
  runners,
  sendEvent,
  singleRunnerName,
  sockets,
  summary,
  threadId,
} from './fixtures.mjs'
import { routeHttp, routeSocket } from './routes.mjs'

export async function checkLegacyBoot(browser, origin, mode, base) {
  const context = await browser.newContext({ viewport: { width: 390, height: 820 }, serviceWorkers: 'block' })
  try {
    const requests = new Set()
    await context.route(/\/(?:r\/[^/]+\/)?api\//, (route) => {
      const { pathname, searchParams } = new URL(route.request().url())
      requests.add(pathname)
      if (pathname === '/api/auth/sessions') {
        const lastSeenAt = Date.now()
        return route.fulfill({
          json: {
            data: [
              { id: 'phone', label: 'Android', via: 'pairing', current: true, lastSeenAt },
              { id: 'laptop', label: 'Windows', via: 'pin', ip: '192.0.2.1', current: false, lastSeenAt },
            ],
          },
        })
      }
      if (pathname === '/api/auth/sessions/laptop') {
        assert.equal(route.request().method(), 'DELETE')
        return route.fulfill({ json: { ok: true, self: false } })
      }
      if (mode === 'single' && pathname === `${base}/api/files/locations`) {
        return route.fulfill({ json: { data: ['/'] } })
      }
      if (pathname === `${base}/api/git/status`) {
        assert.equal(searchParams.get('root'), cwd)
        return route.fulfill({
          json: { isRepo: true, repoRoot: cwd, branch: 'main', ahead: 0, behind: 0, files: [] },
        })
      }
      if (pathname === `${base}/api/git/log`) {
        assert.equal(searchParams.get('root'), cwd)
        return route.fulfill({ json: { isRepo: true, repoRoot: cwd, hasMore: false, commits: [] } })
      }
      if (pathname === `${base}/api/files`) {
        const path = searchParams.get('path')
        if (path === `${cwd}/.github`) return route.fulfill({ json: { data: [], path } })
        if (mode === 'single' && path === '/repos') {
          return route.fulfill({ json: { data: [{ name: 'same-path', path: cwd, type: 'directory' }], path } })
        }
        if (mode === 'single' && path === '/') {
          return route.fulfill({ json: { data: [{ name: 'repos', path: '/repos', type: 'directory' }], path } })
        }
      }
      return routeHttp(route, mode)
    })
    await context.routeWebSocket(/\/(?:r\/[^/]+\/)?ws$/, routeSocket)
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)
    page.on('pageerror', (error) => faults.push(error.message))
    await page.goto(`${origin}/`)
    await page.waitForURL(`${origin}${base}/`)
    await page.getByText('会话 · 本机', { exact: true }).waitFor()
    const row = page.locator(`[data-session-id="${threadId}"]`)
    const directory = row.getByText('· same-path', { exact: true })
    await directory.waitFor()
    assert.equal(await row.getByText('执行中', { exact: true }).count(), 0)
    sendEvent(sockets.get('local'), { kind: 'session.status', threadId, status: 'working' })
    const status = row.getByText('执行中', { exact: true })
    await status.locator('[aria-hidden="true"]').waitFor()
    assert.equal(await directory.isVisible(), true)
    sendEvent(sockets.get('local'), { kind: 'session.status', threadId, status: 'idle' })
    await status.waitFor({ state: 'hidden' })
    assert.ok(requests.has('/api/auth/me'))
    assert.ok(requests.has(`${base}/api/projects`))
    assert.ok(requests.has(`${base}/api/sessions`))

    const navigation = page.getByRole('navigation', { name: '主导航' })
    await navigation.getByRole('link', { name: '文件', exact: true }).click()
    await page.getByRole('button', { name: '文件操作', exact: true }).click()
    await page.getByRole('menuitemcheckbox', { name: '显示隐藏文件和目录' }).click()
    await page.getByText('.gitignore', { exact: true }).waitFor()
    await page.getByText('.github', { exact: true }).click()
    await page.getByRole('heading', { name: '.github', exact: true }).waitFor()
    await navigation.getByRole('link', { name: '会话', exact: true }).click()
    await row.click()
    await page.waitForURL(`${origin}${base}/chat/${threadId}`)
    await page.getByRole('button', { name: '更多会话操作', exact: true }).click()
    await page.getByRole('menuitem', { name: '项目文件', exact: true }).click()
    await page.waitForURL(`${origin}${base}/files`)
    await page.getByRole('heading', { name: 'same-path', exact: true }).waitFor()
    const workspaceTools = page.getByRole('navigation', { name: '工作区工具' })
    assert.equal(
      await workspaceTools.getByRole('button', { name: '文件', exact: true }).getAttribute('aria-pressed'),
      'true',
    )
    await page.goBack()
    await page.waitForURL(`${origin}${base}/chat/${threadId}`)
    await page.getByRole('button', { name: '更多会话操作', exact: true }).click()
    await page.getByRole('menuitem', { name: '项目 Git', exact: true }).click()
    await page.waitForURL(`${origin}${base}/files`)
    await page.getByRole('heading', { name: 'same-path', exact: true }).waitFor()
    assert.equal(
      await workspaceTools.getByRole('button', { name: '改动', exact: true }).getAttribute('aria-pressed'),
      'true',
    )
    assert.ok(requests.has(`${base}/api/git/status`))
    await navigation.getByRole('link', { name: '会话', exact: true }).click()

    const openSettings = navigation.getByRole('link', { name: '设置', exact: true })
    const openAgents = page.getByRole('button', { name: /^代理(?:\s|$)/ })
    const openSecurity = page.getByRole('button', { name: /^安全(?:\s|$)/ })
    const openWorkspace = page.getByRole('button', { name: '工作区', exact: true })
    const backToSettings = page.getByRole('button', { name: '返回设置', exact: true })
    if (mode === 'single') {
      await page.getByText('会话 · 本机', { exact: true }).waitFor()
      const selector = page.getByRole('combobox', { name: `执行机器：${singleRunnerName}，在线`, exact: true })
      await selector.waitFor()
      assert.equal(await selector.textContent(), `${singleRunnerName}在线`)
      assert.equal(await page.getByText('OpenCode 不可用', { exact: true }).count(), 0)
      await selector.press('Enter')
      const runner = page.getByRole('option', { name: new RegExp(singleRunnerName) })
      await runner.getByText(/^(?:<1|\d+) ms$/).waitFor()
      assert.equal(await runner.getByText('自建 Hub', { exact: true }).count(), 0)
      await page.keyboard.press('Escape')
      await openSettings.click()
      await openAgents.waitFor()
      const agentTarget = await openAgents.boundingBox()
      assert.ok(agentTarget.height >= 44 && agentTarget.width >= 44, 'mobile settings touch target')
      assert.equal(requests.has(`${base}/api/agents`), false)
      assert.equal(await page.getByRole('button', { name: '登出所有设备', exact: true }).isVisible(), false)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false)
      await openAgents.click()
      await page.waitForURL(`${origin}${base}/settings?section=agents`)
      await page.reload()
      await page.getByText('OpenCode', { exact: true }).waitFor()
      await page.getByText('不可用', { exact: true }).waitFor()
      await page.getByRole('button', { name: 'OpenCode详情', exact: true }).click()
      const agent = page.getByRole('dialog', { name: `OpenCode | ${singleRunnerName}`, exact: true })
      await agent.getByRole('button', { name: '关闭', exact: true }).click()
      await backToSettings.click()
      await openAgents.waitFor()
      await openSecurity.click()
      await page.waitForURL(`${origin}${base}/settings?section=security`)
      await page.getByRole('button', { name: '登出所有设备', exact: true }).waitFor()
      await page.goBack()
      await openSecurity.waitFor()
    } else {
      await openSettings.click()
      await openAgents.waitFor()
      assert.equal(await page.getByRole('button', { name: /^管理执行机(?:\s|$)/ }).isVisible(), false)
    }

    await openWorkspace.click()
    await page.getByRole('button', { name: '选择工作目录', exact: true }).click()
    const picker = page.getByRole('dialog', { name: /工作目录$/ })
    const parentDirectory = picker.getByRole('button', { name: '上一级', exact: true })
    const directoryPath = picker.getByRole('textbox', { name: '目录路径' })
    await picker.getByText('没有子文件夹', { exact: true }).waitFor()
    if (mode === 'standalone') assert.equal(await parentDirectory.isDisabled(), true)
    await picker.getByRole('button', { name: '显示隐藏目录', exact: true }).click()
    const childDirectory = picker.getByRole('button', { name: '.github', exact: true })
    await childDirectory.click()
    await picker.getByText('没有子文件夹', { exact: true }).waitFor()
    await parentDirectory.click()
    await childDirectory.waitFor()
    assert.equal(await directoryPath.inputValue(), cwd)
    if (mode === 'single') {
      await parentDirectory.click()
      await picker.getByRole('button', { name: 'same-path', exact: true }).waitFor()
      assert.equal(await directoryPath.inputValue(), '/repos')
      await parentDirectory.click()
      await picker.getByRole('button', { name: 'repos', exact: true }).waitFor()
      assert.equal(await directoryPath.inputValue(), '/')
    }
    assert.equal(await parentDirectory.isDisabled(), true)
    await picker.getByRole('button', { name: '关闭', exact: true }).click()
    await backToSettings.click()

    const logoutAll = page.getByRole('button', { name: '登出所有设备', exact: true })
    await openSecurity.click()
    await logoutAll.waitFor()
    const manage = page.getByRole('button', { name: '管理', exact: true })
    const revoke = page.getByRole('button', { name: /^下线 Windows/ })
    await manage.waitFor()
    assert.equal(await revoke.count(), 0)
    await manage.click()
    await revoke.click()
    const confirmation = page.getByRole('dialog', { name: '下线此设备？' })
    await confirmation.getByRole('button', { name: '关闭' }).click()
    assert.equal(requests.has('/api/auth/sessions/laptop'), false)
    await revoke.click()
    await confirmation.getByRole('button', { name: '确认下线' }).click()
    await revoke.waitFor({ state: 'detached' })
    assert.ok(requests.has('/api/auth/sessions/laptop'))
    await page.getByRole('button', { name: '完成', exact: true }).click()
    await page.getByText('本机', { exact: true }).first().waitFor()
    await navigation.getByRole('link', { name: '会话', exact: true }).click()
    await page.getByText('会话 · 本机', { exact: true }).waitFor()
    await openSettings.click()
    await page.waitForURL(`${origin}${base}/settings?section=security`)
    await logoutAll.waitFor()

    await backToSettings.click()
    await openSecurity.waitFor()
    await navigation.getByRole('link', { name: '会话', exact: true }).click()
    await page.getByText('会话 · 本机', { exact: true }).waitFor()
    await openSettings.click()
    await page.waitForURL(`${origin}${base}/settings`)
    await openSecurity.waitFor()
    await navigation.getByRole('link', { name: '会话', exact: true }).click()

    await page.setViewportSize({ width: 1440, height: 850 })
    const sidebar = page.getByRole('complementary', { name: '工作区侧边栏' })
    if (mode === 'single') {
      const heading = sidebar.getByRole('button', { name: `${singleRunnerName} 的项目`, exact: true })
      await heading.getByTitle('在线', { exact: true }).waitFor()
      await heading.getByText(/^(?:<1|\d+) ms$/, { exact: true }).waitFor()
      assert.equal(await heading.getByText('自建 Hub', { exact: true }).count(), 0)
      assert.equal(await page.getByText('OpenCode 不可用', { exact: true }).count(), 0)
      await sidebar.getByRole('button', { name: '筛选会话', exact: true }).press('Enter')
      const runner = page.getByRole('menuitemradio', { name: new RegExp(singleRunnerName) })
      await runner.getByText(/^(?:<1|\d+) ms$/).waitFor()
      assert.equal(await runner.getByText('自建 Hub', { exact: true }).count(), 0)
      await page.keyboard.press('Escape')
    }
    await sidebar.getByTitle('会话 · 本机', { exact: true }).click()
    const tab = page.getByRole('tab', { selected: true })
    await tab.getByText(mode === 'single' ? singleRunnerName : '本机', { exact: true }).waitFor()
  } finally {
    await context.close()
  }
}

export async function checkWorkbenchRecording(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 850 }, serviceWorkers: 'block' })
  try {
    const reportPath = recordingReportPath
    const report = recordingReport
    const mount = `/api/preview-app/${'9'.repeat(48)}`
    await context.route(/\/(?:r\/[^/]+\/)?api\//, (route) => {
      const url = new URL(route.request().url())
      if (url.pathname.startsWith(`${mount}/`)) {
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: '<!doctype html><h1>录制样例应用</h1><script>parent.postMessage({type:"aiveos-preview",kind:"ready"},location.origin)</script>',
        })
      }
      if (url.pathname === '/api/preview-session') return route.fulfill({ json: { mount } })
      if (url.pathname === `/r/local/api/sessions/${threadId}`) {
        const text = `[样例报告](sandbox:${reportPath}) · [样例应用](http://localhost:5173/orders)`
        return route.fulfill({
          json: {
            session: summary(runners[0]),
            turns: [
              { id: 'recording-example', status: 'completed', items: [item('recording-links', 'assistant', text)] },
            ],
          },
        })
      }
      if (url.pathname === '/r/local/api/files/content' && url.searchParams.get('path') === reportPath) {
        return route.fulfill({
          json: { path: reportPath, text: report, bytes: Buffer.byteLength(report), truncated: false },
        })
      }
      if (url.pathname === '/r/local/api/files/download') return route.continue()
      return routeHttp(route)
    })
    await context.routeWebSocket(/\/r\/[^/]+\/ws$/, routeSocket)
    await context.addInitScript(() => {
      if (window.top !== window) return
      const capture = { surface: 'window', targets: [], frames: 0, stops: 0, audio: null, resize: false }
      window.fixtureRecording = capture
      window.RestrictionTarget = {
        async fromElement(target) {
          capture.targets.push(target instanceof HTMLIFrameElement ? target.title : target.className)
          return target
        },
      }
      Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
        async value(options) {
          capture.audio = options.audio
          capture.frames = 0
          capture.resize = false
          // Simulate the managed browser picker while recording real video frames.
          const canvas = document.createElement('canvas')
          canvas.width = 160
          canvas.height = 90
          const draw = canvas.getContext('2d')
          const timer = window.setInterval(() => {
            if (capture.resize && canvas.width === 160) {
              canvas.width = 94
              canvas.height = 118
            }
            draw.fillStyle = capture.resize ? '#22953c' : '#1854b7'
            draw.fillRect(0, 0, canvas.width, canvas.height)
            capture.frames++
          }, 50)
          const stream = canvas.captureStream(20)
          const [track] = stream.getVideoTracks()
          track.getSettings = () => ({ displaySurface: capture.surface })
          track.restrictTo = async () => {}
          const stop = track.stop.bind(track)
          track.stop = () => {
            window.clearInterval(timer)
            capture.stops++
            stop()
          }
          return stream
        },
      })
    })
    const page = await context.newPage()
    const recordingFaults = []
    let downloads = 0
    page.on('pageerror', (error) => recordingFaults.push(error.message))
    page.on('download', () => downloads++)
    await page.goto(`${origin}/workbench`)
    const sidebar = page.getByRole('complementary', { name: '工作区侧边栏' })
    await sidebar.getByTitle('会话 · 本机', { exact: true }).click()
    async function select(menu, name) {
      await page.getByRole('button', { name: menu, exact: true }).click()
      await page.getByRole('menuitem', { name, exact: true }).click()
    }
    const sessionMenu = '更多会话操作'
    const fileMenu = '更多文件操作'
    const appMenu = '预览选项'
    assert.equal(await page.getByRole('button', { name: '录制会话', exact: true }).count(), 0)
    await select(sessionMenu, '录制会话')
    const denied = page.getByRole('dialog', { name: '无法录制' })
    await denied.getByRole('alert').filter({ hasText: '选择当前 AiveOS 标签页' }).waitFor()
    assert.deepEqual(await page.evaluate(() => window.fixtureRecording.targets), [])
    assert.equal(await page.evaluate(() => window.fixtureRecording.stops), 1)
    await denied.getByRole('button', { name: '关闭', exact: true }).click()
    await denied.waitFor({ state: 'hidden' })
    await page.waitForFunction(() => document.body.style.pointerEvents !== 'none')
    await page.evaluate(() => {
      window.fixtureRecording.surface = 'browser'
    })

    async function start(menu, name) {
      await select(menu, name)
      await page.getByRole('button', { name: '停止录制', exact: true }).waitFor()
      await page.waitForFunction(() => window.fixtureRecording.frames >= 6)
    }

    const viewer = page.getByRole('dialog', { name: '录制预览' })
    const stop = page.getByRole('button', { name: '停止录制', exact: true })
    await start(sessionMenu, '录制会话')
    const framesBeforeResize = await page.evaluate(() => {
      window.fixtureRecording.resize = true
      return window.fixtureRecording.frames
    })
    await page.waitForFunction((before) => window.fixtureRecording.frames >= before + 12, framesBeforeResize)
    await stop.click()
    const player = viewer.locator('video[src^="blob:"]')
    const playback = await player.evaluate(async (video) => {
      video.muted = true
      await video.play()
      const canvas = document.createElement('canvas')
      canvas.width = video.videoWidth
      canvas.height = video.videoHeight
      const context = canvas.getContext('2d', { willReadFrequently: true })
      const sizes = new Set()
      let blue = false
      let green = false
      for (let i = 0; i < 60 && !video.ended; i++) {
        sizes.add(`${video.videoWidth}x${video.videoHeight}`)
        context.drawImage(video, 0, 0, canvas.width, canvas.height)
        const [r, g, b] = context.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data
        blue ||= b > r + 60 && b > g + 50
        green ||= g > r + 60 && g > b + 50
        await new Promise((resolve) => setTimeout(resolve, 30))
      }
      return { sizes: [...sizes], blue, green, ended: video.ended }
    })
    assert.deepEqual(playback, { sizes: ['160x90'], blue: true, green: true, ended: true })
    assert.equal(downloads, 0, 'stopping a recording must only open its preview')
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      viewer.getByRole('button', { name: '下载视频', exact: true }).click(),
    ])
    assert.match(download.suggestedFilename(), /\.(?:mp4|webm)$/)
    assert.ok(readFileSync(await download.path()).length > 0, 'the recording must contain video data')
    await viewer.getByRole('button', { name: '关闭', exact: true }).click()
    await viewer.waitFor({ state: 'hidden' })

    await page.getByRole('link', { name: '样例报告', exact: true }).click()
    await page.frameLocator('iframe[title="预览 recording-demo.html"]').getByRole('heading').waitFor()
    assert.equal(await page.getByRole('button', { name: '录制预览', exact: true }).count(), 0)
    const [reportDownload] = await Promise.all([page.waitForEvent('download'), select(fileMenu, '下载文件')])
    assert.equal(reportDownload.suggestedFilename(), 'recording-demo.html')
    assert.equal(readFileSync(await reportDownload.path(), 'utf8'), report)
    await start(fileMenu, '录制预览')
    await page.getByRole('button', { name: '源码', exact: true }).click()
    await viewer.locator('video[src^="blob:"]').waitFor()
    await viewer.getByRole('button', { name: '关闭', exact: true }).click()
    await viewer.waitFor({ state: 'hidden' })

    await page.getByRole('button', { name: '在执行机预览', exact: true }).click()
    await page.frameLocator('iframe[title="端口 5173 预览"]').getByRole('heading', { name: '录制样例应用' }).waitFor()
    await start(appMenu, '录制预览')
    await stop.click()
    await viewer.locator('video[src^="blob:"]').waitFor()
    const capture = await page.evaluate(() => window.fixtureRecording)
    assert.match(capture.targets[0], /workbench-chat-scroll/)
    assert.deepEqual(capture.targets.slice(1), ['预览 recording-demo.html', '端口 5173 预览'])
    assert.equal(capture.stops, 4)
    assert.equal(capture.audio, false)
    assert.equal(downloads, 2)
    assert.deepEqual(recordingFaults, [])
    console.log('Workbench session, HTML and app recording smoke passed.')
  } finally {
    await context.close()
  }
}
