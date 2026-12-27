/**
 * End-to-end check of ClaudeProvider, with no hub, no HTTP and no browser.
 *
 * This is the only thing that catches a mismatch between the mapper and the
 * provider that wraps it — the unit tests feed the mapper captured frames, and
 * the SDK smoke test (`smoke-claude.ts`) never touches our code at all. What
 * lives in between is exactly where the bugs have been.
 *
 *   npx tsx apps/server/scripts/test-claude.ts
 *
 * It runs real turns against the real CLI, so it costs tokens and takes about
 * a minute. Each phase prints PASS or FAIL and the process exits non-zero if
 * anything failed.
 *
 * ── Approvals need a write, not an `echo` ────────────────────────────────────
 * Claude Code runs its own classifier over tool calls and auto-approves the
 * safe ones, so a read-only command never reaches `canUseTool` and proves
 * nothing. Only a file write reliably produces an approval, and only in
 * `default` permission mode — `bypassPermissions` skips the callback entirely.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ClaudeProvider } from '../src/claude/ClaudeProvider.js'
import {
  runAbandonedApprovalPhase,
  runPermissionStickyPhase,
  runToolApprovalPhase,
} from './test-claude/approval-phases.js'
import { runInterruptPhase, runLifecyclePhase, runPlainTurnPhase, runProbePhase } from './test-claude/basic-phases.js'
import { createHarness } from './test-claude/harness.js'
import { runAskUserQuestionPhase, runAutoPermissionPhase } from './test-claude/interaction-phases.js'
import { runPersistencePhase, runUnconfiguredAuthPhase } from './test-claude/persistence-phases.js'

// A throwaway state directory, never the real one: that one holds the JWT
// signing secret and the login PIN, and a test has no business reading or
// rewriting it. Phase 7 needs it to prove the prefs survive a restart.
const prefsDir = mkdtempSync(path.join(os.tmpdir(), 'aiveos-prefs-'))
const provider = new ClaudeProvider({ workspaceRoots: [process.cwd()], stateDir: prefsDir })
await provider.start()

const h = createHarness(provider)

await runProbePhase(h)
const slow = await runPlainTurnPhase(h)
await runToolApprovalPhase(h)
const opened = await runPermissionStickyPhase(h)
await runAskUserQuestionPhase(h)
await runAutoPermissionPhase(h)
await runAbandonedApprovalPhase(h)
await runInterruptPhase(h, slow)
await runLifecyclePhase(h, slow)

await provider.stop()

await runUnconfiguredAuthPhase(h)
await runPersistencePhase(h, { slow, opened, prefsDir })

rmSync(prefsDir, { recursive: true, force: true })

// ------------------------------------------------------------------ summary

const failed = h.results.filter((r) => !r.ok)
console.log(`\n${h.results.length - failed.length}/${h.results.length} checks passed`)
if (failed.length) {
  for (const f of failed) console.log(`  FAILED: ${f.name}${f.detail ? ` — ${f.detail}` : ''}`)
  process.exit(1)
}
