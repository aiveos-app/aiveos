import { describe, expect, it } from 'vitest'
import type { AgentItem } from '@aiveos/protocol'
import { commandStepKind, groupProcessSteps, processGroupSummary, stepStatus } from './processSteps'

const command = (id: string, exitCode = 0): Extract<AgentItem, { kind: 'command' }> => ({
  kind: 'command',
  id,
  status: 'done',
  command: 'npm test',
  output: '',
  exitCode,
})
const read = (id: string, path: string): Extract<AgentItem, { kind: 'tool' }> => ({
  kind: 'tool',
  id,
  name: 'Read',
  title: path,
  input: { file_path: path },
  status: 'done',
})
const reasoning = (id: string, text = 'Review results'): Extract<AgentItem, { kind: 'reasoning' }> => ({
  kind: 'reasoning',
  id,
  summary: [text],
  content: [],
})

describe('automatically folded process steps', () => {
  it('folds alternating reasoning, edits, reads and commands into one ordered block', () => {
    const items: AgentItem[] = [
      reasoning('thought-1'),
      { kind: 'fileChange', id: 'edit', status: 'done', changes: [] },
      reasoning('thought-2'),
      command('command-1'),
      reasoning('empty', ''),
      read('read', '/src/a.ts'),
      reasoning('thought-3'),
      command('command-2'),
    ]
    const groups = groupProcessSteps(items)
    expect(groups.map((group) => group.map((item) => item.id))).toEqual([
      ['thought-1', 'edit', 'thought-2', 'command-1', 'read', 'thought-3', 'command-2'],
    ])
    expect(processGroupSummary(groups[0])).toBe('思考 3 次 · 已读取 1 个文件 · 已运行 2 条命令 · 1 次文件修改')
  })

  it('keeps streaming reasoning and, when requested, failed commands independently visible', () => {
    const items = [command('first'), reasoning('live'), command('failed', 1), reasoning('last'), command('second')]
    expect(groupProcessSteps(items, new Set(['live']), false).map((group) => group.map((item) => item.id))).toEqual([
      ['first'],
      ['live'],
      ['failed'],
      ['last', 'second'],
    ])
    expect(groupProcessSteps(items, new Set(), false).map((group) => group.map((item) => item.id))).toEqual([
      ['first', 'live'],
      ['failed'],
      ['last', 'second'],
    ])
    expect(groupProcessSteps([reasoning('empty', ' ')])).toEqual([])
  })

  it('folds completed failed commands with successful steps by default, without merging active or failed read calls', () => {
    const failedRead: AgentItem = { ...command('failed-read', 1), actions: [{ type: 'read', path: '/src/a.ts' }] }
    const items: AgentItem[] = [
      command('first'),
      reasoning('thought'),
      failedRead,
      { ...command('failed', 2), status: 'failed' },
      command('second'),
      { ...command('running'), status: 'running' },
      { ...read('failed-tool', '/src/b.ts'), status: 'failed' },
      command('last'),
    ]
    const groups = groupProcessSteps(items)
    expect(groups.map((group) => group.map((item) => item.id))).toEqual([
      ['first', 'thought', 'failed-read', 'failed', 'second'],
      ['running'],
      ['failed-tool'],
      ['last'],
    ])
    expect(processGroupSummary(groups[0])).toBe('思考 1 次 · 已运行 4 条命令')
    expect(groupProcessSteps(items, new Set(), false).map((group) => group.map((item) => item.id))).toEqual([
      ['first', 'thought'],
      ['failed-read'],
      ['failed'],
      ['second'],
      ['running'],
      ['failed-tool'],
      ['last'],
    ])
  })

  it('folds failed edit tools and file changes with adjacent steps when failure folding is enabled', () => {
    const edit: AgentItem = {
      kind: 'tool',
      id: 'edit',
      name: 'edit_file',
      label: '编辑文件',
      title: 'kernel.cpp · src',
      status: 'failed',
      output: 'File is locked',
    }
    const change: AgentItem = { kind: 'fileChange', id: 'change', status: 'failed', changes: [] }
    const write: AgentItem = { ...edit, id: 'write', name: 'Write', label: undefined, status: 'done', error: 'failed' }
    const active: AgentItem = { ...edit, id: 'active', status: 'running' }
    const items = [command('first'), edit, change, write, reasoning('thought'), active, command('last')]
    expect(groupProcessSteps(items).map((group) => group.map((item) => item.id))).toEqual([
      ['first', 'edit', 'change', 'write', 'thought'],
      ['active'],
      ['last'],
    ])
    expect(groupProcessSteps(items, new Set(), false).map((group) => group.map((item) => item.id))).toEqual([
      ['first'],
      ['edit'],
      ['change'],
      ['write'],
      ['thought'],
      ['active'],
      ['last'],
    ])
  })

  it('merges groups across invisible placeholders while preserving visible message boundaries', () => {
    const placeholder: AgentItem = { kind: 'message', id: 'blank', role: 'assistant', text: ' \n' }
    const items: AgentItem[] = [
      ...Array.from({ length: 9 }, (_, i) => reasoning(`before-${i}`)),
      ...Array.from({ length: 7 }, (_, i) => read(`read-${i}`, `/src/${i}.ts`)),
      ...Array.from({ length: 5 }, (_, i) => command(`command-${i}`)),
      { kind: 'unknown', id: 'unknown', type: 'unmapped' },
      reasoning('middle'),
      placeholder,
      ...Array.from({ length: 4 }, (_, i) => reasoning(`after-${i}`)),
      ...Array.from({ length: 5 }, (_, i) => command(`next-${i}`)),
      { kind: 'fileChange', id: 'edit', status: 'done', changes: [] },
    ]
    const groups = groupProcessSteps(items)
    expect(groups).toHaveLength(1)
    expect(processGroupSummary(groups[0])).toBe('思考 14 次 · 已读取 7 个文件 · 已运行 10 条命令 · 1 次文件修改')
    expect(groupProcessSteps(items, new Set([placeholder.id]))).toHaveLength(3)
    const message: AgentItem = { ...placeholder, text: 'Here are the results.' }
    expect(groupProcessSteps([command('1'), message, command('2')])).toHaveLength(3)
    const user: AgentItem = { ...placeholder, role: 'user', images: ['attachment'] }
    expect(groupProcessSteps([command('1'), user, command('2')])).toHaveLength(3)
  })

  it('joins successful steps, stops at messages and plans, and keeps errors and active commands separate', () => {
    const items: AgentItem[] = [
      command('1'),
      command('2'),
      { kind: 'tool', id: 'skill', name: 'Skill', title: 'Build', status: 'done' },
      { kind: 'message', id: 'message', role: 'assistant', text: 'Continuing' },
      read('3', '/src/a.ts'),
      read('4', '/src/b.ts'),
      { ...command('5', 2), output: 'Error' },
      { ...command('6'), status: 'running' },
      { kind: 'plan', id: 'plan', text: '- [ ] verify' },
    ]
    const groups = groupProcessSteps(items, new Set(), false)
    expect(groups.map((group) => group.map((item) => item.id))).toEqual([
      ['1', '2', 'skill'],
      ['message'],
      ['3', '4'],
      ['5'],
      ['6'],
      ['plan'],
    ])
    expect(processGroupSummary(groups[0])).toBe('已运行 2 条命令 · 调用 1 次技能')
    expect(processGroupSummary(groups[2])).toBe('已读取 2 个文件')
    expect(stepStatus(items[6])).toBe('failed')
  })

  it('folds completed AGY task calls with commands while keeping plan updates and active calls visible', () => {
    const task: AgentItem = { kind: 'tool', id: 'task', name: 'manage_task', title: 'status', status: 'done' }
    const plan: AgentItem = { ...task, id: 'plan', name: 'update_steps' }
    const running: AgentItem = { ...task, id: 'running', status: 'running' }
    const failed: AgentItem = { ...task, id: 'failed', status: 'failed' }
    const groups = groupProcessSteps([command('first'), task, command('second'), plan, running, failed])
    expect(groups.map((group) => group.map((item) => item.id))).toEqual([
      ['first', 'task', 'second'],
      ['plan'],
      ['running'],
      ['failed'],
    ])
    expect(processGroupSummary(groups[0])).toBe('已运行 2 条命令 · 调用 1 次工具')
  })

  it('counts distinct read files from both parsed Codex commands and other providers', () => {
    const parsed = {
      ...command('1'),
      actions: [
        { type: 'read' as const, path: 'D:/Project/a.ts' },
        { type: 'read' as const, path: 'D:/Project/b.ts' },
      ],
    }
    expect(commandStepKind(parsed)).toBe('read')
    expect(processGroupSummary([parsed, read('2', 'd:\\project\\a.ts')])).toBe('已读取 2 个文件')
    expect(commandStepKind({ ...parsed, actions: [{ type: 'search', query: 'test' }] })).toBe('search')
    expect(commandStepKind({ ...parsed, actions: [{ type: 'read', path: 'a' }, { type: 'unknown' }] })).toBe('command')
  })

  it('uses read counts when file paths are missing and never folds a failed tool into a success group', () => {
    const unknown = { ...read('1', 'a'), input: {} }
    const failed = { ...read('2', 'b'), error: 'could not read' }
    expect(processGroupSummary([unknown, read('3', 'c')])).toBe('已完成 2 次读取')
    expect(groupProcessSteps([unknown, failed, read('3', 'c')]).map((group) => group.length)).toEqual([1, 1, 1])
  })
})
