import assert from 'node:assert/strict'
import { cwd, faults, filePath, item, sendEvent, sockets, threadId } from './fixtures.mjs'
import { routeHttp, routeSocket } from './routes.mjs'

export async function checkAuxiliaryPane(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 850 }, serviceWorkers: 'block' })
  const childThreadId = 'subagent-child-0001'
  const fixture = {
    requests: [],
    bgTerminals: [
      {
        itemId: 'cmd-bg-1',
        processId: 'proc-watch-1',
        command: 'npm run dev -- --port 5173',
        cwd,
        osPid: 4242,
        cpuPercent: 3.4,
        rssKb: 65536,
      },
    ],
    killedTerminals: [],
  }

  try {
    await context.route(/\/(?:r\/[^/]+\/)?api\//, (route) => {
      const { pathname } = new URL(route.request().url())
      if (pathname === `/r/local/api/sessions/${childThreadId}/open`) {
        return route.fulfill({
          json: {
            id: childThreadId,
            provider: 'codex',
            title: 'Codebase Researcher',
            cwd,
            status: 'idle',
            createdAt: Date.now(),
            updatedAt: Date.now(),
            needsAttention: false,
          },
        })
      }
      if (pathname === `/r/local/api/sessions/${childThreadId}`) {
        return route.fulfill({
          json: {
            session: {
              id: childThreadId,
              provider: 'codex',
              title: 'Codebase Researcher',
              cwd,
              status: 'idle',
              createdAt: Date.now(),
              updatedAt: Date.now(),
              needsAttention: false,
            },
            turns: [
              {
                id: 'sub-turn-1',
                status: 'completed',
                items: [
                  item('sub-u-1', 'user', 'Scan auth routes for rate limiting'),
                  item('sub-a-1', 'assistant', 'Verified rate limiting in auth.ts and guards.ts'),
                ],
              },
            ],
            hasMore: false,
          },
        })
      }
      return routeHttp(route, 'multi', fixture)
    })
    await context.routeWebSocket(/\/r\/[^/]+\/ws(?:\/terminal(?:\?.*)?)?$/, routeSocket)

    const page = await context.newPage()
    page.setDefaultTimeout(12_000)
    page.on('pageerror', (error) => faults.push(error.message))

    await page.goto(`${origin}/r/local/chat/${threadId}`)
    await page.getByPlaceholder('给代理下达任务…').waitFor()

    const localSocket = sockets.get('local')
    assert.ok(localSocket, 'expected local runner websocket to be connected')

    // Emit subagent, swarm, background task, and cron schedule items
    sendEvent(localSocket, { kind: 'turn.started', threadId, turnId: 'turn-aux-1' })
    sendEvent(localSocket, {
      kind: 'item.completed',
      threadId,
      turnId: 'turn-aux-1',
      item: {
        kind: 'tool',
        id: 'tool-sub-1',
        name: 'invoke_subagent',
        title: 'Codebase Researcher',
        status: 'done',
        input: {
          Role: 'Codebase Researcher',
          TypeName: 'research',
          Model: 'Gemini Helium',
          Prompt: 'Scan auth routes for rate limiting',
        },
        output: `{"conversationId":"${childThreadId}"}`,
      },
    })
    sendEvent(localSocket, {
      kind: 'item.completed',
      threadId,
      turnId: 'turn-aux-1',
      item: {
        kind: 'tool',
        id: 'tool-msg-1',
        name: 'send_message',
        title: 'send_message',
        status: 'done',
        input: { Recipient: childThreadId, Message: '请顺便核对 JWT 吊销逻辑' },
      },
    })
    sendEvent(localSocket, {
      kind: 'item.completed',
      threadId,
      turnId: 'turn-aux-1',
      item: {
        kind: 'tool',
        id: 'tool-swarm-title',
        name: 'swarm',
        title: 'swarm',
        status: 'done',
        input: { action: 'title', title: '支付网关重构' },
      },
    })
    sendEvent(localSocket, {
      kind: 'item.completed',
      threadId,
      turnId: 'turn-aux-1',
      item: {
        kind: 'tool',
        id: 'tool-swarm-add',
        name: 'swarm',
        title: 'swarm',
        status: 'done',
        input: { action: 'add', name: 'backend', model: 'Gemini Neon', workspace: 'share', brief: '重构订单签名' },
      },
    })
    sendEvent(localSocket, {
      kind: 'item.completed',
      threadId,
      turnId: 'turn-aux-1',
      item: {
        kind: 'tool',
        id: 'tool-task-1',
        name: 'manage_task',
        title: 'manage_task',
        status: 'done',
        input: { Action: 'status', TaskId: 'conv/task-build-99' },
        output: `Task id: conv/task-build-99\nStatus: RUNNING\nLog: ${filePath}`,
      },
    })
    sendEvent(localSocket, {
      kind: 'item.completed',
      threadId,
      turnId: 'turn-aux-1',
      item: {
        kind: 'tool',
        id: 'tool-sched-1',
        name: 'schedule',
        title: 'schedule',
        status: 'done',
        input: { CronExpression: '*/15 * * * *', Prompt: '定时检查构建机健康状态', IsDaemon: true },
      },
    })
    sendEvent(localSocket, { kind: 'turn.completed', threadId, turnId: 'turn-aux-1', status: 'completed' })

    // Open Inspector Auxiliary Pane
    await page.getByRole('button', { name: '右侧检查器', exact: true }).click()
    const inspector = page.getByRole('complementary', { name: '检查器' })
    await inspector.waitFor()

    // Switch to 代理 tab: verify Swarm + Subagents + Drill-Down
    await inspector.getByRole('tab', { name: /代理/ }).click()
    await inspector.getByText('支付网关重构').waitFor()
    await inspector.getByText('backend').first().waitFor()
    await inspector.getByText('重构订单签名').first().waitFor()

    // Drill down into Codebase Researcher subagent
    await inspector.getByRole('button', { name: /Codebase Researcher/ }).click()
    await inspector.getByText('Scan auth routes for rate limiting', { exact: true }).waitFor()
    await inspector.getByText('请顺便核对 JWT 吊销逻辑').waitFor()
    await inspector.getByText('Verified rate limiting in auth.ts and guards.ts').waitFor()

    // Open child subagent session in secondary split pane
    await inspector.getByRole('button', { name: '在分屏中打开子代理会话' }).click()
    await page.getByText('Verified rate limiting in auth.ts and guards.ts').nth(1).waitFor()

    // Return to subagent list
    await inspector.getByRole('button', { name: '返回子代理列表' }).click()
    await inspector.getByText('支付网关重构').waitFor()

    // Switch to 任务 tab: verify live background terminal + Kill + task log + cron schedule
    await inspector.getByRole('tab', { name: /任务/ }).click()
    await inspector.getByText('npm run dev -- --port 5173').waitFor()
    await inspector.getByText('PID 4242').waitFor()
    await inspector.getByText('64.0 MB').waitFor()

    // Terminate background terminal
    await inspector.getByRole('button', { name: '终止后台终端 proc-watch-1' }).click()
    await inspector.getByText('当前会话没有运行中的后台终端进程。').waitFor()
    assert.deepEqual(fixture.killedTerminals, ['proc-watch-1'])

    // Verify AGY background task & cron schedule + opening log file
    await inspector.getByText('task-build-99').waitFor()
    await inspector.getByText('*/15 * * * *').waitFor()
    await inspector.getByRole('button', { name: '打开任务日志' }).click()
    await page.getByRole('region', { name: 'same.txt · 本机' }).waitFor()

    console.log('Auxiliary pane (Subagents drill-down, Swarm, Background Terminals and Tasks) smoke passed.')
  } finally {
    await context.close()
  }
}
