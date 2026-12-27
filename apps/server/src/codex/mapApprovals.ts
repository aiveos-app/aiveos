/**
 * Translation layer: Codex approval & user-input requests -> normalized
 * `ApprovalRequest` and wire response encoding.
 */
import type { ApprovalQuestion, ApprovalRequest } from '@aiveos/protocol'

/**
 * Build the normalized approval request shown in the UI.
 *
 * `availableDecisions` is experimental-gated; when the server omits it we fall
 * back to the full set (the UI still lets the user pick).
 */
export function normalizeApproval(method: string, params: any): ApprovalRequest {
  const base = {
    requestId: '', // filled in by the caller, which owns the JSON-RPC id
    threadId: params.threadId,
    turnId: params.turnId,
    itemId: params.itemId,
  }

  if (method === 'item/commandExecution/requestApproval') {
    const command: string = params.command ?? params.reason ?? ''
    return {
      ...base,
      type: 'command',
      title: params.reason ? `Approve: ${params.reason}` : 'Approve command',
      detail: command,
      cwd: params.cwd ?? null,
      reason: params.reason ?? null,
      availableDecisions: decisionList(params.availableDecisions, ['accept', 'acceptForSession', 'decline', 'cancel']),
    }
  }

  if (method === 'item/fileChange/requestApproval') {
    return {
      ...base,
      type: 'fileChange',
      title: params.reason ? `Approve file changes: ${params.reason}` : 'Approve file changes',
      detail: params.grantRoot ? `Write access under ${params.grantRoot}` : undefined,
      cwd: params.grantRoot ?? null,
      reason: params.reason ?? null,
      availableDecisions: decisionList(params.availableDecisions, ['accept', 'acceptForSession', 'decline', 'cancel']),
    }
  }

  if (method === 'item/permissions/requestApproval') {
    return {
      ...base,
      type: 'permissions',
      title: params.reason ?? 'Additional permissions requested',
      detail: params.permissions ? JSON.stringify(params.permissions, null, 2) : undefined,
      cwd: params.cwd ?? null,
      reason: params.reason ?? null,
      availableDecisions: ['accept', 'decline'],
    }
  }

  if (method === 'item/tool/requestUserInput') {
    const questions = questionsFor(params)
    return {
      ...base,
      // `userInput` + `questions` is the same pair Claude emits for its
      // AskUserQuestion, and it is what switches the phone's sheet from a
      // verdict card to a form. `questions` is omitted when the payload cannot
      // be read, which falls the sheet back to the ordinary card rather than
      // rendering a form nobody can submit.
      type: 'userInput',
      title: questions?.[0]?.question ?? 'The agent needs input',
      detail: questions ? undefined : questionsDetail(params),
      // No `acceptForSession`: "always allow" is a rule about a tool, and there
      // is no rule to install — the next question is a different question.
      availableDecisions: ['accept', 'decline', 'cancel'],
      questions,
    }
  }

  return {
    ...base,
    type: 'other',
    title: `Approval requested (${method})`,
    availableDecisions: ['accept', 'decline'],
  }
}

/**
 * Read `item/tool/requestUserInput`'s questions into the protocol's shape.
 *
 * The wire's own shape (`ToolRequestUserInputQuestion`) is close but not the
 * same: options are optional there and every question carries an `id`, while
 * the protocol's form has no id — the phone answers positionally and only the
 * provider knows what each position is called on the wire (see
 * `PendingApproval.questionIds`).
 *
 * `undefined` when there is nothing a form could render, so the caller falls
 * back to the ordinary approval card. That is a deliberate refusal to guess:
 * a form with an option list that cannot satisfy its own submit button is worse
 * than a card showing the raw payload.
 */
export function questionsFor(params: any): ApprovalQuestion[] | undefined {
  const raw = params?.questions
  if (!Array.isArray(raw) || raw.length === 0) return undefined

  const questions: ApprovalQuestion[] = []
  for (const item of raw) {
    const q = item as Record<string, any> | null
    const question = typeof q?.question === 'string' ? q.question.trim() : ''
    if (!question) return undefined

    const options = (Array.isArray(q?.options) ? q.options : [])
      .map((o: any) => ({
        label: typeof o?.label === 'string' ? o.label.trim() : '',
        description: typeof o?.description === 'string' ? o.description : undefined,
      }))
      .filter((o) => o.label)
    // Same floor as the Claude side: one option is not a question, and zero is
    // a question with no way to answer it. A secret question (`isSecret`) is
    // expected to arrive without options and lands here on purpose.
    if (options.length < 2) return undefined

    questions.push({
      question,
      header: typeof q?.header === 'string' && q.header.trim() ? q.header.trim() : undefined,
      options,
    })
  }
  return questions
}

/**
 * Encode the phone's choices for `ToolRequestUserInputResponse`, or `null` when
 * they do not line up.
 *
 * `null` is a refusal to guess, exactly as on the Claude side: an answer that is
 * incomplete or over-long is no answer at all rather than the first plausible
 * thing in the list. The caller answers the request with an empty map in that
 * case — the request has to be answered either way, or the turn hangs.
 *
 * The pairing is positional because the protocol's question shape carries no
 * id; `questionIds` is what the provider kept from the original payload.
 */
export function answersForQuestions(
  questionIds: string[],
  answers: string[][] | undefined,
): Record<string, { answers: string[] }> | null {
  if (!Array.isArray(answers) || answers.length !== questionIds.length) return null

  const out: Record<string, { answers: string[] }> = {}
  for (const [i, id] of questionIds.entries()) {
    if (!id) return null
    const picked = (Array.isArray(answers[i]) ? answers[i] : [])
      .filter((label): label is string => typeof label === 'string')
      .map((label) => label.trim())
      .filter(Boolean)
    if (picked.length === 0) return null
    out[id] = { answers: picked }
  }
  return out
}

/** The raw question text, for the fallback card that could not build a form. */
function questionsDetail(params: any): string {
  const raw = Array.isArray(params?.questions) ? params.questions : []
  return raw.map((q: any) => (typeof q?.question === 'string' ? q.question : JSON.stringify(q))).join('\n')
}

/**
 * The server's list is authoritative but can contain object forms
 * (`acceptWithExecpolicyAmendment`) that the mobile UI does not render yet.
 * Keep only the plain string decisions we support, preserving server order.
 */
function decisionList(fromServer: unknown, fallback: string[]): any[] {
  if (!Array.isArray(fromServer) || fromServer.length === 0) return fallback
  const plain = fromServer.filter((d) => typeof d === 'string')
  return plain.length ? plain : fallback
}
