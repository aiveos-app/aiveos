import assert from 'node:assert/strict'
import { faults, now, threadId } from './fixtures.mjs'
import { routeHttp, routeSocket } from './routes.mjs'

const DAY_MS = 86_400_000

export async function checkBotMcpSecurityUi(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 850 }, serviceWorkers: 'block' })
  const recorded = { targetBodies: [], rotateBodies: [], revokeBodies: [] }
  let rotateSeq = 0
  let bot = {
    id: 'bot_sec_smoke',
    name: '安全测试助理',
    description: '验证限时密钥与回环策略',
    enabled: true,
    externalMcpEnabled: false,
    hostMode: 'hub',
    hostRunnerId: 'local',
    mcpTokenPrefix: 'abm_disabled',
    createdAt: now - DAY_MS,
    updatedAt: now - 60_000,
    targets: [
      {
        grantId: 'grant_sec_1',
        targetRunnerId: 'local',
        targetRunnerName: '本机',
        scope: { sessions: [threadId] },
        actions: ['observe', 'read'],
        createdAt: now - DAY_MS,
        updatedAt: now - 60_000,
      },
    ],
  }

  try {
    await context.route(/\/(?:r\/[^/]+\/)?api\//, (route) => {
      const { pathname } = new URL(route.request().url())
      const method = route.request().method()
      if (pathname === '/api/bots' && method === 'GET') {
        return route.fulfill({ json: { hostMode: 'hub', mcpPath: '/api/bot-mcp', data: [bot] } })
      }
      if (pathname === '/api/bots/attention' && method === 'GET') {
        return route.fulfill({ json: { data: [] } })
      }
      if (pathname === `/api/bots/${bot.id}/chats` && method === 'GET') {
        return route.fulfill({ json: { data: [] } })
      }
      if (pathname === `/api/bots/${bot.id}/targets` && method === 'POST') {
        const body = route.request().postDataJSON()
        recorded.targetBodies.push(body)
        bot = {
          ...bot,
          targets: [
            {
              ...bot.targets[0],
              scope: body.scope,
              actions: body.actions,
              ...(body.expiresAt ? { expiresAt: body.expiresAt } : {}),
              updatedAt: Date.now(),
            },
          ],
        }
        return route.fulfill({ json: { target: bot.targets[0], bot } })
      }
      if (pathname === `/api/bots/${bot.id}/rotate-token` && method === 'POST') {
        const body = route.request().postDataJSON() ?? {}
        recorded.rotateBodies.push(body)
        rotateSeq++
        const ttlMs = body.ttlMs ?? 7 * DAY_MS
        const expiresAt = Date.now() + ttlMs
        const graceUntil = bot.externalMcpEnabled && body.graceMs ? Date.now() + body.graceMs : undefined
        const token = `abm_smoke_token_${rotateSeq}_${'a'.repeat(48)}`
        bot = {
          ...bot,
          externalMcpEnabled: true,
          mcpTokenPrefix: token.slice(0, 12),
          mcpTokenExpiresAt: expiresAt,
          ...(graceUntil ? { mcpTokenGraceUntil: graceUntil } : {}),
          mcpLastUsedAt: rotateSeq >= 2 ? Date.now() - 60_000 : undefined,
          mcpLastIp: rotateSeq >= 2 ? '198.51.100.42' : undefined,
        }
        return route.fulfill({
          json: {
            bot,
            mcpToken: token,
            mcpPath: '/api/bot-mcp',
            expiresAt,
            ...(graceUntil ? { graceUntil } : {}),
          },
        })
      }
      if (pathname === `/api/bots/${bot.id}/revoke-token` && method === 'POST') {
        const body = route.request().postDataJSON() ?? {}
        recorded.revokeBodies.push(body)
        bot = {
          ...bot,
          externalMcpEnabled: false,
          mcpTokenExpiresAt: undefined,
          mcpTokenGraceUntil: undefined,
        }
        return route.fulfill({ json: { bot, revokedSessions: body.revokeSessionTokens ? 1 : 0 } })
      }
      return routeHttp(route)
    })
    await context.routeWebSocket(/\/r\/[^/]+\/ws$/, routeSocket)

    const page = await context.newPage()
    page.setDefaultTimeout(8_000)
    page.on('pageerror', (error) => faults.push(error.message))
    await page.goto(`${origin}/workbench`)

    const nav = page.getByRole('navigation', { name: '工作区导航' })
    await nav.getByRole('button', { name: 'Bots', exact: true }).click()
    const sidebar = page.getByRole('complementary', { name: '工作区侧边栏' })
    await sidebar.getByText('安全测试助理', { exact: true }).waitFor()

    // 1. Open config dialog and set a 7-day grant TTL
    await sidebar.getByRole('button', { name: '配置 Bot 与权限', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByText('授权有效期：').waitFor()
    await dialog.getByRole('button', { name: '7 天', exact: true }).first().click()
    await dialog.getByRole('button', { name: '保存', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(recorded.targetBodies.length, 1)
    const targetExpiry = recorded.targetBodies[0].expiresAt
    assert.ok(
      typeof targetExpiry === 'number' &&
        targetExpiry > Date.now() + 6 * DAY_MS &&
        targetExpiry < Date.now() + 8 * DAY_MS,
      'expected 7-day target grant expiresAt',
    )

    // 2. Re-open config dialog, expand Advanced Settings, verify default loopback-only state
    await sidebar.getByRole('button', { name: '配置 Bot 与权限', exact: true }).click()
    await dialog.getByRole('button', { name: '高级设置' }).click()
    await dialog.getByText('已关闭（仅本机回环可用）', { exact: true }).waitFor()

    // 3. Pick 30-day external token TTL and generate timed external MCP token
    const externalCard = dialog.getByRole('region', { name: '外部 MCP 密钥', exact: true })
    await externalCard.getByRole('button', { name: '30 天', exact: true }).click()
    await externalCard.getByRole('button', { name: '生成限时外部密钥', exact: true }).click()
    await dialog.getByText(/已开启 · 剩余 30 天/).waitFor()
    await dialog.getByText(`abm_smoke_token_1_${'a'.repeat(48)}`, { exact: true }).waitFor()
    assert.deepEqual(recorded.rotateBodies[0], { ttlMs: 30 * DAY_MS, graceMs: 10 * 60_000 })

    // 4. Smooth rotate -> shows 10-min grace period notice & audit IP
    await dialog.getByRole('button', { name: '平滑刷新密钥（10分钟宽限）', exact: true }).click()
    await dialog.getByText(`abm_smoke_token_2_${'a'.repeat(48)}`, { exact: true }).waitFor()
    await dialog.getByText(/旧密钥保留 10 分钟宽限期/).waitFor()
    await dialog.getByText(/198\.51\.100\.42/).waitFor()

    // 5. Revoke external token -> returns to loopback-only & hides plaintext token
    await dialog.getByRole('button', { name: '立即吊销外部密钥', exact: true }).click()
    await dialog.getByText('已关闭（仅本机回环可用）', { exact: true }).waitFor()
    await dialog.getByText(`abm_smoke_token_2_${'a'.repeat(48)}`).waitFor({ state: 'hidden' })
    assert.deepEqual(recorded.revokeBodies[0], { revokeSessionTokens: false })

    // 6. Emergency revoke all -> sends revokeSessionTokens: true
    await dialog.getByRole('button', { name: '全部紧急吊销', exact: true }).click()
    await page.waitForTimeout(100)
    assert.deepEqual(recorded.revokeBodies[1], { revokeSessionTokens: true })

    console.log('Bot MCP security (grant TTL, loopback-only default, timed rotation, revocation) smoke passed.')
  } finally {
    await context.close()
  }
}
