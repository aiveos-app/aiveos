/**
 * Headless browser smoke test.
 *
 * Loads the built SPA the way a phone would, logs in through the real endpoint,
 * walks the main screens, and fails on any uncaught exception or console error.
 * That is the only way to catch React-level breakage — the server can be
 * perfectly healthy while the client throws on first render.
 *
 *   node apps/web/scripts/smoke-browser.mjs <PIN> [--headed]
 */
import { runAgentTurnAndApproval, runSessionListSearchAndPin } from './smoke-browser/agent.mjs'
import { createCdpHarness, findBrowserPath } from './smoke-browser/cdp.mjs'
import { runAuthAndTabs, runFileBrowserState, runTerminalPersistence } from './smoke-browser/screens.mjs'

const BASE = process.env.AIVEOS_URL ?? 'http://127.0.0.1:3000'
const PIN = process.env.AIVEOS_PIN ?? process.argv[2]
const HEADED = process.argv.includes('--headed')
const NO_AGENT = process.argv.includes('--no-agent')
if (!PIN || PIN.startsWith('--')) {
  console.error('usage: node scripts/smoke-browser.mjs <PIN> [--headed]')
  process.exit(2)
}

const browserPath = findBrowserPath()
if (!browserPath) {
  console.error('no Edge or Chrome found; skipping browser smoke test')
  process.exit(3)
}

const ctx = createCdpHarness({
  browserPath,
  port: 9333,
  headed: HEADED,
  profilePrefix: 'aiveos-smoke-',
  focusEmulation: true,
})

try {
  await ctx.connect()
  await runAuthAndTabs(ctx, { base: BASE, pin: PIN })
  await runTerminalPersistence(ctx, { base: BASE })
  await runFileBrowserState(ctx, { base: BASE })

  if (!NO_AGENT) {
    await runAgentTurnAndApproval(ctx, { base: BASE })
    await runSessionListSearchAndPin(ctx, { base: BASE })
  } else {
    console.log('  model turns, approval execution and session mutations skipped (--no-agent)')
  }
} catch (err) {
  ctx.failures.push(`harness error: ${err.message}`)
}

console.log('')
if (ctx.consoleErrors.length) {
  console.log(`  console errors (${ctx.consoleErrors.length}):`)
  for (const line of ctx.consoleErrors.slice(0, 10)) console.log(`    - ${line.slice(0, 200)}`)
}
if (ctx.failures.length) {
  console.log('')
  for (const line of ctx.failures) console.log(`  ! ${line}`)
  ctx.finish(1, `FAIL: ${ctx.failures.length} problem(s)`)
}
ctx.finish(0, 'PASS: browser smoke test ok')
