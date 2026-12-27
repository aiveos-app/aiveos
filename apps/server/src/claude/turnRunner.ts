/**
 * Turn execution, steering, interruption, subprocess spawning, and queue
 * pumping for `ClaudeProvider`.
 */
import { randomUUID } from 'node:crypto'
import { query } from '@anthropic-ai/claude-agent-sdk'
import type { Options, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import type { AgentInput } from '@aiveos/protocol'
import { claudeProfileOptions } from '../agents/profileRuntime.js'
import { capImages } from '../images/store.js'
import { ProviderDispatchRejectedError, type TurnOptions } from '../providers/types.js'
import { requestApproval, settleApprovals } from './approvalFlow.js'
import {
  dispatchUuid,
  effectivePermissionMode,
  requireLiveSession,
  startupFailureMessage,
  steerUuidPrefix,
  storeSessionImages,
  type ClaudeContext,
  type LiveSession,
  type PendingPush,
} from './liveState.js'
import { resultEchoes } from './mapClaudeEvents.js'
import { needsDangerousAck, permissionModeFor } from './permission.js'
import { autoCompactWindowFor, effortLevel, guessedContextWindowForModel, withTimeout } from './runtime.js'
import { noteCommands } from './summaryHelpers.js'
import { TurnInput } from './turnInput.js'

export async function startClaudeTurn(
  ctx: ClaudeContext,
  sessionId: string,
  rawInput: AgentInput[],
  opts?: TurnOptions,
): Promise<{ turnId: string; nativeAccepted?: boolean }> {
  const session = ctx.sessions.get(sessionId)
  if (!session) {
    const message = `unknown session ${sessionId}`
    throw opts?.dispatchId ? new ProviderDispatchRejectedError(message) : new Error(message)
  }
  // Trimmed once, at the one point this provider's turns all funnel through,
  // so the CLI, the transcript's echo and the image store cannot disagree
  // about how many pictures the message had.
  const input = capImages(rawInput)
  // Truthy, not `!== undefined`, matching Codex: an empty value means "no
  // opinion, keep what this session is already on" rather than "clear it".
  // The composer sends `turnModel || undefined`, so a session that never
  // touched the picker does not overwrite a remembered choice with nothing.
  if (opts?.model) {
    if (opts.model !== session.model) session.contextWindow = undefined
    session.model = opts.model
    if (!session.contextWindow) session.contextWindow = ctx.profileContextWindow(session.model)
  }
  if (opts?.effort) session.effort = opts.effort
  if (opts?.sandbox || opts?.approvalPolicy) {
    session.permissionMode = effectivePermissionMode(permissionModeFor(opts.sandbox, opts.approvalPolicy))
  }
  // Written here rather than on every frame: this is the one moment these
  // three are decided, and it costs one small file write per turn. The gate is
  // `opts`, not `session` — a turn that carried no opinion must not overwrite
  // what this session was told earlier with a value it happened to inherit.
  if (opts?.model || opts?.effort || opts?.sandbox || opts?.approvalPolicy) {
    ctx.prefs.set(session.id, {
      model: session.model ?? undefined,
      effort: session.effort ?? undefined,
      permissionMode: session.permissionMode,
    })
  }

  const text = input
    .filter((i): i is { type: 'text'; text: string } => i.type === 'text')
    .map((i) => i.text)
    .join('\n\n')

  const commandUuid = opts?.dispatchId ? dispatchUuid(sessionId, opts.dispatchId) : randomUUID()
  const { turnId, started } = session.mapper.beginTurn(text, commandUuid, storeSessionImages(ctx.images, input))
  // Newest turn wins, queued or not: `getTranscript` appends exactly this
  // turn from live state and cuts the replay where it begins.
  session.lastTurn = { turnId, commandUuid, status: 'inProgress', startedAt: Date.now(), completedAt: null }
  session.updatedAt = Date.now()

  const push: PendingPush = {
    turnId,
    commandUuid,
    input,
    turnInput: input,
    lessonContext: opts?.lessonContext,
    handoffContext: opts?.handoffContext,
    dispatchId: opts?.dispatchId,
    onDispatchAccepted: opts?.onDispatchAccepted,
    onDispatchRejected: opts?.onDispatchRejected,
  }
  if (started) {
    try {
      spawnClaudeTurn(ctx, session, push)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      session.mapper.finish('failed', message, turnId)
      if (!opts?.dispatchId) throw err
      throw new ProviderDispatchRejectedError(message, { cause: err })
    }
  } else {
    // An explicit second `startTurn` means "another task", not "interject":
    // it waits for its own subprocess and its own turn. (The composer never
    // sends this while a turn runs — it sends `steer`, which folds into the
    // live stream instead; this path is for a client that missed that
    // distinction or raced the turn's end.)
    session.pending.push(push)
  }
  return opts?.dispatchId ? { turnId, nativeAccepted: false } : { turnId }
}

export async function steerClaudeTurn(
  ctx: ClaudeContext,
  sessionId: string,
  _turnId: string,
  rawInput: AgentInput[],
): Promise<void> {
  const session = requireLiveSession(ctx, sessionId)
  const input = capImages(rawInput)
  const text = input
    .filter((i): i is { type: 'text'; text: string } => i.type === 'text')
    .map((i) => i.text)
    .join('\n\n')
  const imageIds = storeSessionImages(ctx.images, input)

  // A live subprocess has an OPEN stdin stream (see `spawnClaudeTurn`), so the
  // message can go into the turn that is already running. The CLI delivers
  // it to the model at the next boundary inside that turn; one `result`
  // closes both. A tool call already in flight is NOT cancelled — the model
  // only sees the message once that tool returns — which is the same
  // guarantee Codex's `turn/steer` gives.
  const run = session.run
  if (run?.accepting) {
    const random = randomUUID()
    const steerUuid = run.managed ? steerUuidPrefix(run.commandUuid) + random.slice(24) : random
    const folded = session.mapper.interject(text, steerUuid, imageIds)
    if (folded.folded) {
      run.input.push(steerUuid, input)
      run.uuids.add(steerUuid)
      session.updatedAt = Date.now()
      return
    }
  }

  // No live stream: the result has landed, the process is between turns, or
  // it died. Queue the message as its own next turn, exactly as before.
  const commandUuid = randomUUID()
  const next = session.mapper.beginTurn(text, commandUuid, imageIds)
  session.lastTurn = {
    turnId: next.turnId,
    commandUuid,
    status: 'inProgress',
    startedAt: Date.now(),
    completedAt: null,
  }
  session.pending.push({ turnId: next.turnId, commandUuid, input, turnInput: input })
  // `session.run` may still be draining the previous turn's final frames. In
  // that case `pumpClaudeQueue` starts this one from the consume loop's
  // `finally`; spawning here would overwrite `run` under the old process.
  if (next.started && !session.run) {
    const push = session.pending.pop()!
    spawnClaudeTurn(ctx, session, push)
  }
  // `_turnId` is deliberately unused rather than checked. It exists so a
  // client can name the turn it is steering, but a phone that steers a
  // heartbeat after the turn ended would then get an error instead of having
  // its message delivered — and delivering it is what the user meant.
}

export async function interruptClaudeTurn(ctx: ClaudeContext, sessionId: string, turnId: string): Promise<void> {
  const session = requireLiveSession(ctx, sessionId)
  const run = session.run

  if (!run || (turnId && run.turnId !== turnId && session.pending.some((p) => p.turnId === turnId))) {
    // Drop any queued turn for this id so the provider queue and mapper stay in sync.
    session.pending = session.pending.filter((p) => p.turnId !== turnId)
    session.mapper.cancelQueuedTurn(turnId)
    return
  }

  session.mapper.markInterrupted(run.turnId)
  try {
    await run.query.interrupt()
  } catch (err) {
    // If the process already died there is nothing to interrupt; the
    // consume loop's error path will close the turn.
    ctx.log(`interrupt failed for ${sessionId}: ${(err as Error).message}`)
  }
  run.interrupted = true
}

/** Start the subprocess for one turn and pump its frames into the mapper. */
function spawnClaudeTurn(ctx: ClaudeContext, session: LiveSession, push: PendingPush): void {
  const effort = effortLevel(session.effort)
  // The observed window is authoritative. Before the first result of a
  // resumed session there is none, so fall back to the catalogue's `[1m]`
  // marker; otherwise the CLI's own policy applies.
  const resolvedModel = ctx.resolvedModels.get(session.model ?? 'default')
  const autoCompactWindow = autoCompactWindowFor(session.contextWindow ?? guessedContextWindowForModel(resolvedModel))
  const sessionMcp = ctx.resolveSessionMcp?.(session.id)
  const options: Options = {
    ...ctx.baseOptions(session.cwd, session.started ? undefined : push.lessonContext),
    ...(sessionMcp
      ? {
          mcpServers: {
            [sessionMcp.name]: {
              type: 'http',
              url: sessionMcp.url,
              ...(sessionMcp.headers ? { headers: sessionMcp.headers } : {}),
            },
          },
          // Isolated Bot sessions are read-only coordinators: block local file edits
          // and shell execution so tasks are delegated to authorized sessions via MCP.
          disallowedTools: ['Bash', 'Edit', 'Write', 'NotebookEdit'],
        }
      : {}),
    // Keep auto-compaction explicitly on. The CLI's default is not reliable
    // for proxy models such as DeepSeek 1M: whether compaction is considered
    // enabled depends on the model catalogue the CLI has, and an unknown
    // model can reach the API's hard limit without ever compacting. Once a
    // result has told us the window, size the trigger with 20% headroom;
    // before that, leave the window to the CLI's own policy.
    settings: {
      ...claudeProfileOptions(ctx.connection?.()).settings,
      autoCompactEnabled: true,
      ...(autoCompactWindow ? { autoCompactWindow } : {}),
    },
    permissionMode: session.permissionMode,
    // Straight through to the SDK's own control. Until this line existed the
    // picker was decorative on this provider: `opts.effort` was accepted by
    // `startTurn` and then read nowhere, so every turn ran on the model's
    // default while the phone showed the level the user had chosen.
    ...(effort ? { effort } : {}),
    ...(needsDangerousAck(session.permissionMode) ? { allowDangerouslySkipPermissions: true } : {}),
    // The first turn NAMES the session with the UUID we minted; every later
    // turn resumes it. Driving this off `started` rather than off frame
    // history matters: a session loaded from disk has no frames here but
    // must still resume.
    ...(session.started ? { resume: session.id } : { sessionId: session.id }),
    ...(session.model ? { model: session.model } : {}),
    // Passed unconditionally, including under 完全访问, where the SDK ignores
    // it and says so on stderr (`CLAUDE_SDK_CAN_USE_TOOL_SHADOWED`): in
    // `bypassPermissions` every tool call is auto-approved before the callback
    // is consulted. Dropping it there would save that one warning line and
    // nothing else, at the cost of a second code path through the one place
    // in this app that hands a phone an unattended machine. The mode is
    // re-read per turn, so a turn that downgrades needs the callback in place
    // anyway.
    canUseTool: (toolName, toolInput, o) => requestApproval(ctx, session, push.turnId, toolName, toolInput, o),
  }

  // The input stream stays OPEN for the whole turn. That is what gives this
  // provider mid-turn steering: `steer` pushes another user message into it
  // and the CLI folds that message into the running turn (one result). A
  // generator that yields once and closes — what this used to be — closes
  // the CLI's stdin immediately and makes that impossible.
  const input = new TurnInput()
  input.push(push.commandUuid, push.input)

  if (push.handoffContext) {
    const additionalContext = push.handoffContext
    let delivered = false
    options.hooks = {
      ...options.hooks,
      UserPromptSubmit: [
        ...(options.hooks?.UserPromptSubmit ?? []),
        {
          hooks: [
            async (hook) => {
              if (delivered || hook.hook_event_name !== 'UserPromptSubmit') return {}
              if (hook.source && hook.source !== 'sdk' && hook.source !== 'user') return {}
              delivered = true
              return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext } }
            },
          ],
        },
      ],
    }
  }

  // Keep managed input out of the SDK until the child answers the startup handshake.
  // A failed handshake then proves that this message never left the Runner.
  let allowInput: ((ready: boolean) => void) | undefined
  const startup = push.dispatchId
    ? new Promise<boolean>((resolve) => {
        allowInput = resolve
      })
    : undefined
  async function* managedInput(): AsyncGenerator<SDKUserMessage> {
    if (await startup) yield* input
  }
  const wasStarted = session.started
  const q = query({ prompt: startup ? managedInput() : input, options })
  session.started = true
  session.run = {
    turnId: push.turnId,
    commandUuid: push.commandUuid,
    query: q,
    interrupted: false,
    input,
    managed: Boolean(push.dispatchId),
    uuids: new Set([push.commandUuid]),
    accepting: true,
  }

  void (async () => {
    let awaitingStartup = Boolean(startup)
    let rejection: string | undefined
    try {
      if (startup) {
        await withTimeout(q.initializationResult(), 60_000)
        if (session.run?.turnId !== push.turnId) return
        awaitingStartup = false
        allowInput?.(true)
      }
      for await (const msg of q as AsyncGenerator<SDKMessage>) {
        recordDispatch(ctx, session.id, push, msg)
        if (msg.type === 'system' && (msg as any).subtype === 'init') {
          session.sawInit = true
          const version = (msg as any).claude_code_version
          if (version) ctx.setCliVersion(version)
          noteCommands(ctx, session, msg)
        }
        // Once the result has detached this subprocess from the logical
        // session, late drain frames (for example a background-task
        // notification) must not be attributed to whichever newer turn the
        // mapper is currently rendering.
        if (!session.draining.has(push.turnId)) session.mapper.handle(msg)
        // The result ends this subprocess's one turn. Close stdin so the CLI
        // exits and `pumpClaudeQueue` can start anything queued behind it;
        // `accepting` goes false first so a steer racing this frame is queued
        // instead of written into a stream that is about to end.
        //
        // Only a result that echoes a uuid this run sent ends it. On resume
        // the CLI first drains queued `<task-notification>` events as its own
        // synthetic turn and writes that turn's result BEFORE the real one;
        // treating it as the end froze the real turn: `draining` then muted
        // every later frame, so the phone sat on "inProgress" with only the
        // user's bubble while the answer was written to the JSONL.
        if (msg.type === 'result' && session.run?.turnId === push.turnId) {
          const finishedRun = session.run
          const echoes = resultEchoes(msg)
          const ours = echoes.some((uuid) => finishedRun.uuids.has(uuid))
          // A result naming no send at all is still ours when it reports a
          // failure (API error / zeroed startup result); a SUCCESSFUL one is
          // a synthetic turn the CLI minted for itself.
          if (ours || (echoes.length === 0 && Boolean((msg as any).is_error))) {
            finishedRun.accepting = false
            // The logical turn is complete even if its subprocess is still
            // draining a background child. Free `run` so the queue can move.
            session.run = null
            session.draining.set(push.turnId, finishedRun)
            input.close()
            pumpClaudeQueue(ctx, session)
          }
        }
        session.updatedAt = Date.now()
      }
    } catch (err) {
      // A subprocess that dies mid-turn must still close its turn, or the
      // phone sits on "运行中" forever with a stop button that does nothing.
      const message = err instanceof Error ? err.message : String(err)
      ctx.log(`claude turn failed for ${session.id}: ${message}`)
      if (awaitingStartup && session.run?.turnId === push.turnId) {
        session.started = wasStarted
        rejection = startupFailureMessage(err)
      }
      session.mapper.finish('failed', rejection ?? message, push.turnId)
    } finally {
      // Idempotent after result/catch; a clean EOF without result is still a failure.
      session.mapper.finish('failed', '代理进程提前退出，未返回执行结果。', push.turnId)
      allowInput?.(false)
      input.close()
      if (session.run?.turnId === push.turnId) session.run = null
      session.draining.delete(push.turnId)
      settleApprovals(ctx, session, push.turnId, 'The turn ended before this was answered.')
      if (awaitingStartup) {
        try {
          q.close()
        } catch {
          // The failed startup may have already closed the child.
        }
      }
      if (rejection) {
        try {
          push.onDispatchRejected?.(rejection)
        } catch (err) {
          ctx.log(`claude could not record dispatch rejection: ${String(err)}`)
        }
      }
      pumpClaudeQueue(ctx, session)
    }
  })()
}

function recordDispatch(ctx: ClaudeContext, sessionId: string, push: PendingPush, msg: SDKMessage): void {
  if (!push.dispatchId) return
  if (msg.type !== 'assistant' && msg.type !== 'stream_event' && msg.type !== 'result') return
  // The SDK can also echo the supplied UUID on a synthetic delivery failure.
  if ((msg.type === 'result' && msg.is_error) || (msg.type === 'assistant' && msg.error)) return
  if (!resultEchoes(msg).includes(push.commandUuid)) return
  const key = `${sessionId}:${push.commandUuid}`
  if (ctx.acceptedDispatches.has(key)) return
  if (ctx.acceptedDispatches.size >= 256) {
    const oldest = ctx.acceptedDispatches.values().next().value
    if (oldest) ctx.acceptedDispatches.delete(oldest)
  }
  ctx.acceptedDispatches.add(key)
  try {
    push.onDispatchAccepted?.(push.turnId)
  } catch (err) {
    ctx.log(`claude could not record dispatch receipt: ${String(err)}`)
  }
}

/** Start the next queued turn, if the previous one has finished. */
function pumpClaudeQueue(ctx: ClaudeContext, session: LiveSession): void {
  if (session.run?.accepting) return
  const next = session.pending.shift()
  if (!next) return
  spawnClaudeTurn(ctx, session, next)
}
