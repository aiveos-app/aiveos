import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { SessionSummary } from '@aiveos/protocol'
import { ClaudeProvider } from '../../src/claude/ClaudeProvider.js'
import { type TestHarness, effortStamps } from './harness.js'

export async function runUnconfiguredAuthPhase(h: TestHarness): Promise<void> {
  const { check } = h
  // ------------------------------------- 6. an unconfigured box must say so
  /**
   * The failure this phase exists for, reported from a real deployment: on a
   * Linux server the provider showed the CLI's official model catalogue instead
   * of the configured proxy's models, and every turn died without a reply — while
   * `/api/providers` reported it as available AND authenticated.
   *
   * The cause was `Boolean(account.tokenSource)`: an unauthenticated CLI reports
   * the STRING `'none'`, which is truthy. A clean config dir plus no `ANTHROPIC_*`
   * in the environment reproduces exactly that state, so it is worth pinning:
   * `available` stays true (the CLI does answer), `authenticated` must be false,
   * and the reason has to reach `detail` — that string is what the phone shows.
   *
   * The order of the two halves is the point, and it is easy to get backwards.
   * Stripping the environment does NOT unauthorize the CLI: the CLI reads
   * `~/.claude/settings.json`'s `env` block itself. Only the config directory
   * decides. So when a deployment reports "no credentials", the config dir is the
   * finding — which is why that path is in the message, and why it is asserted
   * here rather than taken on faith.
   */
  console.log('\n=== 6. a CLI with no credentials reports itself unauthenticated ===')
  const envBefore = { ...process.env }
  const cleanConfig = mkdtempSync(path.join(os.tmpdir(), 'aiveos-noconfig-'))
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('ANTHROPIC_')) delete process.env[key]
  }
  // So "half one" really is the default config dir, whatever the caller's shell
  // happened to export.
  delete process.env.CLAUDE_CONFIG_DIR

  // Half one: the real config dir, an empty environment. Relies on the same
  // assumption phase 1 does — this machine's proxy renames the models.
  const inherited = new ClaudeProvider({ workspaceRoots: [process.cwd()] })
  const inheritedProbe = await inherited.probe()
  const inheritedModels = await inherited.listModels()
  check(
    'emptying the environment does NOT unauthorize the CLI',
    inheritedProbe.authenticated === true,
    inheritedProbe.detail,
  )
  check(
    'because the CLI reads the config file itself, not the environment',
    inheritedModels.some((m) => m.displayName.includes('deepseek')),
    inheritedModels.map((m) => m.id).join(','),
  )

  // Half two: the same empty environment, but pointing the CLI at a config dir
  // that has nothing in it.
  process.env.CLAUDE_CONFIG_DIR = cleanConfig
  const unconfigured = new ClaudeProvider({ workspaceRoots: [process.cwd()] })
  const cleanProbe = await unconfigured.probe()
  check('an unconfigured CLI is still "available"', cleanProbe.available === true)
  check(
    'but it is NOT authenticated (tokenSource "none" is a truthy string)',
    cleanProbe.authenticated === false,
    String(cleanProbe.authenticated),
  )
  check('and the reason reaches the phone', /tokenSource: none/.test(cleanProbe.detail ?? ''), cleanProbe.detail)
  check(
    'the reason names the config dir the CLI actually read',
    (cleanProbe.detail ?? '').includes(cleanConfig),
    cleanProbe.detail,
  )
  check(
    'it still serves a model list, which is why this failure is invisible',
    (await unconfigured.listModels()).length > 0,
    (await unconfigured.listModels()).map((m) => m.id).join(','),
  )

  for (const key of Object.keys(process.env)) if (!(key in envBefore)) delete process.env[key]
  Object.assign(process.env, envBefore)
  rmSync(cleanConfig, { recursive: true, force: true })
  check('the environment is restored for the phases below', Boolean(process.env.ANTHROPIC_BASE_URL))
}

export async function runPersistencePhase(
  h: TestHarness,
  { slow, opened, prefsDir }: { slow: SessionSummary; opened: SessionSummary; prefsDir: string },
): Promise<void> {
  const { provider, events, check, since, of, waitFor } = h
  // ------------------------------------------- 7. model and effort are remembered
  /**
   * The bug this phase exists for: pick a model and an effort, leave the session,
   * come back, and both controls were back at their defaults. Three separate
   * causes, so three separate things to assert:
   *
   *  1. the effort was persisted nowhere at all (`reasoningEffort: null` was
   *     hardcoded into both summary builders);
   *  2. the model lived only in the provider's memory, so a restart lost it;
   *  3. the effort never reached the CLI even when the picker showed it —
   *     `startTurn` accepted `opts.effort` and read it nowhere.
   *
   * (3) is the one that needs evidence from outside our own code, and there is
   * exactly one place to get it: the CLI stamps the effort it actually applied
   * onto its own session JSONL (`"effort":"…"` next to `perTurnEffort`), which is
   * the CLI's record, not ours. A capture made with no effort passed recorded
   * `"effort":"high"` — the value `DEFAULT_EFFORT` assumes.
   */
  console.log('\n=== 7. model + effort survive a reload, and reach the CLI ===')
  const mark = events.length
  const tuned = await provider.startTurn(
    slow.id,
    [{ type: 'text', text: 'Reply with the single word DONE and nothing else.' }],
    { model: 'haiku', effort: 'low' },
  )
  await waitFor(() => of(since(mark), 'turn.completed').length > 0, 180_000, 'the tuned turn to finish')

  const tunedSummary = await provider.getSession(slow.id)
  check('the live session reports the chosen model', tunedSummary?.model === 'haiku', String(tunedSummary?.model))
  check(
    'the live session reports the chosen effort',
    tunedSummary?.reasoningEffort === 'low',
    String(tunedSummary?.reasoningEffort),
  )

  const stamped = effortStamps(slow.id)
  check(
    'the CLI received the effort (its own JSONL stamp)',
    stamped.includes('low'),
    stamped.join(',') || 'no stamp found',
  )

  // The restart case: a brand-new provider, sharing only the state directory.
  const notices: string[] = []
  const restarted = new ClaudeProvider({
    workspaceRoots: [process.cwd()],
    stateDir: prefsDir,
    // Restoring a bypass-level mode has to be visible to the operator as well as
    // to the phone. It arrives on the notice channel: the deployment routes that
    // one to `warn`, while the ordinary log channel goes to `debug` and would be
    // invisible in the service log at the default level.
    onNotice: (line) => notices.push(line),
  })
  await restarted.start()
  const restored = await restarted.resumeSession(slow.id)
  check('a restarted provider restores the model', restored?.model === 'haiku', String(restored?.model))
  check(
    'a restarted provider restores the effort',
    restored?.reasoningEffort === 'low',
    String(restored?.reasoningEffort),
  )
  const restoredList = (await restarted.listSessions({ cwd: process.cwd() })).find((s) => s.id === slow.id)
  check('the session list shows the model too', restoredList?.model === 'haiku', String(restoredList?.model))

  // The permission mode rides the same file, and the bug that put it there was
  // reported from the phone: "I set 完全访问, why do the authorisation windows
  // keep popping up". Restoring it is the point — the user should not have to
  // re-pick — and `restarted` above is a genuinely new provider sharing nothing
  // but the state directory, which is exactly what a service restart produces.
  const restoredPerm = await restarted.resumeSession(opened.id)
  if (restoredPerm) {
    check(
      'a restarted provider restores 完全访问',
      restoredPerm.sandbox === 'danger-full-access' && restoredPerm.approvalPolicy === 'never',
      `${restoredPerm.sandbox}/${restoredPerm.approvalPolicy}`,
    )
    const listedOpen = (await restarted.listSessions({ cwd: process.cwd() })).find((s) => s.id === opened.id)
    check(
      'and the session list reports it too, not just the reopen path',
      listedOpen?.sandbox === 'danger-full-access',
      String(listedOpen?.sandbox),
    )
    // The phone shows the restored level for as long as the session is on it, and
    // this is the other half: the operator's log records the moment it attached.
    check(
      'reopening it says so on the notice channel, not just to the phone',
      notices.some((l) => l.includes('unattended tool calls') && l.includes('bypassPermissions')),
      notices.join(' | ') || 'no notice',
    )
  } else {
    check('a restarted provider can reopen the 完全访问 session', false, 'resumeSession returned null')
  }
  await restarted.deleteSession(opened.id)

  const modelsWithDefault = await restarted.listModels()
  check(
    'every model advertises a default effort instead of leaving the UI to pick the cheapest',
    modelsWithDefault.every((m) => !m.efforts?.length || m.defaultEffort === 'high'),
    modelsWithDefault.map((m) => `${m.id}:${m.defaultEffort ?? '-'}`).join(' '),
  )

  // A fork is a copy of the conversation, so it should not start on defaults.
  const forkTuned = await restarted.forkSession(slow.id)
  check('a fork inherits the model', forkTuned.model === 'haiku', String(forkTuned.model))
  check('a fork inherits the effort', forkTuned.reasoningEffort === 'low', String(forkTuned.reasoningEffort))
  await restarted.deleteSession(forkTuned.id)
  await restarted.stop()

  check('the turn id came back', Boolean(tuned.turnId))
}
