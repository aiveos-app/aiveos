import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, loadConfigFromFile } from 'vite'
import { chromium } from 'playwright'
import { PNG } from 'pngjs'
import gifenc from 'gifenc'
import { BUILD_ROOT, INTRO, NOW, PROMPT, ROOT, THREAD } from './fixtures.mjs'
import { startMock } from './mock.mjs'
import { galleryLayout, workflowLayout } from './layout.mjs'

const { GIFEncoder, quantize, applyPalette } = gifenc
const repo = fileURLToPath(new URL('../../', import.meta.url))
const output = path.join(repo, 'docs/media')
const serve = process.argv.includes('--serve')
if (process.argv.slice(2).some((arg) => arg !== '--serve')) {
  throw new Error('Usage: npm run docs:media OR npm run docs:demo')
}
const port = Number(process.env.AIVEOS_DEMO_PORT ?? 0)
assert(Number.isInteger(port) && port >= 0 && port <= 65535, 'AIVEOS_DEMO_PORT must be 0..65535')

const desktop = { width: 1440, height: 840 }
const mobile = { width: 390, height: 760 }
const motion = { width: 1200, height: 760 }
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')

async function openDemoPage(browser, mock, viewport, mobileDevice, faults) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 1,
    isMobile: mobileDevice,
    hasTouch: mobileDevice,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    colorScheme: 'dark',
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  })
  await context.route('**/*', (route) => {
    if (new URL(route.request().url()).origin === mock.origin) return route.continue()
    faults.push('Unexpected external request')
    return route.abort()
  })
  await context.routeWebSocket('**/*', (route) => {
    if (new URL(route.url()).host === new URL(mock.origin).host) route.connectToServer()
    else {
      faults.push('Unexpected external WebSocket')
      route.close()
    }
  })
  const page = await context.newPage()
  page.setDefaultTimeout(12_000)
  page.on('pageerror', (error) => faults.push(error.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') faults.push(msg.text())
  })
  await page.clock.setFixedTime(NOW)
  return page
}

async function record(browser, mock, staging) {
  const faults = []
  const pc = await openDemoPage(browser, mock, desktop, false, faults)
  const phone = await openDemoPage(browser, mock, mobile, true, faults)
  const layout = await browser.newPage({ viewport: motion, offline: true, serviceWorkers: 'block' })
  const gif = GIFEncoder()
  const artifacts = []
  const timeline = []
  async function save(name, bytes, dimensions = {}) {
    await writeFile(path.join(staging, name), bytes)
    artifacts.push({ file: name, bytes: bytes.length, sha256: hash(bytes), ...dimensions })
  }

  function audit() {
    assert.deepEqual(mock.faults, [], 'Unexpected API access')
    assert.deepEqual(faults, [], 'Browser errors or external requests')
  }

  async function screenshot(page) {
    await page.evaluate(() => document.fonts.ready)
    const text = await page.locator('body').innerText()
    assert(
      !/(?:[A-Za-z]:[\\/]|\/Users\/|\/home\/|Administrator|\b(?:192\.168\.|127\.0\.0\.1|10\.\d+\.\d+\.\d+))/i.test(
        text,
      ),
      'Non-demo machine information in visible UI',
    )
    audit()
    await page.mouse.move(0, 0)
    return page.screenshot({ animations: 'disabled', caret: 'hide' })
  }

  async function frame(page, { title, note, delayMs, still, poster }) {
    const png = await screenshot(page)
    const isMobile = page === phone
    if (still) await save(still, png, isMobile ? mobile : desktop)
    await layout.setContent(
      workflowLayout(`data:image/png;base64,${png.toString('base64')}`, { title, note, isMobile }),
    )
    await layout.evaluate(() => document.fonts.ready)
    const image = await layout.screenshot()
    const rgba = PNG.sync.read(image)
    const palette = quantize(rgba.data, 256)
    gif.writeFrame(applyPalette(rgba.data, palette), rgba.width, rgba.height, { palette, delay: delayMs, repeat: 0 })
    if (poster) await save('workflow-poster.png', image, motion)
    timeline.push({ title, delayMs })
    console.log(`Captured ${title}`)
  }

  await pc.goto(`${mock.origin}/workbench?runner=demo-studio&thread=${THREAD}`)
  const sidebar = pc.getByRole('complementary', { name: '工作区侧边栏' })
  const panes = pc.locator('.workbench-panes')
  const local = panes.getByRole('region', { name: '修复购物车总价 · 工作站', exact: true })
  const buildPane = panes.getByRole('region', { name: '排查构建告警 · 构建机', exact: true })
  const composer = local.getByRole('textbox').last()
  await composer.waitFor()
  await pc.getByRole('button', { name: '右侧检查器', exact: true }).click()
  const buildSession = sidebar.getByRole('button', { name: '分屏打开 排查构建告警', exact: true })
  await buildSession.click()
  await buildPane.getByText(/我在对照本次和上次构建的日志/).waitFor()
  await composer.fill(PROMPT)
  await frame(pc, {
    title: '在桌面并行跟进两台执行机',
    note: '工作站修复购物车，构建机排查构建告警。',
    delayMs: 2400,
  })
  await local.getByRole('button', { name: '发送', exact: true }).click()
  await local.getByPlaceholder('追加指令…', { exact: true }).waitFor()
  assert.equal(mock.phase, 'working')
  const firstDelta = '问题已定位：空购物车没有初始金额。'
  mock.delta(firstDelta)
  await local.getByText(firstDelta, { exact: true }).waitFor()
  await frame(pc, {
    title: '在桌面并行跟进两台执行机',
    note: '工作站修复购物车，构建机排查构建告警。',
    delayMs: 1300,
  })
  mock.delta(INTRO.slice(firstDelta.length))
  await local.getByText(INTRO, { exact: true }).waitFor()
  mock.approve()
  await local.getByText('运行购物车测试', { exact: true }).first().waitFor()
  const inspector = pc.getByRole('complementary', { name: '检查器' })
  await inspector.getByRole('button', { name: /修复购物车总价.*修复已完成/ }).waitFor()
  await frame(pc, {
    title: '检查器提醒这项任务在等审批',
    note: '构建机上的任务继续运行。',
    delayMs: 2500,
    poster: true,
  })

  await phone.goto(`${mock.origin}/r/demo-studio/chat/${THREAD}`)
  await phone.getByRole('heading', { name: '运行购物车测试', exact: true }).waitFor()
  await frame(phone, {
    title: '在手机上打开同一会话',
    note: '核对测试命令和工作目录，允许在工作站执行一次。',
    delayMs: 3200,
    still: 'approval.png',
  })
  await phone.getByRole('button', { name: /仅允许这一次|允许.*执行这一次/ }).click()
  await phone.getByText('已修复空购物车总价。', { exact: true }).waitFor()
  await frame(phone, {
    title: '同一会话收到测试结果',
    note: '购物车修复完成，三项测试通过。',
    delayMs: 2000,
  })

  await local.getByText('已修复空购物车总价。', { exact: true }).waitFor()
  assert.equal(mock.phase, 'done')
  await local.getByPlaceholder('给代理下达任务…', { exact: true }).click()
  await inspector.getByRole('button', { name: '分屏查看工作区改动' }).click()
  const diff = panes.getByRole('region', { name: '文件改动', exact: true })
  await diff.getByText('src/cart.ts', { exact: true }).waitFor()
  await diff.getByText(/\+\s+0,/).waitFor()
  const divider = panes.getByRole('separator', { name: '调整分屏比例' })
  await divider.press('ArrowRight')
  await divider.press('ArrowRight')
  await divider.press('ArrowRight')
  await pc.getByRole('navigation', { name: '工作区导航' }).getByRole('button', { name: '会话', exact: true }).click()
  await frame(pc, {
    title: '回到桌面分屏审查改动',
    note: '在会话旁查看源代码改动，检查器仍显示构建机状态。',
    delayMs: 3400,
    still: 'overview.png',
  })

  await local.getByRole('link', { name: '预览空购物车', exact: true }).click()
  const preview = panes.getByRole('img', { name: 'empty-cart.webp' })
  await preview.waitFor()
  await preview.evaluate((img) => img.decode())
  await pc.getByRole('button', { name: '终端抽屉', exact: true }).click()
  const terminal = pc.getByRole('region', { name: '终端面板' })
  await terminal.getByRole('button', { name: '跟随分屏' }).waitFor()
  await pc.waitForFunction(() => document.querySelector('.xterm-rows')?.textContent?.includes('3 passed'))
  await frame(pc, {
    title: '预览产物并核对终端结果',
    note: '预览空购物车截图，终端显示同一执行机上的测试输出。',
    delayMs: 3800,
    still: 'terminal.png',
  })

  gif.finish()
  await save('workflow.gif', Buffer.from(gif.bytes()), motion)
  await save('index.html', Buffer.from(galleryLayout()))
  const fixtures = await Promise.all(
    ['fixtures.mjs', 'empty-cart.webp'].map((file) => readFile(new URL(file, import.meta.url))),
  )
  const manifest = {
    fixedTime: new Date(NOW).toISOString(),
    fixtureSha256: hash(Buffer.concat(fixtures)),
    viewports: { desktop, mobile },
    durationMs: timeline.reduce((sum, scene) => sum + scene.delayMs, 0),
    timeline,
    artifacts,
  }
  await writeFile(path.join(staging, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  audit()
  return [...artifacts.map((artifact) => artifact.file), 'manifest.json']
}

const temporary = await mkdtemp(path.join(tmpdir(), 'aiveos-docs-'))
let mock
let browser
try {
  const buildDir = path.join(temporary, 'web')
  const { config } = await loadConfigFromFile(
    { command: 'build', mode: 'production' },
    path.join(repo, 'apps/web/vite.config.ts'),
  )
  await build({
    ...config,
    configFile: false,
    envFile: false,
    root: path.join(repo, 'apps/web'),
    logLevel: 'error',
    plugins: [
      ...config.plugins.flat().filter((plugin) => plugin.name !== 'aiveos:build-info'),
      {
        name: 'docs:fixed-build-info',
        resolveId: (id) => (id === 'virtual:build-info' ? '\0docs:build' : null),
        load: (id) =>
          id === '\0docs:build' ? 'export const BUILD = {version:"demo",commit:null,dirty:false,builtAt:null}' : null,
      },
    ],
    build: { ...config.build, outDir: buildDir, emptyOutDir: true },
  })
  mock = await startMock(buildDir, { port: serve ? port : 0, manual: !serve })
  if (serve) {
    console.log(`桌面工作台 ${mock.origin}/workbench?runner=demo-studio&thread=${THREAD}`)
    console.log(`手机会话 ${mock.origin}/r/demo-studio/chat/${THREAD}`)
    console.log(`演示工作目录 ${ROOT} · ${BUILD_ROOT}，Ctrl+C 关闭。`)
    await new Promise((resolve) => {
      process.once('SIGINT', resolve)
      process.once('SIGTERM', resolve)
    })
  } else {
    const launch = { headless: true }
    if (process.env.AIVEOS_DEMO_BROWSER) launch.executablePath = process.env.AIVEOS_DEMO_BROWSER
    else if (process.platform === 'win32') launch.channel = 'msedge'
    browser = await chromium.launch(launch)
    const staging = path.join(temporary, 'media')
    await mkdir(staging)
    const files = await record(browser, mock, staging)
    await mkdir(output, { recursive: true })
    for (const file of files) await copyFile(path.join(staging, file), path.join(output, file))
    console.log(`Generated ${files.length} demo artifacts in docs/media.`)
  }
} finally {
  await browser?.close()
  await mock?.close()
  await rm(temporary, { recursive: true, force: true })
}
