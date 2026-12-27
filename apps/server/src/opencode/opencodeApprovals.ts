import type { ApprovalDecision } from '@aiveos/protocol'
import { UnknownApprovalError } from '../providers/types.js'
import { OpencodeHttpError } from './client.js'
import { ensureOpencodeService } from './opencodeReplay.js'
import { requireClient, type OpencodeState } from './opencodeShared.js'
import { interruptOpencodeTurn } from './opencodeTurns.js'

export async function answerOpencodeApproval(
  state: OpencodeState,
  requestId: string,
  decision: ApprovalDecision,
  answers?: string[][],
): Promise<void> {
  const entry = state.mapper.pending(requestId)
  if (!entry) throw new UnknownApprovalError(requestId)
  await ensureOpencodeService(state)
  if (entry.kind === 'permission') {
    const id = requestId.slice('opencode:permission:'.length)
    const reply = state.mapper.permissionReply(decision)
    try {
      await requireClient(state).post(
        `/api/session/${encodeURIComponent(entry.sessionID)}/permission/${encodeURIComponent(id)}/reply`,
        { decision: reply },
      )
    } catch (err) {
      if (err instanceof OpencodeHttpError && err.status === 404) {
        state.mapper.resolve(requestId)
        throw new UnknownApprovalError(requestId)
      }
      throw err
    }
    state.mapper.resolve(requestId)
    if (decision === 'cancel') await interruptOpencodeTurn(state, entry.sessionID, '').catch(() => undefined)
    return
  }

  if (decision !== 'accept') {
    // Forms have no "reject and continue" in the API. Stop the turn so the
    // sheet does not leave the agent blocked on an answer it will never get.
    await interruptOpencodeTurn(state, entry.sessionID, '').catch(() => undefined)
    state.mapper.resolve(requestId)
    return
  }

  const answer = state.mapper.formAnswer(requestId, answers)
  const id = requestId.slice('opencode:form:'.length)
  try {
    await requireClient(state).post(
      `/api/session/${encodeURIComponent(entry.sessionID)}/form/${encodeURIComponent(id)}/reply`,
      { answer },
    )
  } catch (err) {
    if (err instanceof OpencodeHttpError && err.status === 404) {
      state.mapper.resolve(requestId)
      throw new UnknownApprovalError(requestId)
    }
    throw err
  }
  state.mapper.resolve(requestId)
}
