import { existsSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import type { ApprovalRequest, SessionSummary } from '@aiveos/protocol'
import { type TestHarness, rejects } from './harness.js'

export async function runToolApprovalPhase(h: TestHarness): Promise<void> {
  const { provider, events, check, since, of, waitFor } = h
  // ----------------------------------------------------------- 3. approval flow
  console.log('\n=== 3. tool approval ===')
  const scratch = path.join(process.cwd(), 'apps', 'server', 'scripts', '.approval-probe.txt')
  rmSync(scratch, { force: true })

  // `workspace-write` + `on-request` is the 按需确认 card: enough permission for
  // the write to be attempted, not enough to skip the callback.
  const guarded = await provider.createSession({
    cwd: process.cwd(),
    model: 'haiku',
    sandbox: 'workspace-write',
    approvalPolicy: 'on-request',
  })
  const mark = events.length
  await provider.startTurn(guarded.id, [
    {
      type: 'text',
      text: `Use the Write tool to create the file at exactly this path: ${scratch}\nIts contents should be the single line: hello\nThen reply DONE.`,
    },
  ])

  const asked = await waitFor(
    () => of(since(mark), 'approval.requested').length > 0,
    120_000,
    'an approval request',
    false,
  )
  const requests = of(since(mark), 'approval.requested')
  const approval: ApprovalRequest | undefined = requests[0]?.approval
  check('a write reaches canUseTool', Boolean(approval), approval ? `${approval.type} ${approval.title}` : 'no request')
  if (approval) {
    check('the approval names the session', approval.threadId === guarded.id)
    check('the approval is typed as a file change', approval.type === 'fileChange', approval.type)
    check(
      'the approval offers the four decisions',
      approval.availableDecisions.length === 4,
      approval.availableDecisions.join(','),
    )
    check('the provider reports it as pending until answered', provider.pendingApprovalsFor(guarded.id).length === 1)

    await provider.answerApproval(approval.requestId, 'accept')
    check('answering clears it from the pending set', provider.pendingApprovalsFor(guarded.id).length === 0)
    check('an approval.resolved event is emitted', of(since(mark), 'approval.resolved').length === 1)

    await waitFor(() => of(since(mark), 'turn.completed').length > 0, 180_000, 'the approved turn to finish')
    check('the turn finished after approval', of(since(mark), 'turn.completed')[0]?.status === 'completed')
    check('the approved write really happened', existsSync(scratch), readFileSync(scratch, 'utf8').trim().slice(0, 40))
    if (!asked) console.log('  note: the approval arrived later than expected but did arrive')
  }

  check(
    'answering an unknown request fails loudly',
    await rejects(() => provider.answerApproval('no-such-request', 'accept')),
  )
  rmSync(scratch, { force: true })
}

export async function runPermissionStickyPhase(h: TestHarness): Promise<SessionSummary> {
  const { provider, events, check, since, of, waitFor } = h
  // --------------------------- 3b. the permission a session was created with
  /**
   * The bug this phase exists for, reported from the phone: create a session with
   * 完全访问, send a message, and approval sheets keep appearing anyway.
   *
   * `permissionModeFor` (now `claude/permission.ts`) was never wrong. The PICKER
   * was: it held its own card,
   * defaulted to 按需确认, and had no way to learn the session's — so its first
   * message sent the guarded pair and `startTurn` obediently downgraded the
   * session the user had just configured. The fix is that a summary now reports
   * the level the session is running and the picker seeds from it; this phase
   * pins both ends of that round trip against the real CLI.
   *
   * The last check is the one that must not be forgotten: 完全访问 becoming
   * sticky must never make 按需确认 un-sticky.
   */
  console.log('\n=== 3b. the permission a session was created with is the one it runs ===')
  const openScratch = path.join(process.cwd(), 'apps', 'server', 'scripts', '.permission-probe.txt')
  rmSync(openScratch, { force: true })

  const opened = await provider.createSession({
    cwd: process.cwd(),
    model: 'haiku',
    sandbox: 'danger-full-access',
    approvalPolicy: 'never',
  })
  check(
    'a session created with 完全访问 reports 完全访问',
    opened.sandbox === 'danger-full-access' && opened.approvalPolicy === 'never',
    `${opened.sandbox}/${opened.approvalPolicy}`,
  )

  let mark = events.length
  await provider.startTurn(
    opened.id,
    [
      {
        type: 'text',
        text: `Use the Write tool to create the file at exactly this path: ${openScratch}\nIts contents should be the single line: hello\nThen reply DONE.`,
      },
    ],
    // What the composer sends after reading that summary back.
    { sandbox: opened.sandbox ?? undefined, approvalPolicy: opened.approvalPolicy ?? undefined },
  )
  await waitFor(() => of(since(mark), 'turn.completed').length > 0, 180_000, 'the unattended turn to finish')
  const openApprovals = of(since(mark), 'approval.requested').length
  check('a write under 完全访问 raises no approval sheet', openApprovals === 0, `${openApprovals} requests`)
  check('and the turn completed', of(since(mark), 'turn.completed')[0]?.status === 'completed')
  check('the write really happened', existsSync(openScratch))

  // A turn that names no permission must keep the session's, not reset it to the
  // guarded one: that is what a client sending only text relies on.
  mark = events.length
  await provider.startTurn(opened.id, [{ type: 'text', text: 'Reply with the single word DONE and nothing else.' }])
  await waitFor(() => of(since(mark), 'turn.completed').length > 0, 180_000, 'the second turn to finish')
  const kept = await provider.getSession(opened.id)
  check(
    'a turn with no permission keeps the session on 完全访问',
    kept?.sandbox === 'danger-full-access' && kept?.approvalPolicy === 'never',
    `${kept?.sandbox}/${kept?.approvalPolicy}`,
  )

  // The downgrade direction still works.
  mark = events.length
  await provider.startTurn(
    opened.id,
    [
      {
        type: 'text',
        text: `Use the Write tool to create the file at exactly this path: ${openScratch}\nIts contents should be the single line: again\nThen reply DONE.`,
      },
    ],
    { sandbox: 'workspace-write', approvalPolicy: 'on-request' },
  )
  const askedAgain = await waitFor(
    () => of(since(mark), 'approval.requested').length > 0,
    120_000,
    'the downgraded turn to ask',
    false,
  )
  const downgraded = of(since(mark), 'approval.requested')[0]?.approval
  check('switching back to 按需确认 asks again', askedAgain)
  check(
    'and the summary reports the downgrade',
    (await provider.getSession(opened.id))?.approvalPolicy === 'on-request',
    String((await provider.getSession(opened.id))?.approvalPolicy),
  )
  if (downgraded) await provider.answerApproval(downgraded.requestId, 'accept')
  await waitFor(() => of(since(mark), 'turn.completed').length > 0, 180_000, 'the downgraded turn to finish', false)

  // Back up to 完全访问, and left there on purpose: this session is what phase 7
  // restarts a provider against, and what it must come back as. Toggling down and
  // then up is also the honest shape of the thing — the remembered value has to
  // follow the LATEST choice, so a "remember the first one" bug would pass every
  // check above and still be wrong.
  mark = events.length
  await provider.startTurn(opened.id, [{ type: 'text', text: 'Reply with the single word DONE and nothing else.' }], {
    sandbox: 'danger-full-access',
    approvalPolicy: 'never',
  })
  await waitFor(() => of(since(mark), 'turn.completed').length > 0, 180_000, 'the re-granted turn to finish')
  check(
    'the last choice wins, not the first',
    (await provider.getSession(opened.id))?.approvalPolicy === 'never',
    String((await provider.getSession(opened.id))?.approvalPolicy),
  )

  rmSync(openScratch, { force: true })
  return opened
}

export async function runAbandonedApprovalPhase(h: TestHarness): Promise<void> {
  const { provider, events, check, since, of, waitFor } = h
  // ------------------------- 3e. an approval its turn walked away from
  /**
   * The stuck-sheet bug, as it was reported: a turn ends — interrupted, or its
   * child dies — while an approval is up. Nothing else ever settles that callback,
   * so the sheet stays on screen, comes back on every reload (the hub re-serves
   * its pending map to each new client), and cannot be dismissed, because a sheet
   * is deliberately not dismissable. The session also keeps reporting
   * `waitingApproval`, and so keeps the attention badge, for the rest of the
   * process's life.
   *
   * `#settleApprovals` is the fix, and it has three callers on purpose — the
   * abort signal, the frame loop's `finally`, and `stop()`. This phase drives the
   * first two at once, which is the realistic case: the user hits stop while the
   * sheet is still on screen.
   */
  console.log('\n=== 3e. an approval its turn walked away from ===')
  const abandoned = path.join(process.cwd(), 'apps', 'server', 'scripts', '.abandoned-probe.txt')
  rmSync(abandoned, { force: true })

  const teardown = await provider.createSession({
    cwd: process.cwd(),
    model: 'haiku',
    sandbox: 'workspace-write',
    approvalPolicy: 'on-request',
  })
  const mark = events.length
  const teardownTurn = await provider.startTurn(teardown.id, [
    {
      type: 'text',
      text: `Use the Write tool to create the file at exactly this path: ${abandoned}\nIts contents should be the single line: never\nThen reply DONE.`,
    },
  ])
  await waitFor(() => of(since(mark), 'approval.requested').length > 0, 120_000, 'an approval to abandon')

  const abandonedRequest = of(since(mark), 'approval.requested')[0]?.approval
  check('an approval is outstanding', Boolean(abandonedRequest), abandonedRequest?.title ?? 'none')
  check(
    'the session reports itself as waiting on a human',
    (await provider.getSession(teardown.id))?.status === 'waitingApproval',
    String((await provider.getSession(teardown.id))?.status),
  )

  await provider.interrupt(teardown.id, teardownTurn.turnId)
  await waitFor(() => of(since(mark), 'turn.completed').length > 0, 60_000, 'the interrupted turn to close')

  // The point of the phase: a RESOLVED event, not merely a dropped map entry.
  // The hub's pending map — and the sheet on the phone — only clear on this
  // event.
  const settled = await waitFor(
    () => of(since(mark), 'approval.resolved').some((e) => e.requestId === abandonedRequest?.requestId),
    30_000,
    'the abandoned approval to be resolved',
    false,
  )
  check('the abandoned approval is resolved, not just dropped', settled)
  check('it is gone from the pending set', provider.pendingApprovalsFor(teardown.id).length === 0)
  check(
    'answering it afterwards fails loudly',
    await rejects(() => provider.answerApproval(abandonedRequest?.requestId ?? 'none', 'accept')),
  )
  check(
    'the session comes back to idle instead of staying in waitingApproval',
    (await provider.getSession(teardown.id))?.status === 'idle',
    String((await provider.getSession(teardown.id))?.status),
  )
  check('the write it was asking about never happened', !existsSync(abandoned), abandoned)
  rmSync(abandoned, { force: true })
}
