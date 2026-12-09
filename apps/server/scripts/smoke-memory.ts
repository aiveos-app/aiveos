import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import type { AgentEvent, AgentItem, MemoryDirectory, MemoryProject, MemorySignal } from '@aiveos/protocol'
import Fastify from 'fastify'
import { loadConfig } from '../src/config.js'
import { createHub, tokenHash } from '../src/distributed/hubApp.js'
import { hubDelivery, hubDirectoryDiscovery, hubLessonLookup } from '../src/memory/client.js'
import { configureMemoryUplink, createMemorySource } from '../src/memory/runtime.js'
import type { AgentProvider } from '../src/providers/types.js'

const runtimeUrl = process.env.AIVEOS_MEMORY_URL
const runtimeToken = process.env.AIVEOS_MEMORY_TOKEN
if (!runtimeUrl || !runtimeToken)
  throw new Error('Set AIVEOS_MEMORY_URL and AIVEOS_MEMORY_TOKEN for a disposable AiveMemory instance')
const webSetup = process.argv.includes('--web-setup')
if (webSetup) {
  if (process.env.AIVEOS_MEMORY_BIN)
    throw new Error('--web-setup tests an already running disposable AiveMemory instance')
  delete process.env.AIVEOS_MEMORY_URL
  delete process.env.AIVEOS_MEMORY_TOKEN
  delete process.env.AIVEOS_MEMORY_COLLECT
  delete process.env.AIVEOS_MEMORY_INJECT_LESSONS
}

const temporary = await mkdtemp(path.join(os.tmpdir(), 'aiveos-memory-smoke-'))
const token = crypto.randomBytes(32).toString('hex')
const otherToken = crypto.randomBytes(32).toString('hex')
const nonce = crypto.randomBytes(8).toString('hex')
process.env.AIVEOS_STATE_DIR = temporary
const browser = process.env.AIVEOS_MEMORY_SMOKE_BROWSER === '1'
const agent = process.env.AIVEOS_MEMORY_SMOKE_AGENT
if (agent) process.env.AIVEOS_MEMORY_MCP_TOKENS = agent
const config = loadConfig({
  authDisabled: true,
  host: '127.0.0.1',
  port: 0,
  logLevel: 'silent',
  webDist: browser ? path.resolve('apps/web/dist') : `${temporary}-none`,
})
const hub = await createHub(
  config,
  [
    { id: 'smokelong', name: 'Smoke Runner', tokenHash: tokenHash(token) },
    { id: 'smokeother', name: 'Isolated Runner', tokenHash: tokenHash(otherToken) },
  ],
  'smokelong',
)

async function request<T>(url: string, method: 'GET' | 'POST' | 'PATCH' = 'GET', body?: object, status = 200) {
  const response = await hub.inject({ url: `/api/memory/${url}`, method, payload: body })
  assert.equal(response.statusCode, status, response.body)
  return response.json<T>()
}

try {
  const url = await hub.listen({ host: '127.0.0.1', port: 0 })
  const runnerUrl = url.replace(/^http:/, 'ws:')
  const deliver = hubDelivery(runnerUrl, 'smokelong', token)
  const discover = hubDirectoryDiscovery(runnerUrl, 'smokelong', token)
  const lookup = hubLessonLookup(runnerUrl, 'smokelong', token)
  const otherLookup = hubLessonLookup(runnerUrl, 'smokeother', otherToken)
  const runnerHeaders = { authorization: `Bearer ${token}`, 'x-runner-id': 'smokelong' }
  if (webSetup) {
    const availability = await request<{ enabled: boolean; setup?: boolean }>('availability')
    assert.equal(availability.enabled, false)
    assert.equal(availability.setup, true)
    if (browser && process.argv.includes('--wait-connect')) {
      console.log(`Web connection form at ${url}/r/smokelong/settings`)
      for (let attempt = 0; attempt < 180; attempt++) {
        if ((await request<{ enabled: boolean }>('availability')).enabled) break
        if (attempt === 179) throw new Error('Browser did not connect the runtime')
        await pause(1_000)
      }
    } else await request('connect', 'POST', { url: runtimeUrl, token: runtimeToken })
    assert.equal((await request<{ enabled: boolean }>('availability')).enabled, true)
  }
  for (let attempt = 0; attempt < 40; attempt++) {
    const response = await hub.inject({ url: '/api/memory/status' })
    if (response.statusCode === 200) break
    if (attempt === 39) throw new Error('Memory runtime did not become ready')
    await pause(250)
  }

  const cwd = `/smoke/${nonce}`
  const dirs = () => request<{ items: MemoryDirectory[] }>('project-directories?runner_id=smokelong')
  const timeout = () => AbortSignal.timeout(2_000)
  const setMaster = (enabled: boolean) => request<{ enabled: boolean }>('enabled', 'PATCH', { enabled })
  assert.equal((await request<{ enabled: boolean }>('enabled')).enabled, false)
  assert.equal(await discover('codex', cwd, timeout()), false)
  assert.ok(!(await dirs()).items.some((directory) => directory.cwd === cwd))
  assert.equal((await setMaster(true)).enabled, true)
  if (agent) {
    const project = await request<MemoryProject>(
      'projects',
      'POST',
      { name: 'Smoke MCP project', id: 'smoke-shared-project' },
      201,
    )
    await request(
      'project-bindings',
      'POST',
      {
        project_id: project.id,
        runner_id: 'smokelong',
        provider_id: 'codex',
        cwd,
        confirmed: true,
      },
      201,
    )
  }
  assert.equal(await discover('codex', cwd, timeout()), true)
  assert.equal(await discover('claude', cwd, timeout()), true)
  const directory = (await dirs()).items.find((item) => item.cwd === cwd)
  assert.ok(directory?.enabled)
  assert.equal(directory.providers.length, 2)
  assert.ok(directory.providers.every((entry) => entry.project_id === directory.project_id))
  const projectId = directory.project_id
  const otherCwd = `${cwd}-other`
  assert.equal(await discover('codex', otherCwd, timeout()), true)
  const other = (await dirs()).items.find((item) => item.cwd === otherCwd)
  assert.ok(other?.enabled)
  assert.notEqual(other.project_id, projectId)

  const lessonQuery = { provider: 'codex', cwd, query: 'build artifacts' }
  const readLessons = (provider = 'codex', folder = cwd) => lookup({ ...lessonQuery, provider, cwd: folder }, timeout())
  const signal: MemorySignal = {
    provider: 'codex',
    session: `session-${nonce}`,
    turn: 'turn-1',
    item: 'item-1',
    cwd,
    kind: 'user_prompt',
    summary: 'This repository should keep build artifacts in dist.',
  }
  assert.equal(await deliver(signal), 'accepted')
  assert.equal(await deliver(signal), 'accepted')

  type LearnedMemory = { id: string; confidence: number }
  const learned = (kind: string, project = '') =>
    request<{ items: LearnedMemory[] }>(`memories?kind=${kind}&status=active${project ? `&project_id=${project}` : ''}`)
  const { items } = await learned('project', projectId)
  assert.equal(items.length, 1, 'A direct project instruction should activate once without manual review')
  const item = items[0]
  assert.ok(item.confidence >= 0.7)
  const search = (project_id: string) =>
    request<{ hits: { id: string }[] | null }>('search', 'POST', {
      scope: { kind: 'project', project_id },
      query: 'build artifacts',
    })
  assert.equal((await search(projectId)).hits?.[0]?.id, item.id)
  assert.equal((await search(other.project_id)).hits?.length ?? 0, 0)
  assert.equal((await readLessons('claude'))[0]?.id, item.id)
  assert.deepEqual(await readLessons('codex', otherCwd), [])
  assert.deepEqual(await otherLookup(lessonQuery, timeout()), [], 'Identical path on another Runner stays isolated')

  const status = await request<{ observations?: boolean; automatic_learning?: boolean }>('status')
  assert.equal(status.observations, true, 'Use an AiveMemory build that supports observations')
  assert.equal(status.automatic_learning, true, 'Enable learning in the disposable AiveMemory configuration')
  await verifyAutomaticCapture(runnerUrl, otherCwd, other.project_id)

  const environment = { language: 'node', package_manager: 'npm' }
  for (const [index, folder] of [cwd, otherCwd].entries()) {
    assert.equal(
      await deliver({
        ...signal,
        cwd: folder,
        session: `practice-${nonce}-${index}`,
        kind: 'test_result',
        summary: 'npm test returned exit code 0',
        exitCode: 0,
        environment,
      }),
      'accepted',
    )
  }
  const shared = (await learned('user')).items.find((memory) => memory.confidence >= 0.8)
  assert.ok(shared, 'Independent verification in two projects should activate applicable shared knowledge')
  const lookupShared = (applicability: typeof environment) =>
    lookup({ provider: 'codex', cwd: otherCwd, query: 'Run npm test', applicability }, timeout())
  assert.ok((await lookupShared(environment)).some((memory) => memory.id === shared.id))
  assert.ok(
    !(await lookupShared({ ...environment, package_manager: 'pnpm' })).some((memory) => memory.id === shared.id),
  )
  assert.equal(
    await deliver({
      ...signal,
      cwd: otherCwd,
      session: `practice-failed-${nonce}`,
      kind: 'test_result',
      summary: 'npm test returned exit code 1',
      exitCode: 1,
      environment,
    }),
    'accepted',
  )
  assert.ok(!(await lookupShared(environment)).some((memory) => memory.id === shared.id))

  for (const [endpoint, payload] of [
    ['directories', { provider: 'codex', cwd: '/unauthorized' }],
    ['lessons', lessonQuery],
  ] as const) {
    const unauthorized = await hub.inject({
      url: `/runner/memory/${endpoint}`,
      method: 'POST',
      headers: { ...runnerHeaders, authorization: `Bearer ${crypto.randomBytes(32).toString('hex')}` },
      payload,
    })
    assert.equal(unauthorized.statusCode, 401)
  }

  const toggle = (enabled: boolean) =>
    request<MemoryDirectory>(`project-directories/${directory.id}`, 'PATCH', { enabled })
  assert.equal((await toggle(false)).enabled, false)
  assert.equal(await discover('antigravity', cwd, timeout()), false)
  assert.deepEqual(await readLessons(), [])
  assert.deepEqual(await readLessons('claude'), [])
  assert.equal(await deliver({ ...signal, item: 'paused' }), 'rejected')
  assert.equal(await discover('codex', otherCwd, timeout()), true)
  assert.equal((await search(projectId)).hits?.[0]?.id, item.id, 'Existing memories remain available for review')
  assert.equal((await setMaster(false)).enabled, false)
  assert.equal(await discover('codex', otherCwd, timeout()), false)
  assert.equal(await discover('codex', `${cwd}-while-off`, timeout()), false)
  assert.ok(!(await dirs()).items.some((entry) => entry.cwd === `${cwd}-while-off`))
  assert.equal(await deliver({ ...signal, item: 'master-paused' }), 'retry')
  assert.deepEqual(await readLessons(), [])
  assert.equal((await setMaster(true)).enabled, true)
  assert.equal(await discover('codex', otherCwd, timeout()), true)
  assert.equal(await discover('codex', cwd, timeout()), false)
  assert.equal((await toggle(true)).enabled, true)
  assert.equal((await readLessons())[0]?.id, item.id)
  assert.equal((await setMaster(false)).enabled, false)
  assert.deepEqual(await readLessons(), [])
  await request('not-a-memory-endpoint', 'GET', undefined, 404)
  if (agent) await verifyMcp(url, agent, projectId, item.id, other.project_id, runtimeToken)
  console.log(
    'AiveOS Hub ↔ Go AiveMemory smoke passed (automatic capture, cross-agent memory, directory pause, Runner isolation)',
  )
  if (browser) {
    console.log(`Memory Center browser test at ${url}/r/smokelong/settings`)
    await pause(90_000)
  }
} finally {
  await hub.close()
  await rm(temporary, { recursive: true, force: true })
}

async function verifyAutomaticCapture(runnerUrl: string, cwd: string, projectId: string) {
  const runner = Fastify()
  let observe: ((event: AgentEvent) => void) | undefined
  const provider = {
    id: 'codex',
    subscribe(listener: (event: AgentEvent) => void) {
      observe = listener
      return () => {
        observe = undefined
      }
    },
    async getSession() {
      return { cwd }
    },
  } as unknown as AgentProvider
  configureMemoryUplink({ hubUrl: runnerUrl, runnerId: 'smokelong', token })
  createMemorySource(runner, config, [provider], 'smokelong')
  try {
    const turn = { threadId: `capture-${nonce}`, turnId: 'turn-1' }
    const items: AgentItem[] = [
      { kind: 'message', role: 'user', id: 'prompt', text: 'Explain how the build stores generated files.' },
      { kind: 'command', id: 'tool', command: 'git diff --stat', status: 'done', output: 'Private tool output' },
      {
        kind: 'message',
        role: 'assistant',
        id: 'reply',
        text: 'The build stores generated files in the output directory.',
      },
    ]
    assert.ok(observe)
    observe({ kind: 'turn.started', ...turn })
    const endpoint = `observations?project_id=${projectId}&runner_id=smokelong&session_id=${turn.threadId}`
    async function observationCount(count: number) {
      let records: { id: string; summary: string; kind: string }[] = []
      for (let attempt = 0; attempt < 40; attempt++) {
        records = (await request<{ items: typeof records }>(endpoint)).items ?? []
        if (records.length >= count) return records
        await pause(250)
      }
      return records
    }
    observe({ kind: 'item.completed', ...turn, item: items[0] })
    assert.equal(
      (await observationCount(1))[0]?.kind,
      'user_prompt',
      'Capture must be visible while the turn is still running',
    )
    for (const item of items) observe({ kind: 'item.completed', ...turn, item })
    observe({ kind: 'turn.completed', status: 'completed', ...turn })
    const saved = await observationCount(4)
    assert.equal(saved.length, 4, 'A normal turn should preserve each source once, including its completion')
    const summaries = saved.map(({ summary }) => summary).join('\n')
    assert.match(summaries, /Explain how the build stores generated files/)
    assert.match(summaries, /git/)
    assert.match(summaries, /The build stores generated files in the output directory/)
    assert.doesNotMatch(summaries, /Private tool output/)
    const prompt = saved.find((observation) => observation.kind === 'user_prompt')
    assert.ok(prompt)
    const removed = await hub.inject({ method: 'DELETE', url: `/api/memory/observations/${prompt.id}` })
    assert.equal(removed.statusCode, 204)
    assert.equal(
      (await request<{ items: { id: string }[] }>(endpoint)).items.some(({ id }) => id === prompt.id),
      false,
    )
  } finally {
    await runner.close()
  }
}

async function verifyMcp(
  url: string,
  agent: string,
  project: string,
  id: string,
  unrelated: string,
  adminToken: string,
) {
  const agentHeaders = { authorization: `Bearer ${agent}`, 'content-type': 'application/json' }
  const profile = await fetch(`${url}/memory/agent/v1/profile`, { headers: agentHeaders })
  assert.equal(profile.status, 200)
  const principal = (await profile.json()) as { admin: boolean; project_ids?: string[] }
  assert.equal(Boolean(principal.admin), false)
  const blocked = await fetch(`${url}/memory/agent/v1/jobs`, {
    method: 'POST',
    headers: agentHeaders,
    body: JSON.stringify({ type: 'backup' }),
  })
  assert.equal(blocked.status, 403)
  const search = await fetch(`${url}/memory/agent/v1/search`, {
    method: 'POST',
    headers: agentHeaders,
    body: JSON.stringify({ query: 'build artifacts', scope: { kind: 'project', project_id: project } }),
  })
  assert.equal(search.status, 200)
  assert.equal(((await search.json()) as { hits: { id: string }[] }).hits[0].id, id)
  const mcpHeaders = { ...agentHeaders, accept: 'application/json, text/event-stream' }
  let next = 0
  const rpc = async <T>(method: string, params: object = {}) => {
    const response = await fetch(`${url}/memory/mcp`, {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: ++next, method, params }),
      signal: AbortSignal.timeout(5_000),
    })
    assert.equal(response.status, 200, await response.clone().text())
    return ((await response.json()) as { result: T }).result
  }
  const protocol = await rpc<{ serverInfo: { name: string }; protocolVersion: string }>('initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'AiveOS smoke', version: '1' },
  })
  assert.ok(protocol.serverInfo.name)
  const tools = await rpc<{ tools: { name: string }[] }>('tools/list')
  assert.equal(tools.tools.length, 7)
  const recall = (project_id: string) =>
    rpc<{ isError?: boolean; structuredContent?: { hits?: { id: string }[] } }>('tools/call', {
      name: 'memory_search',
      arguments: { query: 'build artifacts', scope: { kind: 'project', project_id } },
    })
  assert.equal((await recall(project)).structuredContent?.hits?.[0]?.id, id)
  assert.ok((await recall(unrelated)).isError)
  const admin = await fetch(`${url}/memory/mcp`, {
    method: 'POST',
    body: '{}',
    headers: { ...mcpHeaders, authorization: `Bearer ${adminToken}` },
  })
  assert.equal(admin.status, 401)
  console.log('AiveOS MCP proxy and scoped stdio backing routes passed')
}
