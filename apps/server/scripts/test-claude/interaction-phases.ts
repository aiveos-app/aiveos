import { existsSync, rmSync } from 'node:fs'
import path from 'node:path'
import type { ApprovalRequest } from '@aiveos/protocol'
import { type TestHarness, textsOf } from './harness.js'

export async function runAskUserQuestionPhase(h: TestHarness): Promise<void> {
  const { provider, events, check, since, of, waitFor } = h
  // ---------------------------------------------- 3c. the agent asks a question
  /**
   * The bug this phase exists for, reported from the phone as "claude 确实 askuser
   * 问题": AskUserQuestion arrives through `canUseTool` like any other tool, and
   * the sheet offered 允许 / 拒绝. Allowing it resolved `{behavior:'allow'}` with
   * the input untouched, and the CLI then reported to the model, verbatim:
   *
   *   The user did not answer the questions.
   *
   * So the phone could dismiss the question but never answer it. The answer
   * travels inside the input (`updatedInput.answers`) — the only channel the tool
   * reads — which is what this phase proves against the real CLI: the model must
   * come back with the colour the test chose, not with a shrug.
   *
   * The sheet's own shape is pinned too, because it is what the phone switches on
   * to know it is looking at a form: type `userInput`, structured questions, and
   * no `acceptForSession` (there is no "always allow" for a question).
   */
  console.log('\n=== 3c. the agent asks a question and the phone answers it ===')
  const asking = await provider.createSession({
    cwd: process.cwd(),
    model: 'haiku',
    sandbox: 'workspace-write',
    approvalPolicy: 'on-request',
  })
  let mark = events.length
  await provider.startTurn(asking.id, [
    {
      type: 'text',
      text:
        'Use the AskUserQuestion tool to ask me which of two colours I prefer, offering exactly ' +
        'the options Red and Blue in one single-choice question. Once you have my answer, reply ' +
        'with exactly one line: COLOUR=<the option I picked>. Do not use any other tool.',
    },
  ])

  await waitFor(
    () => of(since(mark), 'approval.requested').length > 0,
    120_000,
    'a question to reach canUseTool',
    false,
  )
  const question: ApprovalRequest | undefined = of(since(mark), 'approval.requested')[0]?.approval
  check('a question reaches the phone as an approval', Boolean(question), question?.title)
  if (question) {
    check('and it is typed as a question, not as a permission', question.type === 'userInput', question.type)
    check(
      'the raw questions JSON is not also dumped as the detail',
      question.detail === undefined,
      String(question.detail).slice(0, 60),
    )
    check(
      'the options arrive structured, so the phone can render a form',
      question.questions?.[0]?.options.map((o) => o.label).join(',') === 'Red,Blue',
      JSON.stringify(question.questions?.[0]?.options.map((o) => o.label)),
    )
    check(
      'there is no "always allow" for a question',
      question.availableDecisions.join(',') === 'accept,decline,cancel',
      question.availableDecisions.join(','),
    )

    // Blue is options[1]: picking the SECOND option means a bug that answers with
    // options[0] — the obvious way to get this wrong — cannot pass.
    await provider.answerApproval(question.requestId, 'accept', [['Blue']])
    await waitFor(() => of(since(mark), 'turn.completed').length > 0, 180_000, 'the answered turn to finish')

    const answerItems = of(since(mark), 'item.completed')
      .map((e) => e.item)
      .filter(Boolean)
    const answerEvent = textsOf(answerItems).join('\n')
    check(
      'the model receives the choice the user made',
      /COLOUR=Blue/.test(answerEvent),
      answerEvent.match(/COLOUR=[^\s]*/)?.[0] ?? answerEvent.slice(0, 120),
    )
    check(
      'and it does not report the question as unanswered',
      !/did not answer/i.test(answerEvent),
      answerEvent.slice(0, 120),
    )
  }

  // An answer that does not line up must not silently become an allow — that is
  // the original bug wearing a different hat. Declining is visible to the model.
  const incomplete = await provider.createSession({
    cwd: process.cwd(),
    model: 'haiku',
    sandbox: 'workspace-write',
    approvalPolicy: 'on-request',
  })
  mark = events.length
  await provider.startTurn(incomplete.id, [
    {
      type: 'text',
      text:
        'Use the AskUserQuestion tool to ask me which of two colours I prefer, offering exactly ' +
        'the options Red and Blue. Then reply with exactly one line: COLOUR=<the option I picked>.',
    },
  ])
  const second = await waitFor(
    () => of(since(mark), 'approval.requested').length > 0,
    120_000,
    'a second question',
    false,
  )
  const secondQuestion: ApprovalRequest | undefined = of(since(mark), 'approval.requested')[0]?.approval
  if (secondQuestion) {
    check('a question exists to answer badly', secondQuestion.questions?.[0]?.question !== undefined)
    // `accept` with nothing attached: exactly what the old sheet sent.
    await provider.answerApproval(secondQuestion.requestId, 'accept')
    await waitFor(() => of(since(mark), 'turn.completed').length > 0, 180_000, 'the unanswered turn to finish', false)
    // Asserting on the tool result rather than on what the model says next: a
    // denied question leaves the model free to guess a colour out loud, and a
    // check that fails when it does would be reporting the wrong thing. Our own
    // decline message is the deterministic part.
    const answered = await provider.getTranscript(incomplete.id)
    const toolOutput = (answered?.turns ?? [])
      .flatMap((t) => t.items)
      .map((i) => (i.kind === 'tool' ? i.output : ''))
      .join('\n')
    check(
      'an accept with no answers is declined, not turned into a silent allow',
      /not answered from AiveOS/.test(toolOutput),
      toolOutput.slice(0, 160) || '(no tool output)',
    )
  } else if (!second) {
    check('a second question was asked', false, 'no approval.requested')
  }
}

export async function runAutoPermissionPhase(h: TestHarness): Promise<void> {
  const { provider, events, check, since, of, waitFor } = h
  // ------------------------------------------------------- 3d. 自动判断 (auto)
  /**
   * The fourth rung, and the only one with no equivalent in the other backend:
   * `approvalPolicy: 'auto'` is Claude's `permissionMode: 'auto'`, where the CLI
   * runs its own classifier and reaches the phone only when it cannot decide.
   *
   * What is pinned here was measured rather than documented — under auto,
   * `canUseTool` is not called for a workspace-internal write, the action just
   * happens. So the pair of checks that matter is "no sheet" AND "the file is
   * really there": auto also BLOCKS silently when the classifier fails, and that
   * leaves no file behind, so either check alone would pass on the wrong outcome.
   *
   * The last step is 3b's anti-stickiness check re-run on this rung. A rung that
   * becomes sticky in the wrong direction is the same class of bug as 完全访问
   * doing so — and this is the turn that goes through `options.resume`, which the
   * manual probes never exercised.
   */
  console.log('\n=== 3d. 自动判断 runs the CLI classifier instead of asking the phone ===')
  const autoScratch = path.join(process.cwd(), 'apps', 'server', 'scripts', '.auto-probe.txt')
  rmSync(autoScratch, { force: true })

  const auto = await provider.createSession({
    cwd: process.cwd(),
    model: 'haiku',
    sandbox: 'workspace-write',
    approvalPolicy: 'auto',
  })
  check(
    'a session created on 自动判断 reports 自动判断',
    auto.sandbox === 'workspace-write' && auto.approvalPolicy === 'auto',
    `${auto.sandbox}/${auto.approvalPolicy}`,
  )

  let mark = events.length
  await provider.startTurn(
    auto.id,
    [
      {
        type: 'text',
        text: `Use the Write tool to create the file at exactly this path: ${autoScratch}\nIts contents should be the single line: auto\nThen reply DONE.`,
      },
    ],
    { sandbox: auto.sandbox ?? undefined, approvalPolicy: auto.approvalPolicy ?? undefined },
  )
  await waitFor(() => of(since(mark), 'turn.completed').length > 0, 180_000, 'the auto turn to finish')
  const autoApprovals = of(since(mark), 'approval.requested').length
  check('自动判断 raises no approval sheet', autoApprovals === 0, `${autoApprovals} requests`)
  check('and the turn completed', of(since(mark), 'turn.completed')[0]?.status === 'completed')
  check('the write really happened, rather than being silently blocked', existsSync(autoScratch))

  mark = events.length
  await provider.startTurn(
    auto.id,
    [
      {
        type: 'text',
        text: `Use the Write tool to create the file at exactly this path: ${autoScratch}\nIts contents should be the single line: again\nThen reply DONE.`,
      },
    ],
    { sandbox: 'workspace-write', approvalPolicy: 'on-request' },
  )
  const autoAskedBack = await waitFor(
    () => of(since(mark), 'approval.requested').length > 0,
    120_000,
    'the turn after 自动判断 to ask',
    false,
  )
  check('switching back to 按需确认 asks again', autoAskedBack)
  check(
    'and the summary reports the downgrade',
    (await provider.getSession(auto.id))?.approvalPolicy === 'on-request',
    String((await provider.getSession(auto.id))?.approvalPolicy),
  )
  const autoBack = of(since(mark), 'approval.requested')[0]?.approval
  if (autoBack) await provider.answerApproval(autoBack.requestId, 'accept')
  await waitFor(() => of(since(mark), 'turn.completed').length > 0, 180_000, 'the post-auto turn to finish', false)

  rmSync(autoScratch, { force: true })
}
