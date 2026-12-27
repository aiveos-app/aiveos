import assert from 'node:assert/strict'
import { faults, sendEvent, sockets, threadId } from './fixtures.mjs'
import { routeHttp, routeSocket } from './routes.mjs'

export async function checkNotifications(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 850 }, serviceWorkers: 'block' })
  const fixture = { requests: [], pushSubs: new Set() }
  try {
    await context.addInitScript(() => {
      const records = []
      const closedTags = []
      const tones = []
      const instances = new Map()
      window.__notifyTest = {
        records,
        closedTags,
        tones,
        clickLast: () => {
          const last = records.at(-1)
          const inst = last ? instances.get(last.tag) : null
          inst?.onclick?.()
        },
      }

      class MockNotification {
        static permission = 'default'
        static async requestPermission() {
          MockNotification.permission = 'granted'
          return 'granted'
        }
        constructor(title, options = {}) {
          this.title = title
          this.body = options.body || ''
          this.tag = options.tag || ''
          this.data = options.data || null
          records.push({ title: this.title, body: this.body, tag: this.tag, data: this.data })
          instances.set(this.tag, this)
        }
        close() {
          closedTags.push(this.tag)
        }
      }
      Object.defineProperty(window, 'Notification', { value: MockNotification, configurable: true })

      class MockOscillator {
        type = 'sine'
        frequency = { setValueAtTime: (freq) => tones.push(freq) }
        connect() {}
        start() {}
        stop() {}
      }
      class MockAudioContext {
        state = 'running'
        currentTime = 0
        destination = {}
        resume() {
          return Promise.resolve()
        }
        createOscillator() {
          return new MockOscillator()
        }
        createGain() {
          return {
            gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
            connect() {},
          }
        }
      }
      Object.defineProperty(window, 'AudioContext', { value: MockAudioContext, configurable: true })

      let activeSub = null
      const makeSub = () => ({
        endpoint: 'https://push.example.test/sub-browser-1',
        expirationTime: null,
        getKey: (name) =>
          name === 'p256dh'
            ? new Uint8Array([4, ...Array.from({ length: 64 }, (_, i) => i + 1)]).buffer
            : new Uint8Array(Array.from({ length: 16 }, (_, i) => i + 1)).buffer,
        unsubscribe: async () => {
          activeSub = null
          return true
        },
      })
      const mockReg = {
        pushManager: {
          getSubscription: async () => activeSub,
          subscribe: async () => {
            activeSub = makeSub()
            return activeSub
          },
        },
        getNotifications: async () => [],
      }
      Object.defineProperty(window, 'PushManager', { value: function PushManager() {}, configurable: true })
      Object.defineProperty(navigator, 'serviceWorker', {
        configurable: true,
        value: {
          ready: Promise.resolve(mockReg),
          getRegistration: async () => mockReg,
          register: async () => mockReg,
          addEventListener() {},
        },
      })
    })

    await context.route(/\/(?:r\/[^/]+\/)?api\//, (route) => routeHttp(route, 'multi', fixture))
    await context.routeWebSocket(/\/r\/[^/]+\/ws(?:\/terminal(?:\?.*)?)?$/, routeSocket)
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)
    page.on('pageerror', (error) => faults.push(error.message))

    await page.goto(`${origin}/r/local/settings?section=notifications`)
    await page.getByRole('heading', { name: '通知' }).waitFor()

    // Enable desktop notifications (grants mocked permission)
    const desktopSwitch = page.getByRole('switch', { name: /桌面通知/ })
    await desktopSwitch.click()
    await page.getByText('已开启桌面通知。').waitFor()
    assert.equal(await desktopSwitch.getAttribute('aria-checked'), 'true')

    // Trigger test desktop notification + sound
    await page.getByRole('button', { name: '测试提醒' }).click()
    await page.getByText('已触发桌面测试通知并播放提示音。').waitFor()
    const afterTest = await page.evaluate(() => ({
      records: window.__notifyTest.records.length,
      tones: window.__notifyTest.tones.length,
    }))
    assert.equal(afterTest.records, 1)
    assert.ok(afterTest.tones > 0)

    // Subscribe & test & unsubscribe PWA Web Push
    await page.getByRole('button', { name: '在本设备开启推送' }).click()
    await page.getByText('已开启 PWA Web Push 推送。').waitFor()
    await page.getByText('已订阅设备：1').waitFor()

    await page.getByRole('button', { name: '发送测试推送' }).click()
    await page.getByText('已向 1 台已订阅设备发送测试推送。').waitFor()

    await page.getByRole('button', { name: '取消本设备订阅' }).click()
    await page.getByText('已取消本设备的 PWA Web Push 订阅。').waitFor()
    await page.getByText('已订阅设备：0').waitFor()

    // Real WS event flow while user is on Settings (not focused on build session):
    // 1) approval.requested triggers desktop notification
    // 2) approval.resolved auto-closes that notification
    const buildThread = threadId
    const buildSocket = sockets.get('build')
    assert.ok(buildSocket, 'expected build runner websocket to be connected')
    sendEvent(buildSocket, {
      kind: 'approval.requested',
      approval: {
        requestId: 'req-notify-1',
        threadId: buildThread,
        turnId: 'turn-notify-1',
        itemId: 'item-notify-1',
        type: 'command',
        title: 'npm run deploy',
        availableDecisions: ['accept', 'decline'],
      },
    })
    await page.waitForFunction(() => window.__notifyTest.records.some((r) => r.body === 'npm run deploy'))

    sendEvent(buildSocket, { kind: 'approval.resolved', threadId: buildThread, requestId: 'req-notify-1' })
    await page.waitForFunction(() =>
      window.__notifyTest.closedTags.some((tag) => tag.includes('approval:req-notify-1')),
    )

    // 3) turn.completed triggers notification, and clicking it opens that chat tab!
    sendEvent(buildSocket, { kind: 'turn.started', threadId: buildThread, turnId: 'turn-done-1' })
    sendEvent(buildSocket, {
      kind: 'turn.completed',
      threadId: buildThread,
      turnId: 'turn-done-1',
      status: 'completed',
    })
    await page.waitForFunction(() => window.__notifyTest.records.some((r) => r.title.includes('任务完成')))
    const countBeforeClick = await page.evaluate(() => window.__notifyTest.records.length)

    await page.evaluate(() => window.__notifyTest.clickLast())
    await page.getByPlaceholder('给代理下达任务…').waitFor()

    // 4) Now focused on buildThread with onlyWhenBackground=true: next completion is suppressed!
    sendEvent(buildSocket, { kind: 'turn.started', threadId: buildThread, turnId: 'turn-suppressed-1' })
    sendEvent(buildSocket, {
      kind: 'turn.completed',
      threadId: buildThread,
      turnId: 'turn-suppressed-1',
      status: 'completed',
    })
    await page.waitForTimeout(300)
    const countAfterFocused = await page.evaluate(() => window.__notifyTest.records.length)
    assert.equal(countAfterFocused, countBeforeClick)

    // Mobile viewport check
    const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
    try {
      await mobileCtx.route(/\/(?:r\/[^/]+\/)?api\//, (route) => routeHttp(route, 'multi', fixture))
      await mobileCtx.routeWebSocket(/\/r\/[^/]+\/ws(?:\/terminal(?:\?.*)?)?$/, routeSocket)
      const mobilePage = await mobileCtx.newPage()
      mobilePage.on('pageerror', (error) => faults.push(error.message))
      await mobilePage.goto(`${origin}/r/local/settings`)
      await mobilePage.getByRole('button', { name: '通知' }).click()
      await mobilePage.getByRole('heading', { name: '通知' }).waitFor()
      await mobilePage.getByRole('switch', { name: /提示音/ }).waitFor()
    } finally {
      await mobileCtx.close()
    }
    console.log('Desktop notifications, sound chimes and PWA Web Push smoke passed.')
  } finally {
    await context.close()
  }
}
