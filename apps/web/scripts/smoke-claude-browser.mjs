/**
 * Claude reload-safety smoke test, driven through a real browser.
 *
 * The requirement this exists to prove: **a browser refresh must not affect
 * backend execution.** That is easy to claim and easy to get wrong, because it
 * is not one behaviour but three that have to hold at once —
 *
 *   1. the turn keeps running on the server (nothing is tied to the socket),
 *   2. the reloaded page knows a turn is running, so its stop button works
 *      rather than rendering enabled and doing nothing, and
 *   3. a pending approval is still on screen, because the turn is suspended
 *      inside `canUseTool` waiting for an answer nobody can now give.
 *
 * The other browser script (`smoke-browser.mjs`) covers Codex and the general
 * screens; this one is Claude-specific and asserts the three above by actually
 * reloading the page mid-turn.
 *
 * A fourth phase covers a different bug, for the same reason it has to live
 * here: 完全访问 was not surviving the trip through the UI. The permission the
 * composer sends is the one that takes effect, and the picker used to start on
 * 按需确认 regardless of what the session was created with — so the first
 * message downgraded it and the sheets the user had just opted out of came
 * back. The picker's own label is asserted, because a file write alone would
 * pass even if the user had re-selected the card by hand. That phase also counts
 * the rungs in the picker's menu — four for Claude, 自动判断 among them, the one
 * card no other provider's session is offered.
 *
 *   node apps/web/scripts/smoke-claude-browser.mjs <PIN> [--headed]
 */
import path from 'node:path'
import { createClaudeCdpHarness, findBrowserPath } from './smoke-claude-browser/cdp.mjs'
import {
  runAskUserQuestionPhase,
  runFullAccessPhase,
  runSlashCommandsPhase,
  runUsageChipPhase,
} from './smoke-claude-browser/feature-phases.mjs'
import {
  runApprovalReload,
  runAuthenticate,
  runCreateClaudeSession,
  runReloadMidTurn,
} from './smoke-claude-browser/reload-phases.mjs'

const BASE = process.env.AIVEOS_URL ?? 'http://127.0.0.1:3000'
const PIN = process.env.AIVEOS_PIN ?? process.argv[2]
const HEADED = process.argv.includes('--headed')
if (!PIN || PIN.startsWith('--')) {
  console.error('usage: node scripts/smoke-claude-browser.mjs <PIN> [--headed]')
  process.exit(2)
}

/** Where the approval turn is told to write. Deleted at the end. */
const PROBE = path.resolve('aiveos-reload-probe.txt')
/** Where the 完全访问 turn is told to write. Deleted at the end. */
const OPEN_PROBE = path.resolve('aiveos-full-access-probe.txt')

const browserPath = findBrowserPath()
if (!browserPath) {
  console.error('no Edge or Chrome found; skipping browser smoke test')
  process.exit(3)
}

const ctx = createClaudeCdpHarness({
  browserPath,
  port: 9334,
  headed: HEADED,
  probePath: PROBE,
})

try {
  await ctx.connect()
  await runAuthenticate(ctx, { base: BASE, pin: PIN })
  const { id, providerName, summary } = await runCreateClaudeSession(ctx, { base: BASE })
  await runReloadMidTurn(ctx, { base: BASE, id })
  await runApprovalReload(ctx, { base: BASE, id, cwd: summary.cwd, probePath: PROBE })
  await runAskUserQuestionPhase(ctx)
  await runFullAccessPhase(ctx, { base: BASE, providerName, cwd: summary.cwd, openProbePath: OPEN_PROBE })
  await runUsageChipPhase(ctx, { base: BASE, id })
  await runSlashCommandsPhase(ctx)

  // ------------------------------------------------------------- cleanup
  await ctx.evaluate(`fetch('/api/sessions/${id}', { method: 'DELETE', credentials: 'include' }).then(r => r.status)`)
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
ctx.finish(0, 'PASS: Claude reload-safety smoke test ok')
