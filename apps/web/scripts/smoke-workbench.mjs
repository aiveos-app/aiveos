/** Browser smoke test for the Hub workbench with two independent mock runners.
 * Run from the repo root: node apps/web/scripts/smoke-workbench.mjs
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { checkAdaptedFeatures } from './smoke-workbench/adapted-features.mjs'
import { checkArtifactReview } from './smoke-workbench/artifacts.mjs'
import { checkAuxiliaryPane } from './smoke-workbench/auxiliary.mjs'
import { checkBotMcpSecurityUi } from './smoke-workbench/bot-security.mjs'
import { checkChatSend, checkModelPicker } from './smoke-workbench/chat-composer.mjs'
import { checkMobileChatPresentation, checkTurnFork } from './smoke-workbench/chat-presentation.mjs'
import { faults, recordingReport, recordingReportPath } from './smoke-workbench/fixtures.mjs'
import { checkInspectorSessionActivity, checkSessionFavorites } from './smoke-workbench/inspector-and-favorites.mjs'
import { checkMobileRunnerSwitch, checkSplitPanes, checkTabScrolling } from './smoke-workbench/layout-navigation.mjs'
import { checkLegacyBoot, checkWorkbenchRecording } from './smoke-workbench/legacy-and-recording.mjs'
import { runMainSessionFlows } from './smoke-workbench/main-sessions.mjs'
import { runMainWorkspaceFlows } from './smoke-workbench/main-workspace.mjs'
import { checkLucidAppearance } from './smoke-workbench/lucid.mjs'
import { checkMemoryExperienceFilters } from './smoke-workbench/memory-filters.mjs'
import { checkNotifications } from './smoke-workbench/notifications.mjs'
import { routeHttp, routeSocket } from './smoke-workbench/routes.mjs'
import { checkRunnerUpdates } from './smoke-workbench/runner-updates.mjs'
import { checkSettings } from './smoke-workbench/settings.mjs'

const vite = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  server: { host: '127.0.0.1', port: 0, open: false, watch: null, hmr: false },
  plugins: [
    {
      name: 'workbench-download-fixture',
      configureServer(server) {
        server.middlewares.use('/r/local/api/files/download', (req, res, next) => {
          if (new URL(req.url, 'http://localhost').searchParams.get('path') !== recordingReportPath) return next()
          res.setHeader('Content-Type', 'application/octet-stream')
          res.setHeader('Content-Disposition', 'attachment; filename="recording-demo.html"')
          res.end(recordingReport)
        })
      },
    },
  ],
})

let browser
try {
  await vite.listen()
  const { port } = vite.httpServer.address()
  const origin = `http://127.0.0.1:${port}`
  const executablePath = [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  ].find(existsSync)
  browser = await chromium.launch({ executablePath, headless: true })
  await checkWorkbenchRecording(browser, origin)
  await checkTabScrolling(browser, origin)
  await checkMobileRunnerSwitch(browser, origin)
  await checkSplitPanes(browser, origin)
  await checkMemoryExperienceFilters(browser, origin)
  await checkModelPicker(browser, origin)
  await checkChatSend(browser, origin)
  await checkAdaptedFeatures(browser, origin)

  const context = await browser.newContext({ viewport: { width: 1440, height: 850 }, serviceWorkers: 'block' })
  await context.route(/\/(?:r\/[^/]+\/)?api\//, (route) => routeHttp(route))
  await context.routeWebSocket(/\/r\/[^/]+\/ws(?:\/terminal(?:\?.*)?)?$/, routeSocket)
  const page = await context.newPage()
  page.setDefaultTimeout(12_000)
  page.on('pageerror', (error) => faults.push(error.message))

  const refs = await runMainSessionFlows(page, origin)
  await checkLucidAppearance(page)
  await runMainWorkspaceFlows(page, origin, refs)

  await context.close()
  await checkInspectorSessionActivity(browser, origin)
  await checkSessionFavorites(browser, origin)
  await checkNotifications(browser, origin)
  await checkArtifactReview(browser, origin)
  await checkAuxiliaryPane(browser, origin)
  await checkBotMcpSecurityUi(browser, origin)
  await checkSettings(browser, origin)
  await checkRunnerUpdates(browser, origin, 1440)
  await checkRunnerUpdates(browser, origin, 390)
  await checkLegacyBoot(browser, origin, 'standalone', '')
  await checkLegacyBoot(browser, origin, 'single', '/r/local')
  await checkTurnFork(browser, origin, 1440)
  await checkTurnFork(browser, origin, 390)
  await checkMobileChatPresentation(browser, origin)
  assert.deepEqual(faults, [])
  console.log('Multi-runner workbench smoke passed.')
} finally {
  await browser?.close()
  await vite.close()
}
