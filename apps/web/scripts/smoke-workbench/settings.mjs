import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { faults, threadId } from './fixtures.mjs'
import { routeHttp, routeSocket } from './routes.mjs'
import { createCodexLoginMock, verifyCodexNativeLoginUI } from './settings-codex-login.mjs'

export async function checkSettings(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 850 }, serviceWorkers: 'block' })
  const fixture = { buildHealth: 500, removedBuild: false, requests: [] }
  const modelRequests = []
  const codexGlobal = '/r/build/api/codex/global'
  const mcp = { revision: '1', servers: [] }
  const plugin = {
    id: 'fixtures@tests',
    name: '测试插件',
    marketplace: 'tests',
    enabled: false,
    installed: false,
    available: true,
  }
  const hooks = { enabled: false, revision: '1', file: null, inline: '{}', hooks: [], warnings: [] }
  const claudeProjects = ['/repo/main', '/repo/alternate']
  const disabledClaudeProjects = new Set()
  const opencodeGlobal = '/r/build/api/opencode/global'
  const opencodeSources = ['/home/runner/.config/opencode/opencode.json', '/home/runner/settings.jsonc']
  const opencodeMcp = []
  const agyGlobal = '/r/build/api/antigravity/global'
  const agyPlugins = []
  const agyLogin = '/r/build/api/agents/antigravity/native-login'
  const agyAuthUrl = 'https://accounts.google.com/o/oauth2/auth?state=browser-fixture'
  let agyPending = null
  let agyAccount = null
  const codexLogin = createCodexLoginMock()
  try {
    await context.route(/\/(?:r\/[^/]+\/)?api\//, (route) => {
      const { pathname, searchParams } = new URL(route.request().url())
      const method = route.request().method()
      if (pathname === '/r/local/api/providers/codex/models') {
        modelRequests.push(searchParams.get('refresh'))
        if (modelRequests.length === 2)
          return route.fulfill({ json: { data: [{ id: 'codex-mock', displayName: 'Updated', efforts: ['high'] }] } })
        if (modelRequests.length > 2) return route.fulfill({ status: 503, json: { error: 'offline' } })
      }
      if (pathname === '/r/build/api/providers') {
        return route.fulfill({
          json: {
            default: 'codex',
            data: [
              { id: 'codex', available: true },
              { id: 'claude', displayName: 'Claude Code', available: true },
              { id: 'opencode', displayName: 'OpenCode', available: true },
              { id: 'antigravity', displayName: 'Antigravity', available: true },
            ],
          },
        })
      }
      if (pathname === `${opencodeGlobal}/mcp`) {
        const source = new URL(route.request().url()).searchParams.get('source') ?? opencodeSources[1]
        if (method === 'GET') {
          return route.fulfill({
            json: {
              revision: source,
              source,
              sources: opencodeSources,
              servers: opencodeMcp.filter((server) => server.source === source),
            },
          })
        }
        const change = route.request().postDataJSON()
        assert.equal(change.source, opencodeSources[0])
        assert.equal(change.revision, change.source)
        assert.deepEqual(JSON.parse(change.text), { type: 'remote', url: 'https://mcp.example.test/api' })
        opencodeMcp.push({ name: change.name, source: change.source, transport: 'http', enabled: true, editable: true })
        return route.fulfill({ json: { ok: true } })
      }
      if (pathname === `${agyGlobal}/plugins`) {
        if (method === 'GET') return route.fulfill({ json: { plugins: agyPlugins, loadErrors: 0 } })
        assert.deepEqual(route.request().postDataJSON(), { action: 'installFromSource', source: 'fixture-plugin' })
        agyPlugins.push({
          id: 'fixture-plugin',
          name: 'Fixture Plugin',
          installed: true,
          enabled: true,
          available: true,
          marketplace: 'antigravity-plugins-official',
        })
        return route.fulfill({ json: { ok: true } })
      }
      if (pathname === '/r/build/api/claude/global/mcp') {
        if (method === 'GET') {
          const project = new URL(route.request().url()).searchParams.get('project') ?? claudeProjects[0]
          return route.fulfill({
            json: {
              project,
              projects: claudeProjects,
              revision: 'claude-mcp',
              servers: [
                {
                  name: 'claude-fixture',
                  transport: 'http',
                  enabled: !disabledClaudeProjects.has(project),
                  editable: true,
                },
              ],
            },
          })
        }
        const change = route.request().postDataJSON()
        assert.deepEqual(change, {
          name: 'claude-fixture',
          action: 'toggle',
          revision: 'claude-mcp',
          enabled: false,
          project: claudeProjects[1],
        })
        disabledClaudeProjects.add(change.project)
        return route.fulfill({ json: { ok: true } })
      }
      if (pathname === `${codexGlobal}/mcp`) {
        if (method === 'GET') return route.fulfill({ json: mcp })
        const change = route.request().postDataJSON()
        assert.equal(change.revision, '1')
        assert.equal(change.action, 'save')
        assert.deepEqual(JSON.parse(change.text), { url: 'https://mcp.example.test/api' })
        mcp.servers.push({ name: change.name, transport: 'http', enabled: true, editable: true })
        return route.fulfill({ json: { ok: true } })
      }
      if (pathname === `${codexGlobal}/mcp-status`)
        return route.fulfill({ json: { auth: 'unsupported', connected: true, tools: ['find_fixture'] } })
      if (pathname === `${codexGlobal}/plugins`) {
        if (method === 'GET') return route.fulfill({ json: { plugins: [plugin], loadErrors: 0 } })
        assert.deepEqual(route.request().postDataJSON(), { action: 'install', id: plugin.id })
        plugin.installed = true
        plugin.enabled = true
        return route.fulfill({ json: { ok: true } })
      }
      if (pathname === `${codexGlobal}/hooks`) {
        if (method === 'GET') return route.fulfill({ json: hooks })
        assert.deepEqual(route.request().postDataJSON(), { action: 'toggle', revision: '1', enabled: true })
        hooks.enabled = true
        return route.fulfill({ json: { ok: true } })
      }
      if (pathname.endsWith('/api/agent-profiles')) {
        return route.fulfill({
          json: {
            data: { codex: [], antigravity: [] },
            active: { codex: null, antigravity: null },
            native: {
              codex: { id: 'native', name: '执行机现有配置', active: true },
              antigravity: { id: 'native', name: '执行机现有配置', active: true },
            },
          },
        })
      }
      const codexHandled = codexLogin.handle(pathname, route)
      if (codexHandled) return codexHandled
      if (pathname === agyLogin) {
        return route.fulfill({
          json: { available: true, authenticated: Boolean(agyAccount), account: agyAccount, pending: agyPending },
        })
      }
      if (pathname === `${agyLogin}/start`) {
        agyPending = { loginId: 'agy-browser-fixture', authUrl: agyAuthUrl, expiresAt: Date.now() + 300_000 }
        return route.fulfill({ json: agyPending })
      }
      if (pathname === `${agyLogin}/cancel`) {
        assert.deepEqual(route.request().postDataJSON(), { loginId: agyPending.loginId })
        agyPending = null
        return route.fulfill({ status: 204 })
      }
      if (pathname === `${agyLogin}/submit`) {
        assert.deepEqual(route.request().postDataJSON(), { loginId: agyPending.loginId, code: '4/fixture-code' })
        agyPending = null
        agyAccount = 'agy-fixture@example.test'
        return route.fulfill({ json: { available: true, authenticated: true, account: agyAccount, pending: null } })
      }
      if (pathname.endsWith('/api/codex/global')) {
        return route.fulfill({ json: { codexHome: '', entries: [], warnings: [], memoryEnabled: null } })
      }
      if (/\/api\/agents\/(?:codex|antigravity)\/network-proxy$/.test(pathname)) {
        return route.fulfill({ json: { supported: true, managed: true, url: '', noProxy: '' } })
      }
      return routeHttp(route, 'multi', fixture)
    })
    await context.routeWebSocket(/\/r\/[^/]+\/ws$/, routeSocket)
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)
    page.on('pageerror', (error) => faults.push(error.message))
    await page.goto(`${origin}/workbench?runner=local&thread=${threadId}`)
    const localPane = page.getByRole('region', { name: '会话 · 本机 · 本机', exact: true })
    await localPane.locator('textarea').fill('设置前草稿')
    await localPane.getByRole('button', { name: /^选择模型 · .* · Codex mock$/ }).waitFor()

    const openSettings = page
      .getByRole('navigation', { name: '工作区导航' })
      .getByRole('button', { name: '设置', exact: true })
    const settingsCategory = (name) =>
      page.getByRole('tablist', { name: '设置分类' }).getByRole('tab', { name, exact: true })
    const target = page.getByRole('combobox', { name: '设置执行机' })
    const system = settingsCategory('系统')
    const retry = page.getByRole('button', { name: '重试读取系统信息' })
    async function switchTarget(name) {
      await target.click()
      await page.getByRole('option', { name: new RegExp(`^${name}`) }).click()
    }
    async function expectVersion(name) {
      await page.getByRole('button', { name: '版本信息详情' }).click()
      const details = page.getByRole('dialog', { name: '版本信息' })
      await details.getByText(`fixture-${name}`, { exact: true }).first().waitFor()
      await page.keyboard.press('Escape')
      await details.waitFor({ state: 'hidden' })
    }
    async function expectAgentRunner(name, checkExtensions = false) {
      await settingsCategory('代理').click()
      await page.getByRole('button', { name: 'codex详情', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: `codex | ${name}`, exact: true })
      if (name === '本机') {
        const refresh = dialog.getByRole('button', { name: '拉取模型', exact: true })
        await refresh.click()
        await dialog.getByRole('status').filter({ hasText: '已更新 1 个模型' }).waitFor()
        await refresh.click()
        await dialog.getByRole('alert').filter({ hasText: '继续使用缓存' }).waitFor()
      }
      if (checkExtensions) {
        await dialog.getByRole('button', { name: /^MCP 服务/ }).click()
        const mcpSheet = page.getByRole('dialog', { name: 'MCP 服务', exact: true })
        await mcpSheet.getByRole('button', { name: '添加 HTTP', exact: true }).click()
        await mcpSheet.getByRole('textbox', { name: '服务名称', exact: true }).fill('fixture-mcp')
        await mcpSheet
          .getByRole('textbox', { name: '服务配置 JSON', exact: true })
          .fill('{"url":"https://mcp.example.test/api"}')
        await mcpSheet.getByRole('button', { name: '保存', exact: true }).click()
        await mcpSheet.getByRole('heading', { name: 'fixture-mcp', exact: true }).waitFor()
        await mcpSheet.getByRole('button', { name: '检查连接', exact: true }).click()
        await mcpSheet.getByText('find_fixture', { exact: true }).waitFor()
        await mcpSheet.getByRole('button', { name: '关闭', exact: true }).click()

        await dialog.getByRole('button', { name: /^插件/ }).click()
        const pluginsSheet = page.getByRole('dialog', { name: '插件', exact: true })
        await pluginsSheet.getByRole('button', { name: '插件目录', exact: true }).click()
        await pluginsSheet.getByRole('button', { name: '安装', exact: true }).click()
        await pluginsSheet.getByText('已启用', { exact: true }).waitFor()
        await pluginsSheet.getByRole('button', { name: '关闭', exact: true }).click()

        await verifyCodexNativeLoginUI(page, dialog)
        await dialog.getByRole('button', { name: /^Hooks/ }).click()
        const hooksSheet = page.getByRole('dialog', { name: 'Hooks', exact: true })
        await hooksSheet.getByRole('button', { name: '启用 Hooks', exact: true }).click()
        await hooksSheet.getByRole('button', { name: '停用 Hooks', exact: true }).waitFor()
        await hooksSheet.getByRole('button', { name: '关闭', exact: true }).click()
      }
      await dialog.getByRole('button', { name: '关闭', exact: true }).click()
      await dialog.waitFor({ state: 'hidden' })
    }

    await openSettings.click()
    await expectAgentRunner('本机')
    await system.click()
    await expectVersion('local')
    await page.waitForURL(`${origin}/settings?runner=local`)
    const workbenchTabs = page.getByRole('tablist', { name: '文件标签', exact: true })
    await workbenchTabs.getByRole('tab', { name: /会话 · 本机/ }).click()
    await localPane.locator('textarea').waitFor()
    const updatedPicker = localPane.getByRole('button', { name: /^选择模型 · .* · Updated$/ })
    assert.match(await updatedPicker.getAttribute('title'), /思考强度 高/)
    assert.deepEqual(modelRequests, [null, '1', '1'])
    assert.equal(await localPane.locator('textarea').inputValue(), '设置前草稿')
    await localPane.getByRole('tab', { name: /^设置/ }).click()
    await system.waitFor()
    assert.equal(await system.getAttribute('aria-selected'), 'true')
    assert.equal(await target.textContent(), '本机')
    await target.click()
    const targetOption = page.getByRole('option', { name: /^构建机/ })
    await targetOption.getByText(/^(?:<1|\d+) ms$/).waitFor()
    assert.equal(await targetOption.getByText('自建 Hub', { exact: true }).count(), 0)
    await page.keyboard.press('Escape')
    await switchTarget('构建机')
    await page.waitForURL(`${origin}/settings?runner=build`)
    assert.equal(await system.getAttribute('aria-selected'), 'true')
    await page.getByText('无法读取版本信息', { exact: true }).waitFor()
    async function retryBuildHealth(status) {
      fixture.buildHealth = status
      await Promise.all([
        page.waitForResponse(
          (response) => new URL(response.url()).pathname === '/r/build/api/health' && response.status() === status,
        ),
        retry.click(),
      ])
    }
    await retryBuildHealth(503)
    await page.getByText('当前执行机离线', { exact: true }).waitFor()
    await retryBuildHealth(200)
    await expectVersion('build')
    const buildHealthRequests = fixture.requests.filter((request) => request === 'GET /r/build/api/health').length

    await expectAgentRunner('构建机', true)
    await page.getByRole('button', { name: 'Claude Code详情', exact: true }).click()
    const claudeDialog = page.getByRole('dialog', { name: 'Claude Code | 构建机', exact: true })
    await claudeDialog.getByRole('button', { name: /^MCP 服务/ }).click()
    const claudeMcpSheet = page.getByRole('dialog', { name: 'MCP 服务', exact: true })
    const projectPicker = claudeMcpSheet.getByRole('combobox', { name: '项目', exact: true })
    await projectPicker.selectOption(claudeProjects[1])
    await claudeMcpSheet.getByRole('button', { name: '停用', exact: true }).click()
    await claudeMcpSheet.getByRole('button', { name: '启用', exact: true }).waitFor()
    await projectPicker.selectOption(claudeProjects[0])
    await claudeMcpSheet.getByRole('button', { name: '停用', exact: true }).waitFor()
    await claudeMcpSheet.getByRole('button', { name: '关闭', exact: true }).click()
    await claudeDialog.getByRole('button', { name: '关闭', exact: true }).click()

    await page.getByRole('button', { name: 'OpenCode详情', exact: true }).click()
    const opencodeDialog = page.getByRole('dialog', { name: 'OpenCode | 构建机', exact: true })
    await opencodeDialog.getByRole('button', { name: /^MCP 服务/ }).click()
    const opencodeMcpSheet = page.getByRole('dialog', { name: 'MCP 服务', exact: true })
    await opencodeMcpSheet.getByRole('combobox', { name: '配置文件' }).selectOption(opencodeSources[0])
    await opencodeMcpSheet.getByRole('button', { name: '添加 HTTP', exact: true }).click()
    await opencodeMcpSheet.getByRole('textbox', { name: '服务名称', exact: true }).fill('opencode-fixture')
    const opencodeEditor = opencodeMcpSheet.getByRole('textbox', { name: '服务配置 JSON', exact: true })
    assert.equal(JSON.parse(await opencodeEditor.inputValue()).type, 'remote')
    await opencodeEditor.fill('{"type":"remote","url":"https://mcp.example.test/api"}')
    await opencodeMcpSheet.getByRole('button', { name: '保存', exact: true }).click()
    await opencodeMcpSheet.getByRole('heading', { name: 'opencode-fixture', exact: true }).waitFor()
    await opencodeMcpSheet.getByRole('button', { name: '关闭', exact: true }).click()
    await opencodeDialog.getByRole('button', { name: '关闭', exact: true }).click()

    await page.getByRole('button', { name: 'Antigravity详情', exact: true }).click()
    const agyDialog = page.getByRole('dialog', { name: 'Antigravity | 构建机', exact: true })
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
    const loginButton = agyDialog.getByRole('button', { name: 'Google 登录', exact: true })
    const loginSheet = page.getByRole('dialog', { name: '沿用执行机配置', exact: true })
    const openLogin = async () => {
      await loginButton.click()
      await loginSheet.getByRole('button', { name: '获取授权链接', exact: true }).click()
      await loginSheet.getByRole('link', { name: '打开授权页', exact: true }).waitFor()
    }
    await openLogin()
    const cancelled = page.waitForResponse((response) => new URL(response.url()).pathname === `${agyLogin}/cancel`)
    await loginSheet.getByRole('button', { name: '关闭', exact: true }).click()
    assert.equal((await cancelled).status(), 204)
    await loginSheet.waitFor({ state: 'hidden' })
    await openLogin()
    await loginSheet.getByRole('button', { name: '复制授权链接', exact: true }).click()
    await loginSheet.getByRole('button', { name: '已复制', exact: true }).waitFor()
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), agyAuthUrl)
    await loginSheet.getByRole('textbox', { name: /粘贴授权码/ }).fill(' 4/fixture-code ')
    await loginSheet.getByRole('button', { name: '完成登录', exact: true }).click()
    await loginSheet.getByText('agy-fixture@example.test', { exact: true }).waitFor()
    await loginSheet.getByRole('button', { name: '关闭', exact: true }).click()
    await agyDialog.getByRole('button', { name: /^插件/ }).click()
    const agyPluginSheet = page.getByRole('dialog', { name: '插件', exact: true })
    await agyPluginSheet.getByRole('button', { name: '安装插件', exact: true }).click()
    await agyPluginSheet.getByRole('textbox', { name: '插件来源', exact: true }).fill('fixture-plugin')
    await agyPluginSheet.getByRole('button', { name: '安装', exact: true }).click()
    await agyPluginSheet.getByRole('heading', { name: 'Fixture Plugin', exact: true }).waitFor()
    await agyPluginSheet.getByRole('button', { name: '关闭', exact: true }).click()
    await agyDialog.getByRole('button', { name: '关闭', exact: true }).click()

    await settingsCategory('更新').click()
    await page.getByRole('tabpanel', { name: '更新' }).getByRole('button', { name: 'Hub详情' }).waitFor()
    assert.ok(fixture.requests.includes('GET /r/build/api/system/update'))
    assert.ok(fixture.requests.includes('GET /api/system/update'))

    const management = settingsCategory('执行机器')
    await management.click()
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
    await page.getByRole('button', { name: '添加执行机', exact: true }).click()
    const addRunner = page.getByRole('dialog', { name: '添加执行机', exact: true })
    await addRunner.getByRole('textbox').fill('安装测试执行机')
    await addRunner.getByRole('button', { name: '添加并生成安装命令' }).click()
    const install = page.getByRole('dialog', { name: '执行机已添加 · 安装测试执行机', exact: true })
    const command = install.getByRole('textbox', { name: '安装命令', exact: true })
    assert.match(await command.inputValue(), /runner-install\.ps1/)
    await install.getByRole('textbox', { name: 'Hub 地址' }).fill('invalid')
    assert.ok(await install.getByRole('button', { name: '复制安装命令' }).isDisabled())
    await install.getByRole('textbox', { name: 'Hub 地址' }).fill('https://hub.example.com:8443/')
    await install.getByRole('button', { name: 'Linux / macOS' }).click()
    const shellInstall = await command.inputValue()
    assert.match(shellInstall, /runner-install\.sh/)
    assert.ok(shellInstall.includes(`install-fixture:${'x'.repeat(48)}`))
    assert.ok(shellInstall.includes('--hub-url=https://hub.example.com:8443'))
    assert.ok(shellInstall.includes('--runner-token-file='))
    await install.getByRole('button', { name: '复制安装命令' }).click()
    await install.getByRole('button', { name: '已复制' }).waitFor()
    assert.equal((await page.evaluate(() => navigator.clipboard.readText())).replaceAll('\r\n', '\n'), shellInstall)
    const download = page.waitForEvent('download')
    await install.getByRole('button', { name: '下载脚本' }).click()
    const file = await download
    assert.equal(file.suggestedFilename(), 'aiveos-install-fixture-install.sh')
    assert.equal(readFileSync(await file.path(), 'utf8'), `#!/bin/sh\n${shellInstall}\n`)
    await install.getByRole('button', { name: '关闭' }).click()
    await page.getByRole('button', { name: '构建机 的操作', exact: true }).click()
    await page.getByRole('button', { name: '删除执行机', exact: true }).click()
    await page.getByRole('button', { name: '确认删除', exact: true }).click()
    await page.getByRole('button', { name: '构建机 的操作', exact: true }).waitFor({ state: 'hidden' })
    assert.equal(await management.getAttribute('aria-selected'), 'true')
    await page.waitForURL(`${origin}/settings?runner=local`)
    assert.ok(fixture.requests.includes('DELETE /api/runners/build'))
    await system.click()
    await expectVersion('local')
    assert.equal(
      fixture.requests.filter((request) => request === 'GET /r/build/api/health').length,
      buildHealthRequests,
    )

    await page.getByRole('button', { name: '关闭 设置', exact: true }).click()
    await localPane.locator('textarea').waitFor()
    assert.equal(await localPane.locator('textarea').inputValue(), '设置前草稿')
    await openSettings.click()
    await system.waitFor()
    assert.equal(await system.getAttribute('aria-selected'), 'true')
    await workbenchTabs.getByRole('tab', { name: /会话 · 本机/ }).click()
    await localPane.locator('textarea').waitFor()
    await page.goto(`${origin}/settings?runner=local&section=security`)
    const security = settingsCategory('安全')
    await security.waitFor()
    assert.equal(await security.getAttribute('aria-selected'), 'true')
    assert.equal(new URL(page.url()).searchParams.get('section'), 'security')
    await system.click()
    await page.waitForURL(`${origin}/settings?runner=local`)
    await security.click()
    await page.getByRole('button', { name: '登出所有设备', exact: true }).click()
    await page.getByRole('button', { name: '确认登出所有设备', exact: true }).click()
    await page.locator('#login-pin').waitFor()
    assert.ok(fixture.requests.includes('POST /api/auth/logout-all'))
  } finally {
    await context.close()
  }
}
