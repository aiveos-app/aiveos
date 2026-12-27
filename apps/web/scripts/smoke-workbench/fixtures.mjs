import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { readFileSync } from 'node:fs'

export const threadId = '00000000-0000-4000-8000-000000000001'
export const newThreadId = '00000000-0000-4000-8000-000000000002'
export const requestId = 'approval-shared'
export const cwd = '/repos/same-path'
export const emptyProjectCwd = 'D:\\workspaces\\empty-project'
export const singleRunnerName = '独立构建机'
export const filePath = `${cwd}/same.txt`
export const imagePath = `${cwd}/same.png`
export const recordingReportPath = '/mnt/data/recording-demo.html'
export const recordingReport = '<!doctype html><h1>录制样例报告</h1>'
export const imageBytes = readFileSync(new URL('../../public/icon-192.png', import.meta.url))
export const now = Date.now()
export const runners = [
  { id: 'local', name: '本机', online: true, lastSeen: null },
  { id: 'build', name: '构建机', online: true, lastSeen: null, managed: true },
]
export const turns = new Map(runners.map(({ id }) => [id, []]))
export const sockets = new Map()
export const sent = []
export const terminalEvents = new EventEmitter()
export const terminalInputs = []
export const fileSaves = []
export const fileContents = new Map(runners.map(({ id, name }) => [id, `${name} 文件内容`]))
export const faults = []
export const searches = []
export const creations = new Map()
export const pins = new Map()
export const titles = new Map()
export const runnerNames = new Map()

export function summary(runner) {
  return {
    id: threadId,
    provider: 'codex',
    title: titles.get(runner.id) ?? `会话 · ${runner.name}`,
    preview: '',
    cwd,
    model: 'codex-mock',
    status: 'idle',
    createdAt: now,
    updatedAt: now,
    needsAttention: false,
    pinned: pins.get(runner.id) ?? false,
  }
}

export function item(id, role, text) {
  return { kind: 'message', id, role, text, status: 'completed' }
}

export function sendEvent(route, event) {
  route.send(JSON.stringify({ type: 'event', event }))
}

export async function submit(pane, text, response) {
  await pane.locator('textarea').fill(text)
  await pane.getByRole('button', { name: '发送', exact: true }).click()
  await pane.getByText(response, { exact: true }).waitFor()
  assert.equal(await pane.locator('textarea').inputValue(), '')
}

export async function selectLayout(page, name) {
  await page.getByRole('button', { name: '分屏布局', exact: true }).click()
  await page.getByRole('menuitem', { name, exact: true }).click()
}

export async function expectTerminalConnection(action, expected) {
  const [[connection]] = await Promise.all([
    once(terminalEvents, 'connection', { signal: AbortSignal.timeout(8000) }),
    action(),
  ])
  assert.deepEqual(connection, expected)
}

export async function openFile(page, sidebar, runner, name, split = false) {
  await page.getByRole('navigation', { name: '工作区导航' }).getByRole('button', { name: '文件', exact: true }).click()
  const row = sidebar.getByRole('treeitem', { name, exact: true })
  if (split) await row.getByRole('button', { name: `分屏打开 ${name}`, exact: true }).click()
  else await row.click()
  return page.getByRole('region', { name: `${name} · ${runner}`, exact: true })
}
