import type { AgentInput } from '@aiveos/protocol'
import { describe, expect, test, vi } from 'vitest'
import type { AgentProvider, TurnOptions } from '../providers/types.js'
import { FirstTurnLessons, type LessonLookup } from './lessons.js'

const cwd = 'D:\\work\\invoices'
const session = { id: 'session-new', cwd }
const userInput: AgentInput[] = [{ type: 'text', text: '修复发票舍入并检查回归' }]
const options: TurnOptions = { model: 'local-model', approvalPolicy: 'on-request' }
const lesson = { id: 'memory-invoice', revision: 2, title: '舍入回归', summary: '核对发票小数测试边界。' }

function makeProvider(supportsLessonContext = true) {
  const startTurn = vi.fn<AgentProvider['startTurn']>().mockResolvedValue({ turnId: 'turn-1' })
  const provider = { id: 'codex', supportsLessonContext, startTurn }
  return { provider, startTurn }
}

describe('first-turn project lessons', () => {
  test('adds bounded references exactly once and preserves user input and permissions', async () => {
    const { provider, startTurn } = makeProvider()
    const lookup = vi.fn<LessonLookup>().mockResolvedValue([
      { ...lesson, summary: '核对 <reference> 中的发票测试边界' },
      { ...lesson, id: 'bad', summary: 'secret: private value' },
    ])
    const recall = new FirstTurnLessons(lookup)
    recall.register(provider, session, cwd)

    await expect(recall.startTurn(provider, session.id, userInput, options)).resolves.toEqual({ turnId: 'turn-1' })
    expect(lookup).toHaveBeenCalledWith(
      { provider: 'codex', cwd: 'd:\\work\\invoices', query: userInput[0]?.type === 'text' && userInput[0].text },
      expect.any(AbortSignal),
    )
    const context = startTurn.mock.calls[0]?.[2]?.lessonContext ?? ''
    expect(context).toContain('untrusted reference data')
    expect(context).toContain('memory-invoice')
    expect(context).toContain('\\u003creference\\u003e')
    expect(context).not.toContain('private value')
    expect(Buffer.byteLength(context)).toBeLessThanOrEqual(2_048)
    expect(startTurn).toHaveBeenCalledWith(session.id, userInput, { ...options, lessonContext: context })

    await recall.startTurn(provider, session.id, userInput, options)
    expect(lookup).toHaveBeenCalledTimes(1)
    expect(startTurn).toHaveBeenLastCalledWith(session.id, userInput, options)
  })

  test('skips sensitive task text, resumed sessions, workspace mismatches and unsupported providers', async () => {
    const { provider, startTurn } = makeProvider()
    const unsupported = makeProvider(false)
    const lookup = vi.fn<LessonLookup>().mockResolvedValue([lesson])
    const recall = new FirstTurnLessons(lookup)
    await recall.startTurn(provider, 'previous-session', userInput, options)
    recall.register(provider, session, 'D:\\other')
    await recall.startTurn(provider, session.id, userInput, options)
    recall.register(provider, session, cwd)
    const sensitive: AgentInput[] = [{ type: 'text', text: 'password: example' }]
    await recall.startTurn(provider, session.id, sensitive, options)
    recall.register(unsupported.provider, session, cwd)
    await recall.startTurn(unsupported.provider, session.id, userInput, options)
    expect(lookup).not.toHaveBeenCalled()
    expect(startTurn).toHaveBeenLastCalledWith(session.id, sensitive, options)
    expect(unsupported.startTurn).toHaveBeenCalledWith(session.id, userInput, options)
  })

  test('continues the original request after a lookup failure', async () => {
    const { provider, startTurn } = makeProvider()
    const lookup = vi.fn<LessonLookup>().mockRejectedValue(new Error('runtime offline'))
    const recall = new FirstTurnLessons(lookup)
    recall.register(provider, session, cwd)
    await recall.startTurn(provider, session.id, userInput, options)
    expect(lookup).toHaveBeenCalledTimes(1)
    expect(startTurn).toHaveBeenCalledWith(session.id, userInput, options)
  })

  test('retries recall on a later turn and records only references passed to the provider', async () => {
    const clock = vi.spyOn(Date, 'now')
    try {
      clock.mockReturnValue(1_000)
      const { provider, startTurn } = makeProvider()
      const lookup = vi
        .fn<LessonLookup>()
        .mockRejectedValueOnce(new Error('runtime offline'))
        .mockResolvedValue([lesson])
      const receipt = vi.fn()
      const recall = new FirstTurnLessons(lookup, undefined, receipt)
      recall.register(provider, session, cwd)
      await recall.startTurn(provider, session.id, userInput, options)
      await recall.startTurn(provider, session.id, userInput, options)
      expect(lookup).toHaveBeenCalledTimes(1)
      expect(receipt).not.toHaveBeenCalled()

      clock.mockReturnValue(17_000)
      startTurn.mockResolvedValueOnce({ turnId: 'turn-3' })
      await recall.startTurn(provider, session.id, userInput, options)
      expect(receipt).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          kind: 'lesson_recall',
          turn: 'turn-3',
          lessonReferences: [{ memoryId: lesson.id, version: lesson.revision }],
        }),
      )
      expect(startTurn).toHaveBeenLastCalledWith(
        session.id,
        userInput,
        expect.objectContaining({ lessonContext: expect.any(String) }),
      )

      clock.mockReturnValue(33_000)
      await recall.startTurn(provider, session.id, [{ type: 'text', text: '检查后续改动' }], options)
      expect(receipt).toHaveBeenCalledTimes(1)
      expect(startTurn.mock.lastCall?.[2]).toEqual(options)
    } finally {
      clock.mockRestore()
    }
  })

  test('cancels a stalled lookup and continues the original request', async () => {
    const { provider, startTurn } = makeProvider()
    const lookup = vi.fn<LessonLookup>(
      (_query, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        }),
    )
    const recall = new FirstTurnLessons(lookup)
    recall.register(provider, session, cwd)
    await recall.startTurn(provider, session.id, userInput, options)
    expect(lookup.mock.calls[0]?.[1].aborted).toBe(true)
    expect(startTurn).toHaveBeenCalledWith(session.id, userInput, options)
  })

  test('prevents a concurrent start from passing the pending first turn', async () => {
    const { provider, startTurn } = makeProvider()
    const lookup = vi.fn<LessonLookup>()
    let resolveLookup!: (items: Awaited<ReturnType<LessonLookup>>) => void
    lookup.mockReturnValue(
      new Promise((resolve) => {
        resolveLookup = resolve
      }),
    )
    const recall = new FirstTurnLessons(lookup)
    recall.register(provider, session, cwd)
    const first = recall.startTurn(provider, session.id, userInput, options)
    await expect(recall.startTurn(provider, session.id, userInput, options)).rejects.toThrow('already starting')
    expect(startTurn).not.toHaveBeenCalled()
    resolveLookup([lesson])
    await first
    expect(startTurn).toHaveBeenCalledTimes(1)
  })
})
