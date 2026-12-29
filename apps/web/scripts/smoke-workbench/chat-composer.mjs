import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { faults, imageBytes, item, runners, sendEvent, summary } from './fixtures.mjs'
import { routeHttp } from './routes.mjs'

export async function checkChatSend(browser, origin) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    serviceWorkers: 'block',
  })
  const session = {
    ...summary(runners[1]),
    id: 'agy:send-smoke',
    provider: 'antigravity',
    title: 'Antigravity 发送测试',
    model: 'gemini-mock',
    reasoningEffort: 'low',
  }
  const endpoint = `/r/build/api/sessions/${encodeURIComponent(session.id)}`
  const history = []
  const commands = []
  const interrupts = []
  const transport = new EventEmitter()
  let modelRequests = 0
  const inspected = []
  const inspection = Promise.withResolvers()
  try {
    await context.route(/\/(?:r\/[^/]+\/)?api\//, (route) => {
      const { pathname, searchParams } = new URL(route.request().url())
      if (pathname === `${endpoint}/open`) return route.fulfill({ json: session })
      if (pathname === endpoint) return route.fulfill({ json: { session, turns: history } })
      if (pathname === '/r/build/api/providers/antigravity/models') {
        const models = [
          { id: 'gemini-mock', displayName: 'Gemini Mock', efforts: ['low', 'high'] },
          { id: 'gemini-second', displayName: 'Gemini Second' },
          { id: 'gemini-auto', displayName: 'Gemini Auto' },
        ]
        if (searchParams.has('model')) {
          inspected.push(searchParams.get('model'))
          if (searchParams.get('model') === 'gemini-auto') {
            if (inspected.length === 1) return route.fulfill({ status: 503, json: { error: 'offline' } })
            models[2].efforts = []
            return route.fulfill({ json: { data: models } })
          }
          models[1].efforts = ['low', 'high']
          return inspection.promise.then(() => route.fulfill({ json: { data: models } }))
        }
        modelRequests++
        return route.fulfill({ json: { data: modelRequests === 1 ? [] : models } })
      }
      return routeHttp(route)
    })
    await context.routeWebSocket(/\/r\/build\/ws$/, (route) => {
      route.onMessage((raw) => {
        const message = JSON.parse(raw)
        if (message.type === 'ping') route.send(JSON.stringify({ type: 'pong' }))
        if (message.type === 'subscribe' && message.threadId === session.id) transport.emit('subscribed')
        if (message.type === 'interrupt') interrupts.push(message)
        if (message.type !== 'startTurn') return
        commands.push(message)
        transport.emit('send', {
          route,
          reply: (response) => route.send(JSON.stringify({ ...response, requestId: message.clientRequestId })),
        })
      })
      route.send(JSON.stringify({ type: 'hello' }))
    })
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    page.on('pageerror', (error) => faults.push(error.message))
    await page.clock.install()
    await Promise.all([
      once(transport, 'subscribed', { signal: AbortSignal.timeout(8000) }),
      page.goto(`${origin}/r/build/chat/${encodeURIComponent(session.id)}`),
    ])
    const draft = page.getByRole('textbox', { name: '输入任务' })
    const sendButton = page.getByRole('button', { name: '发送', exact: true })
    const modelPicker = page.getByRole('button', { name: /^选择模型 · Antigravity/ })
    const modelPanel = page.getByRole('dialog', { name: '选择模型', exact: true })
    const retryModels = modelPanel.getByRole('button', { name: '重新获取 Antigravity 模型' })
    await modelPicker.click()
    await retryModels.waitFor()
    await retryModels.click()
    await modelPanel.getByRole('button', { name: 'Antigravity · Gemini Mock', exact: true }).waitFor()
    await modelPanel.getByRole('button', { name: '关闭模型选择', exact: true }).click()
    const quotaPicker = page.getByRole('button', { name: '账号剩余额度 82%' })
    await quotaPicker.waitFor()
    const quotaPanel = page.getByRole('dialog', { name: '账号额度', exact: true })
    async function dismissQuotaAt(action) {
      const [target, quotaTarget] = await Promise.all([action.boundingBox(), quotaPicker.boundingBox()])
      assert.ok(target && quotaTarget && (await action.isEnabled()))
      const gapStart = quotaTarget.x + quotaTarget.width
      assert.ok(target.x - gapStart >= 16)
      await page.touchscreen.tap((gapStart + target.x) / 2, target.y + target.height / 2)
      assert.equal(await quotaPanel.isVisible(), false)
      await quotaPicker.tap()
      await quotaPanel.waitFor()
      await page.touchscreen.tap(target.x + target.width / 2, target.y + target.height / 2)
      await quotaPanel.waitFor({ state: 'hidden' })
    }
    async function send(text) {
      await draft.fill(text)
      const [[command]] = await Promise.all([
        once(transport, 'send', { signal: AbortSignal.timeout(8000) }),
        sendButton.click(),
      ])
      return command
    }

    const sentText = '延迟确认的指令'
    await draft.fill(sentText)
    await dismissQuotaAt(sendButton)
    assert.equal(commands.length, 0, 'dismissing quota must keep the draft unsent')
    assert.equal(await draft.inputValue(), sentText)
    const confirmed = await send(sentText)
    const sending = page.getByRole('button', { name: '发送中…', exact: true })
    await sending.waitFor()
    assert.equal(await sending.isDisabled(), true)
    await draft.press('Control+Enter')
    await page.getByText('正在等待 AGY 启动回合…', { exact: true }).waitFor()
    assert.equal(commands.length, 1)
    assert.equal(commands[0].model, undefined)
    assert.equal(commands[0].effort, undefined)
    assert.equal(await draft.inputValue(), sentText)
    const turnId = 'agy:send-smoke:turn:0'
    const prompt = item('accepted-prompt', 'user', sentText)
    const event = { threadId: session.id, turnId }
    history.push({ id: turnId, status: 'completed', items: [prompt] })
    sendEvent(confirmed.route, { ...event, kind: 'turn.started' })
    sendEvent(confirmed.route, { ...event, kind: 'item.completed', item: prompt })
    confirmed.reply({ type: 'ack', ok: true, data: { turnId } })
    await page.getByText(sentText, { exact: true }).waitFor()
    await page.waitForFunction(() => document.querySelector('textarea')?.value === '')
    await dismissQuotaAt(page.getByRole('button', { name: '中断当前任务', exact: true }))
    assert.equal(interrupts.length, 0, 'dismissing quota must keep the turn running')
    sendEvent(confirmed.route, { ...event, kind: 'turn.completed', status: 'completed' })
    assert.equal(await sending.count(), 0)

    await page
      .locator('input[type=file]')
      .setInputFiles({ name: 'fixture.png', mimeType: 'image/png', buffer: imageBytes })
    const attachment = page.getByRole('img', { name: '待发送图片 1' })
    await attachment.waitFor()
    await modelPicker.tap()
    await modelPanel.getByRole('button', { name: 'Antigravity · Gemini Auto', exact: true }).tap()
    await modelPanel.getByRole('button', { name: '重试', exact: true }).tap()
    await modelPanel.waitFor({ state: 'hidden' })
    assert.equal(await modelPicker.getAttribute('title'), 'Antigravity · Gemini Auto')
    await modelPicker.tap()
    const secondModel = modelPanel.getByRole('button', { name: 'Antigravity · Gemini Second', exact: true })
    await secondModel.tap()
    await secondModel.and(page.locator('[aria-pressed=true]')).waitFor()
    assert.equal(await modelPanel.getByRole('button', { name: '高', exact: true }).count(), 0)
    inspection.resolve()
    await modelPanel.getByRole('button', { name: '高', exact: true }).tap()
    await modelPanel.waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: '账号剩余额度 19%' }).waitFor()
    assert.deepEqual(inspected, ['gemini-auto', 'gemini-auto', 'gemini-second'])
    const rejected = await send('被 AGY 拒绝的指令')
    assert.equal(commands[1].model, 'gemini-second')
    assert.equal(commands[1].effort, 'high')
    rejected.reply({ type: 'nack', error: '模拟 AGY 拒绝发送' })
    await page.getByRole('alert').filter({ hasText: '模拟 AGY 拒绝发送' }).waitFor()
    assert.equal(await draft.inputValue(), '被 AGY 拒绝的指令')
    assert.equal(await attachment.isVisible(), true)
    assert.equal(await sendButton.isEnabled(), true)

    const disconnectedText = '确认丢失的指令'
    const disconnected = await send(disconnectedText)
    history.push({
      id: 'agy:send-smoke:turn:1',
      status: 'completed',
      items: [item('missed-prompt', 'user', disconnectedText)],
    })
    const reconnected = once(transport, 'subscribed', { signal: AbortSignal.timeout(8000) })
    await disconnected.route.close({ code: 1011, reason: 'fixture disconnect' })
    const unconfirmed = page.getByRole('status').filter({ hasText: '发送状态待确认' })
    await unconfirmed.waitFor()
    await reconnected
    await page.getByText(disconnectedText, { exact: true }).waitFor()
    assert.equal(await draft.inputValue(), disconnectedText)
    assert.equal(commands.length, 3)

    const timedOutText = '等待确认超时的指令'
    await send(timedOutText)
    await sending.waitFor()
    await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === endpoint),
      page.clock.fastForward(120_000),
    ])
    await unconfirmed.waitFor()
    assert.equal(await draft.inputValue(), timedOutText)
    assert.equal(commands.length, 4)
    console.log('Mock AGY send feedback and reconnect smoke passed.')
  } finally {
    inspection.resolve()
    await context.close()
  }
}

export async function checkModelPicker(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 850 }, serviceWorkers: 'block' })
  const session = {
    ...summary(runners[1]),
    conversationManaged: true,
    status: 'working',
    model: 'gpt-6.3-astra',
    reasoningEffort: 'high',
    sandbox: 'danger-full-access',
    approvalPolicy: 'never',
  }
  const agentNames = {
    codex: 'Codex',
    claude: 'Claude Code',
    opencode: 'OpenCode',
    antigravity: 'Antigravity',
    gemini: 'Gemini CLI',
    qwen: 'Qwen Code',
    cursor: 'Cursor CLI',
    roo: 'Roo Code',
    aider: 'Aider',
    kilo: 'Kilo Code',
  }
  const providers = Object.entries(agentNames).map(([id, displayName]) => ({
    id,
    displayName,
    available: id !== 'aider',
    conversationSwitch: true,
    conversationReceipts: true,
  }))
  const catalogues = {
    codex: [
      {
        id: 'gpt-6.3-astra',
        displayName: 'GPT-6.3-Astra',
        efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
      },
    ],
    claude: [
      { id: 'claude-opus-4.7', displayName: 'Claude Opus 4.7', efforts: ['low', 'high'], defaultEffort: 'high' },
    ],
    opencode: [{ id: 'claude-opus-4.7', displayName: 'Claude Opus 4.7', efforts: ['medium'] }],
  }
  const base = '/r/build'
  const endpoint = `${base}/api/sessions/${session.id}`
  const modelRequests = new Map()
  const queueCommands = []
  try {
    await context.route(/\/(?:r\/[^/]+\/)?api\//, (route) => {
      const { pathname } = new URL(route.request().url())
      if (pathname === `${endpoint}/open`) return route.fulfill({ json: session })
      if (pathname === endpoint)
        return route.fulfill({
          json: {
            session,
            turns: [{ id: 'turn-running', status: 'inProgress', provider: 'codex', model: 'gpt-6.3-astra', items: [] }],
          },
        })
      if (pathname === `${base}/api/providers`) return route.fulfill({ json: { data: providers, default: 'codex' } })
      const match = pathname.match(/^\/r\/build\/api\/providers\/([^/]+)\/models$/)
      if (match) {
        const id = match[1]
        modelRequests.set(id, (modelRequests.get(id) ?? 0) + 1)
        return route.fulfill({
          json: { data: catalogues[id] ?? [{ id: `${id}-model`, displayName: `${agentNames[id]} Model` }] },
        })
      }
      return routeHttp(route)
    })
    await context.routeWebSocket(/\/r\/build\/ws$/, (route) => {
      route.onMessage((raw) => {
        const msg = JSON.parse(raw)
        if (msg.type === 'ping') {
          route.send(JSON.stringify({ type: 'pong' }))
          return
        }
        const ack = (extra) =>
          route.send(JSON.stringify({ type: 'ack', requestId: msg.clientRequestId, ok: true, ...extra }))
        if (msg.type === 'conversation.send') {
          queueCommands.push(msg)
          const text = msg.input.find((part) => part.type === 'text')?.text ?? ''
          sendEvent(route, {
            kind: 'conversation.operation',
            threadId: session.id,
            operation: { id: msg.clientMessageId, target: msg.target, status: 'queued', preview: text },
          })
          return ack({ data: { operationId: msg.clientMessageId, status: 'queued' } })
        }
        if (msg.type === 'conversation.steer' || msg.type === 'conversation.cancel') {
          queueCommands.push(msg)
          if (
            msg.type === 'conversation.steer' &&
            queueCommands.filter((c) => c.type === 'conversation.steer').length === 2
          ) {
            return route.send(
              JSON.stringify({
                type: 'nack',
                requestId: msg.clientRequestId,
                ok: false,
                error: `unknown message type: ${JSON.stringify(msg)}`,
              }),
            )
          }
          sendEvent(route, {
            kind: 'conversation.operation',
            threadId: session.id,
            operation: {
              id: msg.operationId,
              target: { provider: 'codex', model: 'gpt-6.3-astra' },
              status: msg.type === 'conversation.steer' ? 'completed' : 'cancelled',
            },
          })
          return ack()
        }
        if (msg.type === 'steer') {
          queueCommands.push(msg)
          return ack()
        }
      })
      route.send(JSON.stringify({ type: 'hello' }))
    })
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    page.on('pageerror', (error) => faults.push(error.message))
    await page.goto(`${origin}${base}/chat/${session.id}`)
    const draft = page.getByRole('textbox', { name: '输入任务' })
    const picker = page.getByRole('button', { name: /^选择模型 · / })
    const dialog = page.getByRole('dialog', { name: '选择模型', exact: true })
    const filters = dialog.getByRole('navigation', { name: '按 Agent 筛选' })
    const search = dialog.getByRole('searchbox', { name: '搜索模型或 Agent' })
    const modelList = dialog.getByRole('region', { name: '模型列表' })
    const recent = modelList.getByRole('region', { name: '最近使用', exact: true })
    const opus = modelList.getByRole('button', { name: 'Claude Code · Claude Opus 4.7', exact: true })
    const favorite = modelList.getByRole('button', { name: '收藏 Claude Code · Claude Opus 4.7', exact: true })
    await draft.press('Control+Shift+M')
    await filters.getByRole('button', { name: /^Kilo Code/ }).waitFor()
    assert.equal(await filters.getByRole('button').count(), 11)
    assert.equal(await search.evaluate((input) => document.activeElement === input), true)
    const currentModel = recent.getByRole('button', { name: 'Codex · GPT-6.3-Astra', exact: true })
    await currentModel.waitFor()
    const persistent = dialog.getByRole('button', { name: '持续推理', exact: true })
    const hint = persistent.getByRole('tooltip')
    await persistent.hover()
    await hint.waitFor()
    await page.mouse.move(0, 0)
    await hint.waitFor({ state: 'hidden' })
    assert.equal(await currentModel.getAttribute('aria-pressed'), 'true')
    assert.equal(await modelList.getByRole('button', { name: 'Codex · GPT-6.3-Astra', exact: true }).count(), 1)
    await search.press('ArrowRight')
    assert.equal(await filters.getByRole('button', { name: /^Codex/ }).getAttribute('aria-pressed'), 'true')
    await search.fill('op4')
    await modelList.getByRole('button', { name: 'OpenCode · Claude Opus 4.7', exact: true }).waitFor()
    await favorite.click()
    await search.fill('')
    await modelList.getByRole('region', { name: '收藏', exact: true }).getByText('Claude Opus 4.7').waitFor()
    await search.fill('claude code opus')
    await opus.waitFor()
    await search.press('ArrowDown')
    await search.press('Enter')
    const effort = dialog.getByRole('group', { name: '思考强度', exact: true })
    const high = effort.getByRole('button', { name: '高', exact: true })
    const low = effort.getByRole('button', { name: '低', exact: true })
    const focused = page.locator(':focus')
    await high.and(focused).waitFor()
    assert.equal(await high.getAttribute('aria-pressed'), 'true')
    assert.equal(await effort.getByRole('button', { name: '中', exact: true }).count(), 0)
    await page.keyboard.press('ArrowLeft')
    await low.and(focused).waitFor()
    await page.keyboard.press('Enter')
    await dialog.waitFor({ state: 'hidden' })
    await page.getByRole('status').filter({ hasText: '下一轮 · Claude Code · Claude Opus 4.7 · 低' }).waitFor()
    await picker.click()
    await opus.click()
    await low.and(focused).waitFor()
    await effort.getByRole('button', { name: '自动', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.match(await picker.getAttribute('title'), /思考强度 自动/)
    await page.getByRole('button', { name: '撤销模型切换', exact: true }).click()
    await page.getByRole('button', { name: '选择模型 · Codex · GPT-6.3-Astra', exact: true }).waitFor()

    // While the session is working, sending defaults to queueing with Steer (引导) and Cancel (取消) actions.
    const queueButton = page.getByRole('button', { name: '加入队列', exact: true })
    const queueList = page.getByRole('list', { name: '发送队列', exact: true })
    const queueAndAct = async (text, action) => {
      await draft.fill(text)
      await queueButton.click()
      await queueList.getByText('排队中 · 空闲后发送', { exact: true }).waitFor()
      await queueList.getByText(text, { exact: true }).waitFor()
      await queueList.getByRole('button', { name: action, exact: true }).click()
      await queueList.waitFor({ state: 'hidden' })
    }
    await queueAndAct('先排队再引导', '引导')
    await queueAndAct('先排队再取消', '取消')
    // Older Runner without `conversation.steer` falls back to `steer` + `conversation.cancel`.
    await queueAndAct('旧执行机兼容引导', '引导')
    assert.deepEqual(
      queueCommands.map((cmd) => cmd.type),
      [
        'conversation.send',
        'conversation.steer',
        'conversation.send',
        'conversation.cancel',
        'conversation.send',
        'conversation.steer',
        'steer',
        'conversation.cancel',
      ],
    )
    assert.deepEqual(queueCommands.find((cmd) => cmd.type === 'steer')?.input, [
      { type: 'text', text: '旧执行机兼容引导' },
    ])

    await page.reload()
    const quotaTrigger = page.getByRole('button', { name: /^账号剩余额度/ })
    await page.getByRole('button', { name: '账号剩余额度 28%' }).waitFor()
    assert.equal(await quotaTrigger.innerText(), '')
    await quotaTrigger.hover()
    assert.equal(await quotaTrigger.getAttribute('title'), '账号剩余额度 28%')
    const ring = quotaTrigger.locator('[aria-hidden]')
    assert.equal((await ring.boundingBox()).width, 16)
    assert.match(await ring.evaluate((element) => getComputedStyle(element).backgroundImage), /28%/)
    const ringColor = () => quotaTrigger.locator('[aria-hidden]').evaluate((ring) => getComputedStyle(ring).color)
    const warningColor = await ringColor()
    await quotaTrigger.click()
    const quota = page.getByRole('dialog', { name: '账号额度' })
    await quota.getByText('5 小时').waitFor()
    await quota.getByText('每周').waitFor()
    await quota.getByRole('button', { name: '刷新额度' }).click()
    await quota.getByText('17%').waitFor()
    assert.notEqual(await ringColor(), warningColor)
    await page.keyboard.press('Escape')
    const stop = page.getByRole('button', { name: '中断当前任务', exact: true })
    const permission = page.getByRole('combobox', { name: '权限', exact: true })
    const fits = (label) => label.evaluate((element) => element.scrollWidth <= element.clientWidth)
    for (const width of [320, 360, 390, 430]) {
      await page.setViewportSize({ width, height: 820 })
      await page
        .getByRole('button', { name: /^账号剩余额度/ })
        .and(page.locator('.size-11'))
        .waitFor()
      const [modelTarget, quotaTarget, stopTarget, permissionTarget] = await Promise.all(
        [picker, quotaTrigger, stop, permission].map((control) => control.boundingBox()),
      )
      assert.equal(quotaTarget.y, modelTarget.y)
      assert.equal(quotaTarget.y, stopTarget.y)
      assert.equal(quotaTarget.y, permissionTarget.y)
      assert.ok(quotaTarget.width >= 44 && quotaTarget.height >= 44)
      assert.equal(modelTarget.x - (permissionTarget.x + permissionTarget.width), 2)
      assert.ok(stopTarget.x - (quotaTarget.x + quotaTarget.width) >= 16)
      assert.equal((await ring.boundingBox()).width, 18)
      if (width >= 360) assert.ok(await fits(permission.getByText('完全访问', { exact: true })))
      if (width >= 390) assert.ok(await fits(picker.getByText(/GPT-6\.3-Astra/)))
    }
    await page.setViewportSize({ width: 390, height: 820 })
    await picker.click()
    await recent.getByRole('button', { name: '取消收藏 Claude Code · Claude Opus 4.7', exact: true }).waitFor()
    assert.equal(await persistent.innerText().then((text) => text.trim()), '∞')
    for (const id of ['codex', 'claude', 'opencode', 'antigravity']) {
      assert.equal(modelRequests.get(id), 1, `${id} should reuse its catalogue after reload`)
    }
    assert.equal(
      await effort.evaluate((group) => new Set([...group.querySelectorAll('button')].map((b) => b.offsetTop)).size),
      1,
    )
    await persistent.dispatchEvent('pointerdown', { pointerType: 'touch' })
    await hint.waitFor()
    await persistent.dispatchEvent('pointerup', { pointerType: 'touch' })
    await hint.waitFor({ state: 'hidden' })
    await persistent.dispatchEvent('click', { detail: 1 })
    assert.equal(await persistent.getAttribute('aria-pressed'), 'false')
    await persistent.click()
    await dialog.waitFor({ state: 'hidden' })
    await picker.click()
    assert.equal(await persistent.getAttribute('aria-pressed'), 'true')
    const scope = dialog.getByRole('button', { name: /全部 Agent · 10.*切换 Agent/ })
    await scope.click()
    await modelList.waitFor({ state: 'hidden' })
    assert.equal(await scope.getAttribute('aria-expanded'), 'true')
    await filters.getByRole('button', { name: /^Kilo Code/ }).click()
    await modelList.getByRole('button', { name: 'Kilo Code · Kilo Code Model', exact: true }).waitFor()
    assert.equal(await filters.isVisible(), false)
    assert.equal(await modelList.getByRole('button', { name: /^Codex · / }).count(), 0)
    const bounds = await dialog.boundingBox()
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390 && bounds.y >= 0 && bounds.y + bounds.height <= 820)
    await modelList.getByRole('button', { name: 'Kilo Code · Kilo Code Model', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await picker.getAttribute('title'), 'Kilo Code · Kilo Code Model')
    await picker.click()
    await modelList.getByRole('button', { name: 'Codex · 默认模型', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await picker.getAttribute('title'), 'Codex · 默认模型')
    console.log('Model picker keyboard, reasoning efforts, bookmarks, filters and next-turn selection smoke passed.')
  } finally {
    await context.close()
  }
}
