import type { SessionSummary } from '@aiveos/protocol'
import { type TestHarness, textsOf } from './harness.js'

export async function runProbePhase(h: TestHarness): Promise<void> {
  const { provider, check } = h
  // ------------------------------------------------------------------ 1. probe
  console.log('\n=== 1. probe / models / projects ===')
  const info = await provider.probe()
  console.log(`  ${info.displayName} ${info.version} auth=${info.authenticated} (${info.detail})`)
  check('probe reports available', info.available)
  check('probe reports authenticated', info.authenticated === true)
  check('probe reports a real version, not a placeholder', /\d+\.\d+\.\d+/.test(info.version ?? ''), info.version)

  const models = await provider.listModels()
  for (const m of models) console.log(`  ${m.id.padEnd(10)} ${m.displayName}`)
  check('models are listed', models.length > 0)
  check(
    'model labels show what they resolve to',
    models.every((m) => m.id === 'default' || m.displayName.includes('deepseek')),
  )

  const projects = await provider.listProjects()
  check('projects are listed with git facts', projects.length > 0 && typeof projects[0].isGitRepo === 'boolean')
}

export async function runPlainTurnPhase(h: TestHarness): Promise<SessionSummary> {
  const { provider, events, check, since, of, waitFor } = h
  // ------------------------------------------------- 2. a plain turn, then reload
  console.log('\n=== 2. plain turn + reading the transcript mid-turn ===')
  const slow = await provider.createSession({ cwd: process.cwd(), model: 'haiku' })
  const mark = events.length
  const slowTurn = await provider.startTurn(slow.id, [
    {
      type: 'text',
      text: 'Run this exact shell command with the Bash tool, then reply with the single word DONE:\n\n  sleep 20 && echo finished',
    },
  ])

  await waitFor(() => of(since(mark), 'item.started').length > 0, 90_000, 'a tool card to start')
  const mid = await provider.getTranscript(slow.id)
  const midLive = mid?.turns.find((t) => t.status === 'inProgress')
  const midReplayed = (mid?.turns ?? []).filter((t) => t.status !== 'inProgress')
  console.log(`  live turn items: ${midLive?.items.length ?? 0}, replayed turns: ${midReplayed.length}`)
  check('a reload mid-turn still sees the turn as inProgress', Boolean(midLive), midLive?.id)
  check(
    'the running turn carries its user message and a tool card',
    (midLive?.items ?? []).some((i) => i.kind === 'message' && i.role === 'user') &&
      (midLive?.items ?? []).some((i) => i.kind === 'command'),
  )
  check('the inProgress turn id is the one startTurn returned', midLive?.id === slowTurn.turnId)

  const liveIds = (midLive?.items ?? []).map((i) => i.id)
  const replayIds = midReplayed.flatMap((t) => t.items.map((i) => i.id))
  check(
    'no item id appears in both the live turn and the replayed history',
    liveIds.every((id) => !replayIds.includes(id)),
  )

  const liveTexts = textsOf(midLive?.items ?? [])
  const replayTexts = midReplayed.flatMap((t) => textsOf(t.items))
  check(
    'no text is rendered twice',
    liveTexts.every((t) => !replayTexts.includes(t)),
    JSON.stringify([...liveTexts, ...replayTexts]),
  )

  await waitFor(() => of(since(mark), 'turn.completed').length > 0, 180_000, 'the turn to finish')
  const done = of(since(mark), 'turn.completed')
  check('exactly one turn.completed is emitted', done.length === 1, `${done.length}`)
  check('the turn completed', done[0]?.status === 'completed', done[0]?.status)

  // The CLI appends to the JSONL as it goes, so immediately after a turn the
  // content may not be on disk yet. The transcript must still show it.
  const justAfter = await provider.getTranscript(slow.id)
  const newest = justAfter?.turns.at(-1)
  check(
    'the newest turn survives a reload taken right after it ended',
    (newest?.items.length ?? 0) > 1,
    `${newest?.items.length} items, status ${newest?.status}`,
  )
  check('and it is no longer reported as inProgress', newest?.status === 'completed', newest?.status)

  return slow
}

export async function runInterruptPhase(h: TestHarness, slow: SessionSummary): Promise<void> {
  const { provider, events, check, since, of, waitFor } = h
  // ---------------------------------------------------------------- 4. interrupt
  console.log('\n=== 4. interrupt ===')
  const mark = events.length
  const longTurn = await provider.startTurn(slow.id, [
    { type: 'text', text: 'Run this exact shell command with the Bash tool:\n\n  sleep 120 && echo never' },
  ])
  await waitFor(() => of(since(mark), 'item.started').length > 0, 90_000, 'the long tool to start')

  const at = Date.now()
  await provider.interrupt(slow.id, longTurn.turnId)
  await waitFor(() => of(since(mark), 'turn.completed').length > 0, 60_000, 'the interrupt to land')
  const stopped = of(since(mark), 'turn.completed')[0]
  check(
    'the stopped turn is reported as interrupted, not completed',
    stopped?.status === 'interrupted',
    stopped?.status,
  )
  check('the interrupt landed quickly', Date.now() - at < 20_000, `${Date.now() - at}ms`)

  const afterStop = await provider.getTranscript(slow.id)
  const stoppedTurn = afterStop?.turns.at(-1)
  check(
    'a reload shows the stopped turn as interrupted',
    stoppedTurn?.status === 'interrupted',
    `${stoppedTurn?.id} ${stoppedTurn?.status}`,
  )
  check(
    'the interrupted turn keeps what it had already produced',
    (stoppedTurn?.items.length ?? 0) > 1,
    `${stoppedTurn?.items.length} items`,
  )
}

export async function runLifecyclePhase(h: TestHarness, slow: SessionSummary): Promise<void> {
  const { provider, events, check, since, of, waitFor } = h
  // ------------------------------------------------- 5. resume, list, lifecycle
  console.log('\n=== 5. resume / list / lifecycle ===')
  let mark = events.length
  await provider.startTurn(slow.id, [
    {
      type: 'text',
      text: 'Run this exact shell command with the Bash tool, then reply DONE:\n\n  sleep 15 && echo ok',
    },
  ])
  await waitFor(() => of(since(mark), 'item.started').length > 0, 90_000, 'the turn to start')

  mark = events.length
  const resumed = await provider.resumeSession(slow.id)
  const replay = since(mark)
  check('resumeSession returns the session', resumed?.id === slow.id)
  check('resuming mid-turn replays turn.started', of(replay, 'turn.started').length === 1)
  check('resuming mid-turn replays a status', of(replay, 'session.status').length >= 1)
  check(
    'resuming mid-turn replays the in-flight items',
    of(replay, 'item.completed').length > 0,
    `${of(replay, 'item.completed').length} items`,
  )
  check(
    'the replayed items belong to the live turn',
    of(replay, 'turn.started')[0]?.turnId === of(replay, 'item.completed')[0]?.turnId,
  )

  await provider.interrupt(slow.id, of(replay, 'turn.started')[0]?.turnId ?? '')
  await waitFor(() => of(since(mark), 'turn.completed').length > 0, 60_000, 'the second turn to stop', false)

  const listed = await provider.listSessions({ cwd: process.cwd() })
  check(
    'the session now appears in listSessions',
    listed.some((s) => s.id === slow.id),
    `${listed.length} sessions`,
  )
  const found = listed.find((s) => s.id === slow.id)
  check('the listed session carries its provider', found?.provider === 'claude', found?.provider)
  check('the listed session carries a title', Boolean(found?.title), found?.title)
  check('getSession agrees with the list', (await provider.getSession(slow.id))?.id === slow.id)

  // A session created but never messaged has no JSONL on disk. Deleting it must
  // not surface a "file not found" to the user.
  const empty = await provider.createSession({ cwd: process.cwd() })
  await provider.deleteSession(empty.id)
  check('deleting a never-used session does not fail', (await provider.getSession(empty.id)) === null)

  const forked = await provider.forkSession(slow.id)
  check('forking returns a different session', forked.id !== slow.id, forked.id)
  check('the fork is a Claude session', forked.provider === 'claude')
  check('the fork is listed by the SDK too', (await provider.getSession(forked.id)) !== null)

  await provider.renameSession(forked.id, 'renamed by the test')
  check('renaming sticks', (await provider.getSession(forked.id))?.title === 'renamed by the test')

  await provider.deleteSession(forked.id)
  check('the fork can be deleted', (await provider.getSession(forked.id)) === null)
}
