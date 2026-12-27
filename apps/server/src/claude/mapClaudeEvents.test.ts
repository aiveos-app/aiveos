/**
 * Tests for the Claude Agent SDK -> AgentEvent translation layer (turn
 * lifecycle and streaming text/reasoning).
 *
 * Pure utility, tool-mapping, snapshot, and API failure tests live alongside in
 * `mapClaudeEvents.tools.test.ts`.
 *
 * The frame shapes and their ORDER are the ones actually observed on the wire
 * in a live run of `scripts/capture-claude.ts` against claude-code 2.1.273 —
 * not invented. Several of them are counter-intuitive enough that they were
 * only discovered by reading the capture, and the comments say which:
 *   - `assistant` frames arrive BEFORE `content_block_stop`, one per content
 *     block, so a single message produces several frames sharing one id
 *   - a `thinking` block arrives in its assistant frame with EMPTY text
 *   - `result.user_message_uuid` is the uuid we stamped on the pushed message
 */
import { describe, expect, it } from 'vitest'
import type { AgentEvent, AgentItem } from '@aiveos/protocol'
import { ClaudeEventMapper } from './mapClaudeEvents.js'

const THREAD = '2fef8d47-5acc-4528-b133-d25aeb7730ee'
const MSG_ID = '71598507-93dd-461c-b8da-cef01aeedf9d'

// ------------------------------------------------------------- harness

function collector() {
  const events: AgentEvent[] = []
  return { events, emit: (e: AgentEvent) => events.push(e) }
}

/** Deterministic ids so turn/item ids are assertable. */
function counter() {
  let n = 0
  return () => `id${++n}`
}

function mapper() {
  const { events, emit } = collector()
  return { m: new ClaudeEventMapper({ threadId: THREAD, emit, newId: counter() }), events }
}

const completed = (e: AgentEvent) => e.kind === 'item.completed'
/** Assistant text cards only — the user bubble is also `kind: 'message'`. */
const assistantCards = (events: AgentEvent[]) =>
  events.filter(completed).filter((e: any) => e.item.kind === 'message' && e.item.role === 'assistant')

// -------------------------------------------------------------- the mapper

describe('ClaudeEventMapper — turn lifecycle', () => {
  it('emits the user bubble, turn.started and working before any frame arrives', () => {
    const { m, events } = mapper()
    const { turnId, started: didStart } = m.beginTurn('hello', 'cmd-1')
    expect(didStart).toBe(true)
    expect(events).toEqual([
      {
        kind: 'item.completed',
        threadId: THREAD,
        turnId,
        // `at` is the wall clock; the shape around it is what this test pins.
        item: expect.objectContaining({
          kind: 'message',
          id: 'claude:user:cmd-1',
          role: 'user',
          text: 'hello',
        }),
      },
      { kind: 'turn.started', threadId: THREAD, turnId },
      { kind: 'session.status', threadId: THREAD, status: 'working' },
    ])
  })

  it('puts the tokens of an attached image on the user bubble', () => {
    // The SDK's own `user` frames are not trusted for this (see `beginTurn`),
    // so the tokens have to arrive as an argument — and they are tokens, never
    // data URLs, because this item is retained for the life of the session.
    const { m, events } = mapper()
    m.beginTurn('what is this', 'cmd-2', ['a'.repeat(32) + '.png'])
    expect(events[0]).toMatchObject({
      item: {
        kind: 'message',
        id: 'claude:user:cmd-2',
        role: 'user',
        text: 'what is this',
        images: ['a'.repeat(32) + '.png'],
      },
    })
  })

  it('adds no images key when the turn carried no images', () => {
    // Guards the exact `toEqual` above: `images: []` would be a second
    // spelling of "nothing attached" and would break every existing consumer.
    const { m, events } = mapper()
    m.beginTurn('hello', 'cmd-3', [])
    expect(events[0]).toMatchObject({
      item: { kind: 'message', id: 'claude:user:cmd-3', role: 'user', text: 'hello' },
    })
    expect((events[0] as { item: any }).item).not.toHaveProperty('images')
  })

  it('queues a second push instead of starting it, and promotes it on the first result', () => {
    // Captured: two pushes mid-turn produced two `result` frames, each
    // `num_turns: 1`. The CLI never folds the second into the running turn.
    const { m, events } = mapper()
    m.beginTurn('first', 'cmd-1')
    const second = m.beginTurn('second', 'cmd-2')
    expect(second.started).toBe(false)
    expect(events.filter((e) => e.kind === 'turn.started')).toHaveLength(1)

    m.handle({ type: 'result', subtype: 'success', is_error: false, user_message_uuid: 'cmd-1' })

    const turns = events.filter((e) => e.kind === 'turn.started')
    expect(turns).toHaveLength(2)
    expect((turns[1] as any).turnId).toBe(second.turnId)
    expect(events.filter((e) => e.kind === 'turn.completed')).toHaveLength(1)
  })

  it('folds a steer into the running turn instead of starting a new one', () => {
    // Measured against CLI 2.1.303 with stdin left open: a second user message
    // pushed mid-turn is delivered inside that turn — one result, one
    // turn.completed. The bubble is filed against the active turn and no
    // second turn.started is emitted.
    const { m, events } = mapper()
    const { turnId } = m.beginTurn('first', 'cmd-1')
    const mark = events.length

    const folded = m.interject('change of plan', 'cmd-2')

    expect(folded).toEqual({ turnId, folded: true })
    expect(events.slice(mark)).toEqual([
      {
        kind: 'item.completed',
        threadId: THREAD,
        turnId,
        item: expect.objectContaining({
          kind: 'message',
          id: 'claude:user:cmd-2',
          role: 'user',
          text: 'change of plan',
        }),
      },
    ])

    m.handle({ type: 'result', subtype: 'success', is_error: false, user_message_uuid: 'cmd-1' })

    expect(events.filter((e) => e.kind === 'turn.started')).toHaveLength(1)
    expect(events.filter((e) => e.kind === 'turn.completed')).toHaveLength(1)
    const bubbles = m.itemsForTurn(turnId).filter((i) => i.kind === 'message' && i.role === 'user')
    expect(bubbles).toHaveLength(2)
  })

  it('dates each user bubble when it was accepted, not when the turn began', () => {
    // A steer is typed minutes into a turn. Showing it with the turn's start
    // would claim it was sent before the answer it is replying to.
    const { m, events } = mapper()
    const t0 = Date.now()
    m.beginTurn('first', 'cmd-1')
    const mid = Date.now()
    m.interject('change of plan', 'cmd-2')
    const t1 = Date.now()

    const bubbles = events.flatMap((e) => (e.kind === 'item.completed' ? [e.item] : []))
    const [first, second] = bubbles.filter(
      (item): item is Extract<AgentItem, { kind: 'message' }> => item.kind === 'message' && item.role === 'user',
    )
    expect(first.at).toBeGreaterThanOrEqual(t0)
    expect(first.at).toBeLessThanOrEqual(mid)
    expect(second.at).toBeGreaterThanOrEqual(mid)
    expect(second.at).toBeLessThanOrEqual(t1)
  })

  it('closes the active turn when the result echoes the folded steer uuid', () => {
    // The SDK documents that a folded send can take the echo over (a synthetic
    // meta turn always does). An unknown uuid used to be dropped as foreign,
    // which left the turn running forever once the provider stopped ending the
    // run on results it could not attribute.
    const { m, events } = mapper()
    const { turnId } = m.beginTurn('first', 'cmd-1')
    m.interject('change of plan', 'cmd-2')

    m.handle({ type: 'result', subtype: 'success', is_error: false, user_message_uuid: 'cmd-2' })

    expect(events.find((e) => e.kind === 'turn.completed')).toMatchObject({
      turnId,
      status: 'completed',
    })
  })

  it('starts a turn when a steer arrives with nothing running', () => {
    // The heartbeat case: the turn ended a moment before the message landed.
    // Delivering it as a new turn beats rejecting it.
    const { m, events } = mapper()
    const folded = m.interject('late arrival', 'cmd-2')
    expect(folded.folded).toBe(false)
    expect(events.filter((e) => e.kind === 'turn.started')).toHaveLength(1)
    expect(events[0]).toMatchObject({ item: { id: 'claude:user:cmd-2', role: 'user' } })
  })

  it('closes the turn named by result.user_message_uuid, not merely the newest', () => {
    const { m, events } = mapper()
    const first = m.beginTurn('a', 'cmd-1')
    m.handle({ type: 'result', subtype: 'success', is_error: false, user_message_uuid: 'cmd-1' })
    const closed = events.find((e) => e.kind === 'turn.completed')
    expect((closed as any).turnId).toBe(first.turnId)
  })

  it('ignores a successful result it cannot attribute to a turn it started', () => {
    // Observed on resume: the CLI drains a queued `<task-notification>` as a
    // synthetic meta turn and writes that turn's result ~0.5 s after the spawn,
    // before the prompt's own turn starts. The frame carries no
    // `user_message_uuid` (the CLI minted the meta turn itself), and closing
    // our turn on it silenced the real reply for the rest of the session.
    const { m, events } = mapper()
    const { turnId } = m.beginTurn('当前进度', 'cmd-1')

    m.handle({ type: 'result', subtype: 'success', is_error: false })
    // A meta turn's own uuid is just as foreign to this mapper.
    m.handle({ type: 'result', subtype: 'success', is_error: false, user_message_uuid: 'meta-1' })

    expect(events.some((e) => e.kind === 'turn.completed')).toBe(false)

    // The real frames and the real result still land on the open turn.
    m.handle({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg-1' } } })
    m.handle({
      type: 'stream_event',
      event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    })
    m.handle({
      type: 'stream_event',
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: '## 当前进度' },
      },
    })
    m.handle({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } })
    m.handle({ type: 'result', subtype: 'success', is_error: false, user_message_uuid: 'cmd-1' })
    expect(events.find((e) => e.kind === 'turn.completed')).toMatchObject({
      turnId,
      status: 'completed',
    })
    expect(m.itemsForTurn(turnId).some((i) => i.kind === 'message' && i.role === 'assistant')).toBe(true)
  })

  it('binds a batched result through any uuid in user_message_uuids', () => {
    // The singular echo names only the LAST send of a merged batch; the list is
    // what lets a consumer find its own send anywhere in the turn.
    const { m, events } = mapper()
    const { turnId } = m.beginTurn('a', 'cmd-1')

    m.handle({
      type: 'result',
      subtype: 'success',
      is_error: false,
      user_message_uuid: 'somebody-else',
      user_message_uuids: ['cmd-1', 'somebody-else'],
    })

    expect(events.find((e) => e.kind === 'turn.completed')).toMatchObject({ turnId, status: 'completed' })
  })

  it('never emits more than one turn.completed per turn, however it is called', () => {
    const { m, events } = mapper()
    m.beginTurn('a', 'cmd-1')
    m.handle({ type: 'result', subtype: 'success', is_error: false, user_message_uuid: 'cmd-1' })
    // A crash backstop may fire after the normal path already closed the turn.
    m.finish('failed', 'subprocess died')
    expect(events.filter((e) => e.kind === 'turn.completed')).toHaveLength(1)
  })

  it('reports a failed result as a failed turn carrying the message', () => {
    const { m, events } = mapper()
    const { turnId } = m.beginTurn('a', 'cmd-1')
    m.handle({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      result: 'boom',
      user_message_uuid: 'cmd-1',
    })
    expect(events).toContainEqual({
      kind: 'turn.completed',
      threadId: THREAD,
      turnId,
      status: 'failed',
      error: { message: 'boom' },
    })
  })

  it('files a marked turn as interrupted even though its result says success', () => {
    // Captured verbatim: interrupting a turn produced subtype 'success',
    // terminal_reason 'completed', is_error false. Trusting the frame would
    // record every stopped turn as a success.
    const { m, events } = mapper()
    const { turnId } = m.beginTurn('count to 400', 'cmd-1')
    m.markInterrupted(turnId)
    m.handle({
      type: 'result',
      subtype: 'success',
      is_error: false,
      terminal_reason: 'completed',
      user_message_uuid: 'cmd-1',
    })
    expect(events).toContainEqual({
      kind: 'turn.completed',
      threadId: THREAD,
      turnId,
      status: 'interrupted',
      error: null,
    })
  })

  it('does not let the interrupted mark leak onto a later turn', () => {
    const { m, events } = mapper()
    const first = m.beginTurn('a', 'cmd-1')
    m.markInterrupted(first.turnId)
    m.handle({ type: 'result', subtype: 'success', is_error: false, user_message_uuid: 'cmd-1' })

    const second = m.beginTurn('b', 'cmd-2')
    m.handle({ type: 'result', subtype: 'success', is_error: false, user_message_uuid: 'cmd-2' })
    const closes = events.filter((e) => e.kind === 'turn.completed')
    expect(closes[1] as any).toMatchObject({ turnId: second.turnId, status: 'completed' })
    expect(second.turnId).not.toBe(first.turnId)
  })

  it('maps the result usage onto the turn that just ended', () => {
    const { m, events } = mapper()
    const { turnId } = m.beginTurn('a', 'cmd-1')
    m.handle({
      type: 'result',
      subtype: 'success',
      is_error: false,
      user_message_uuid: 'cmd-1',
      usage: { input_tokens: 10, output_tokens: 5, output_tokens_details: { thinking_tokens: 2 } },
    })
    expect(events).toContainEqual({
      kind: 'usage.updated',
      threadId: THREAD,
      turnId,
      usage: {
        promptTokens: 10,
        cachedTokens: 0,
        outputTokens: 5,
        reasoningOutputTokens: 2,
      },
    })
  })

  /**
   * Compaction used to land in `#handleSystem`'s fallthrough and produce
   * nothing at all, which left the user with an agent that had silently
   * forgotten the first half of the conversation and no card to explain it.
   */
  it('shows a compaction as a card on the running turn', () => {
    const { m, events } = mapper()
    const { turnId } = m.beginTurn('keep going', 'cmd-1')
    m.handle({
      type: 'system',
      subtype: 'compact_boundary',
      compact_metadata: { trigger: 'auto', pre_tokens: 168_000, post_tokens: 12_000 },
    })
    const card = events.filter(completed).find((e: any) => e.item.kind === 'compaction') as any
    expect(card).toMatchObject({
      kind: 'item.completed',
      threadId: THREAD,
      turnId,
      item: { kind: 'compaction', status: 'done', trigger: 'auto', preTokens: 168000, postTokens: 12000 },
    })
  })

  it('uses the boundary uuid as the item id when the frame carries one', () => {
    // The replay derives `claude:compaction:<uuid>` from the JSONL entry. Using
    // the same id live means a boundary that is both on disk (before the
    // live turn's prompt) and on the stream is one item on the phone.
    const { m, events } = mapper()
    m.beginTurn('keep going', 'cmd-1')
    m.handle({
      type: 'system',
      subtype: 'compact_boundary',
      uuid: 'boundary-1',
      compact_metadata: { trigger: 'auto' },
    })
    const item: any = events.filter(completed).at(-1)?.item
    expect(item).toMatchObject({ kind: 'compaction', id: 'claude:compaction:boundary-1' })
  })

  it('omits the counts a manual compaction did not report', () => {
    // `post_tokens` is absent on some compactions; a defaulted 0 would render
    // as "everything was dropped".
    const { m, events } = mapper()
    m.beginTurn('compact please', 'cmd-1')
    m.handle({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 900 } })
    const item: any = events.filter(completed).at(-1)?.item
    expect(item).toMatchObject({ kind: 'compaction', trigger: 'manual', preTokens: 900 })
    expect(item.postTokens).toBeUndefined()
  })

  it('records nothing for a compaction with no turn open', () => {
    // An item belongs to a turn; inventing one to hold this card would put a
    // card in a turn the transcript never had.
    const { m, events } = mapper()
    m.handle({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto' } })
    expect(events).toEqual([])
  })
})

describe('ClaudeEventMapper — streaming text', () => {
  it('streams deltas and closes the block once, ignoring the assistant echo', () => {
    const { m, events } = mapper()
    const { turnId } = m.beginTurn('count', 'cmd-1')

    m.handle({ type: 'stream_event', event: { type: 'message_start', message: { id: MSG_ID } } })
    m.handle({
      type: 'stream_event',
      event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    })
    for (const text of ['1\n', '2\n', '3']) {
      m.handle({
        type: 'stream_event',
        event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
      })
    }
    // Captured ordering: the assistant frame lands BEFORE content_block_stop.
    m.handle({
      type: 'assistant',
      parent_tool_use_id: null,
      message: { id: MSG_ID, content: [{ type: 'text', text: '1\n2\n3' }] },
    })
    m.handle({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } })

    const deltas = events.filter((e) => e.kind === 'delta')
    expect(deltas.map((d: any) => d.text)).toEqual(['1\n', '2\n', '3'])
    expect(deltas.every((d: any) => d.channel === 'text')).toBe(true)

    // Exactly one card, or the phone shows the text twice: once as the streamed
    // card and once from the assistant frame.
    const cards = assistantCards(events)
    expect(cards).toHaveLength(1)
    expect((cards[0] as any).item).toEqual({
      kind: 'message',
      id: `claude:text:${MSG_ID}:0`,
      role: 'assistant',
      text: '1\n2\n3',
    })
    expect(turnId).toBeTruthy()
  })

  it('keeps the text card when the message also contains a tool call', () => {
    // Pins the captured block ordering, which the mapper depends on. Two facts
    // combine: the CLI emits ONE assistant frame PER BLOCK (so the tool_use
    // frame carries its block at array position 0 even though its live index
    // is 1), and a block's `content_block_stop` always arrives before the next
    // block's assistant frame. If a future CLI batched several blocks into one
    // frame, or reordered these, the text card would vanish silently — this
    // test turns that into a failure.
    const { m, events } = mapper()
    m.beginTurn('write it', 'cmd-1')

    m.handle({ type: 'stream_event', event: { type: 'message_start', message: { id: MSG_ID } } })
    m.handle({
      type: 'stream_event',
      event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    })
    m.handle({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'On it.' } },
    })
    m.handle({
      type: 'stream_event',
      event: {
        type: 'content_block_start',
        index: 1,
        content_block: { type: 'tool_use', id: 'toolu_x', name: 'Read', input: {} },
      },
    })

    // Text frame first (position 0 == live index 0, the only coincidence).
    m.handle({
      type: 'assistant',
      parent_tool_use_id: null,
      message: { id: MSG_ID, content: [{ type: 'text', text: 'On it.' }] },
    })
    m.handle({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } })

    // Then the tool frame, whose position 0 must NOT be read as block 0.
    m.handle({
      type: 'assistant',
      parent_tool_use_id: null,
      message: {
        id: MSG_ID,
        content: [{ type: 'tool_use', id: 'toolu_x', name: 'Read', input: { file_path: 'a.ts' } }],
      },
    })

    const cards = assistantCards(events)
    expect(cards.map((c: any) => c.item.text)).toEqual(['On it.'])
  })

  it('uses the deltas for reasoning, because the assistant frame drops the text', () => {
    const { m, events } = mapper()
    m.beginTurn('think', 'cmd-1')
    m.handle({ type: 'stream_event', event: { type: 'message_start', message: { id: MSG_ID } } })
    m.handle({
      type: 'stream_event',
      event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
    })
    m.handle({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hmm' } },
    })
    // Captured verbatim: a thinking block's assistant frame carries EMPTY text
    // and only its signature. The deltas are the only copy that exists.
    m.handle({
      type: 'assistant',
      parent_tool_use_id: null,
      message: { id: MSG_ID, content: [{ type: 'thinking', thinking: '', signature: MSG_ID }] },
    })
    m.handle({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } })

    const reasoning = events.filter(completed).filter((e: any) => e.item.kind === 'reasoning')
    expect(reasoning).toHaveLength(1)
    expect((reasoning[0] as any).item).toEqual({
      kind: 'reasoning',
      id: `claude:reasoning:${MSG_ID}:0`,
      summary: [],
      content: ['hmm'],
    })
  })

  it('keeps the text already streamed when a turn dies mid-block', () => {
    // An interrupt means content_block_stop never arrives. Dropping the buffer
    // would erase text the user was already reading.
    const { m, events } = mapper()
    m.beginTurn('long', 'cmd-1')
    m.handle({ type: 'stream_event', event: { type: 'message_start', message: { id: MSG_ID } } })
    m.handle({
      type: 'stream_event',
      event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    })
    m.handle({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'partial' } },
    })
    m.finish('interrupted')

    const cards = assistantCards(events)
    expect(cards).toHaveLength(1)
    expect((cards[0] as any).item.text).toBe('partial')
    expect(events).toContainEqual({
      kind: 'turn.completed',
      threadId: THREAD,
      turnId: 'claude:turn:cmd-1',
      status: 'interrupted',
      error: null,
    })
  })

  it('ignores frames from a subagent, which are not expanded into the transcript', () => {
    const { m, events } = mapper()
    m.beginTurn('delegate', 'cmd-1')
    m.handle({ type: 'stream_event', event: { type: 'message_start', message: { id: 'sub-msg' } } })
    m.handle({
      type: 'stream_event',
      event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    })
    const before = events.length
    m.handle({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'x' } },
    })
    // Subagent text DOES stream on the same socket; only the assistant/user
    // frames are filtered, so this delta is expected to pass through.
    expect(events.length).toBeGreaterThan(before)

    const afterDelta = events.length
    m.handle({
      type: 'assistant',
      parent_tool_use_id: 'call_task',
      message: {
        id: 'sub-msg',
        content: [{ type: 'tool_use', id: 'sub_tool', name: 'Bash', input: { command: 'ls' } }],
      },
    })
    expect(events.length).toBe(afterDelta)
  })

  it('ignores an injected text block on a user frame', () => {
    // The CLI echoes a subagent's prompt onto the main thread. Rendering it
    // would show the user "saying" words they never typed.
    const { m, events } = mapper()
    m.beginTurn('real message', 'cmd-1')
    const before = events.length
    m.handle({
      type: 'user',
      parent_tool_use_id: null,
      message: { content: [{ type: 'text', text: 'Count the files in the directory…' }] },
    })
    expect(events.length).toBe(before)
  })
})
