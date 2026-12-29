// Uses the production Web and Hub builds. Both local and public-style hostnames resolve to the loopback-only test server.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import cookie from '@fastify/cookie'
import fastifyStatic from '@fastify/static'
import Fastify from 'fastify'
import { chromium } from 'playwright'
import { registerCommunityMemos } from '../apps/server/dist/memos/community.js'
import { routeHttp, routeSocket } from '../apps/web/scripts/smoke-workbench/routes.mjs'

const app = Fastify()
await app.register(cookie)
registerCommunityMemos(app, { authDisabled: true, secret: 'fixture', sessionVersion: 1, sessionTtlMs: 3600000 })
await app.register(fastifyStatic, { root: fileURLToPath(new URL('../apps/web/dist/', import.meta.url)) })
app.setNotFoundHandler((req, reply) =>
  req.url.startsWith('/api/') ? reply.code(404).send({ error: 'not_found' }) : reply.sendFile('index.html'),
)
await app.listen({ host: '127.0.0.1', port: 0 })
const { port } = app.server.address()
const executablePath = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find(existsSync)
const requests = []
const errors = []
let browser
const password = 'Browser-Fixture-2026'
const fromHttp = 'LAN encrypted fixture'
const fromLocal = 'WebCrypto encrypted fixture'
const fromPublic = 'Public HTTP encrypted fixture'

async function open(host, mobile = false) {
  const context = await browser.newContext({
    viewport: mobile ? { width: 390, height: 820 } : { width: 1440, height: 850 },
    hasTouch: mobile,
    isMobile: mobile,
    serviceWorkers: 'block',
  })
  await context.route(/\/(?:r\/[^/]+\/)?api\//, (route) =>
    new URL(route.request().url()).pathname.startsWith('/api/memos/') ? route.continue() : routeHttp(route),
  )
  await context.routeWebSocket(/\/r\/[^/]+\/ws(?:\/terminal(?:\?.*)?)?$/, routeSocket)
  const page = await context.newPage()
  page.setDefaultTimeout(12000)
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (req) => {
    if (req.url().includes('/api/memos')) requests.push(req.url() + (req.postData() ?? ''))
  })
  page.on('response', (res) => {
    if (res.url().includes('/api/memos') && !res.ok()) errors.push(`${res.status()} ${res.url()}`)
  })
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const field = (name) => page.getByLabel(name, { exact: true }).first()
  await page.goto(`http://${host}:${port}${mobile ? '/r/local/' : '/workbench'}`)
  await button('备忘录').click()
  const waitForWrite = () => page.waitForResponse((res) => res.url().endsWith('/api/memos/sealed/write') && res.ok())
  return {
    page,
    button,
    field,
    async accept() {
      await page.getByText('当前连接使用 HTTP', { exact: true }).first().waitFor()
      assert.equal(await page.locator('input[aria-label*="备忘录口令"]').count(), 0)
      await button('我已了解风险，继续').click()
    },
    async unlock() {
      await field('备忘录口令').fill(password)
      await button('解锁备忘录').click()
    },
    async create(title) {
      await Promise.all([waitForWrite(), page.getByTitle('新建备忘录', { exact: true }).click()])
      await Promise.all([waitForWrite(), field('备忘录标题').fill(title)])
    },
    async expectTitle(title) {
      await field('备忘录列表').getByText(title, { exact: true }).first().waitFor()
    },
  }
}
try {
  browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--host-resolver-rules=MAP hub.local 127.0.0.1, MAP memos.example.test 127.0.0.1', '--no-proxy-server'],
  })
  const lan = await open('hub.local')
  assert.equal(await lan.page.evaluate(() => window.isSecureContext || Boolean(crypto.subtle)), false)
  await lan.accept()
  await lan.field('设置备忘录口令').fill(password)
  await lan.field('确认备忘录口令').fill(password)
  await lan.button('开启保护并进入备忘录').click()
  await lan.page.getByRole('checkbox', { name: /我已下载或保存好恢复密钥/ }).check()
  await lan.button('完成并进入备忘录').click()
  await lan.create(fromHttp)
  const remote = await open('memos.example.test')
  const loadedCompat = (page) =>
    page.evaluate(() => performance.getEntriesByType('resource').some((entry) => entry.name.includes('memoHttpCipher')))
  assert.equal(await remote.page.evaluate(() => window.isSecureContext || Boolean(crypto.subtle)), false)
  await remote.accept()
  assert.equal(await loadedCompat(remote.page), false)
  await remote.unlock()
  await remote.expectTitle(fromHttp)
  assert.equal(await loadedCompat(remote.page), true)
  await remote.create(fromPublic)
  await remote.button('锁定备忘录保险库').click()
  await remote.accept()
  const local = await open('127.0.0.1')
  assert.equal(await local.page.evaluate(() => window.isSecureContext && Boolean(crypto.subtle)), true)
  await local.unlock()
  await local.expectTitle(fromHttp)
  await local.expectTitle(fromPublic)
  await local.create(fromLocal)
  await remote.unlock()
  await remote.expectTitle(fromLocal)
  await lan.button('锁定备忘录保险库').click()
  await lan.accept()
  await lan.unlock()
  await lan.expectTitle(fromLocal)
  await lan.expectTitle(fromPublic)
  const mobile = await open('hub.local', true)
  await mobile.accept()
  await mobile.unlock()
  await mobile.page.getByText(fromLocal, { exact: true }).first().waitFor()
  await mobile.page.getByText(fromHttp, { exact: true }).first().waitFor()
  await mobile.button('锁定备忘录保险库').click()
  await mobile.page.getByText(fromHttp, { exact: true }).first().waitFor({ state: 'hidden' })
  await local.expectTitle(fromHttp)
  assert.equal(await loadedCompat(local.page), false)
  assert.equal(
    requests.some((req) => [password, fromHttp, fromLocal, fromPublic, 'AIVE-'].some((secret) => req.includes(secret))),
    false,
  )
  assert.deepEqual(errors, [])
  console.log(
    'Public and LAN HTTP share ciphertext with Web Crypto on desktop and mobile. Re-lock requires a fresh warning.',
  )
} catch (error) {
  console.error(errors)
  for (const context of browser?.contexts() ?? [])
    for (const page of context.pages())
      console.error(page.url(), await page.locator('[role="alert"]').allTextContents())
  throw error
} finally {
  await browser?.close()
  await app.close()
}
