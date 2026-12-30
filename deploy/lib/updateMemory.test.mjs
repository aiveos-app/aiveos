import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { runNpmWithMirrorFallback } from './npmInstall.mjs'
import { MiB, memoryGroups, memoryPlan, memorySnapshot } from './updateMemory.mjs'

const bytes = (mb) => String(mb * MiB)
const system = {
  '/proc/meminfo': 'MemTotal: 33554432 kB\nMemAvailable: 8388608 kB',
  '/proc/self/cgroup': '0::/tenant/scope/task',
  '/proc/self/mountinfo': '7 2 0:26 /tenant /cg rw - cgroup2 none rw',
  '/cg/scope/task/memory.max': 'max',
  '/cg/scope/task/memory.high': 'max',
}
function snapshot(files, fallback = 8 * 1024 * MiB) {
  return memorySnapshot({ platform: 'linux', read: (file) => files[file] ?? '', free: 0, fallback })
}

test('uses current memory and preserves an unrestricted install at and above 3 GiB', () => {
  const choose = (available) => memoryPlan({ available: available * MiB })
  assert.equal(choose(639).mode, 'defer')
  assert.equal(choose(640).mode, 'serial')
  assert.equal(choose(1023).max, 448 * MiB)
  assert.equal(choose(1024).max, 640 * MiB)
  assert.equal(choose(2048).max, 768 * MiB)
  assert.equal(choose(3071).mode, 'serial')
  assert.deepEqual(choose(3072), { mode: 'normal' })
  assert.equal(memoryPlan(snapshot(system)).mode, 'normal')
  assert.equal(memoryPlan(snapshot({ ...system, '/proc/self/cgroup': '' })).mode, 'normal')
  assert.equal(memoryPlan(snapshot({ ...system, '/proc/meminfo': 'MemAvailable: 524288 kB' })).mode, 'defer')
  assert.equal(memoryPlan(memorySnapshot({ platform: 'win32', free: 900 * MiB })).mode, 'serial')
  assert.equal(memoryPlan(memorySnapshot({ platform: 'darwin', free: 4000 * MiB })).mode, 'normal')
})

test('v2 walks ancestors of bind mounts, allowing inactive file reclaim but not active file or shmem', () => {
  const files = {
    ...system,
    '/cg/scope/memory.max': bytes(1024),
    '/cg/scope/memory.current': bytes(980),
    '/cg/scope/memory.stat': `inactive_file ${bytes(700)}\nactive_file ${bytes(120)}\nshmem ${bytes(30)}`,
    '/cg/memory.max': bytes(6144),
    '/cg/memory.current': bytes(4300),
  }
  const stats = snapshot(files, 44 * MiB)
  assert.equal(stats.available, 744 * MiB)
  assert.equal(memoryPlan(stats).high, 320 * MiB)
  assert.equal(memoryPlan(snapshot({ ...files, '/cg/memory.current': bytes(5600) })).mode, 'defer')
  const soft = snapshot({ ...files, '/cg/scope/memory.max': 'max', '/cg/scope/memory.high': bytes(512) })
  assert.equal(soft.soft, 232 * MiB)
  assert.equal(memoryPlan(soft).mode, 'serial')
  const incomplete = snapshot({ ...files, '/cg/scope/memory.current': '' }, 300 * MiB)
  assert.equal(memoryPlan(incomplete).mode, 'defer')
})

test('relative cgroup namespace paths stay inside the visible mount even without mountinfo', () => {
  for (const [member, leaf] of [
    ['/scope/task', '/cg/scope/task'],
    ['/../outside', '/cg'],
    ['/', '/cg'],
  ]) {
    const files = { ...system, '/proc/self/cgroup': `0::${member}` }
    const groups = memoryGroups((p) => files[p] ?? '')
    assert.equal(groups[0].dir, leaf)
    assert.equal(groups.at(-1).dir, '/cg')
  }
  const files = {
    ...system,
    '/proc/self/mountinfo': '',
    '/sys/fs/cgroup/tenant/memory.max': bytes(1000),
    '/sys/fs/cgroup/tenant/memory.current': bytes(360),
  }
  assert.equal(snapshot(files).available, 640 * MiB)
})

test('v1 honors the tightest controller, hierarchical inactive pages, soft limits and escaped mounts', () => {
  const files = {
    ...system,
    '/proc/self/cgroup': '9:cpu:/other\n6:memory,freezer:/parent/hub',
    '/proc/self/mountinfo': '8 3 0:2 / /c\\040g rw - cgroup none rw,memory,freezer',
    '/c g/parent/hub/memory.limit_in_bytes': '9223372036854771712',
    '/c g/parent/hub/memory.usage_in_bytes': bytes(128),
    '/c g/parent/memory.limit_in_bytes': bytes(5120),
    '/c g/parent/memory.soft_limit_in_bytes': bytes(2048),
    '/c g/parent/memory.usage_in_bytes': bytes(1800),
    '/c g/parent/memory.stat': `inactive_file ${bytes(200)}\ntotal_inactive_file ${bytes(700)}`,
  }
  assert.equal(snapshot(files).available, 4020 * MiB)
  assert.equal(snapshot(files).soft, 948 * MiB)
  assert.equal(memoryPlan(snapshot(files)).mode, 'serial')
  assert.equal(memoryPlan(snapshot({ ...files, '/c g/parent/memory.limit_in_bytes': bytes(1500) })).mode, 'defer')
})

test('448 MiB isolated manager can run, a shared or exhausted parent must defer', () => {
  const files = {
    ...system,
    '/cg/scope/task/memory.max': bytes(448),
    '/cg/scope/task/memory.high': bytes(320),
    '/cg/scope/task/memory.current': bytes(80),
    '/cg/scope/task/cgroup.stat': 'nr_descendants 0',
    '/cg/scope/task/cgroup.procs': String(process.pid),
  }
  const plan = memoryPlan(snapshot(files))
  assert.equal(plan.mode, 'serial')
  assert.equal(plan.isolated, '/cg/scope/task')
  assert.equal(memoryPlan(snapshot({ ...files, '/cg/scope/task/cgroup.procs': `${process.pid}\n27` })).mode, 'defer')
  assert.equal(memoryPlan(snapshot({ ...files, '/cg/scope/task/cgroup.stat': 'nr_descendants 1' })).mode, 'defer')
  assert.equal(
    memoryPlan(snapshot({ ...files, '/cg/scope/memory.max': bytes(760), '/cg/scope/memory.current': bytes(200) })).mode,
    'defer',
  )
  assert.equal(memoryPlan(snapshot({ ...files, '/cg/scope/task/memory.current': bytes(129) })).mode, 'defer')
})

function mockNpm(t, script) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'aiveos-guard-'))
  const saved = process.env.npm_execpath
  process.env.npm_execpath = path.join(cwd, 'npm-cli.js')
  fs.writeFileSync(process.env.npm_execpath, `require('node:fs').appendFileSync('calls', 'ci\\n');${script}`)
  t.after(() => {
    if (saved === undefined) delete process.env.npm_execpath
    else process.env.npm_execpath = saved
    fs.rmSync(cwd, { recursive: true, force: true })
  })
  return cwd
}

test('npm 137 and reported ENOMEM never trigger another registry attempt', async (t) => {
  const cwd = mockNpm(t, "if(process.env.CRASH)console.error('ENOMEM');process.exit(process.env.CRASH ? 1 : 137)")
  for (const CRASH of ['', 'yes']) {
    await assert.rejects(
      runNpmWithMirrorFallback(['ci'], { cwd, env: { CRASH } }, { env: { AIVEOS_NPM_MIRROR: 'https://example.test' } }),
      /update_memory_pressure/,
    )
  }
  assert.equal(fs.readFileSync(path.join(cwd, 'calls'), 'utf8'), 'ci\nci\n')
})

test('unprivileged serial watchdog warns, stops a real child and skips fallback on falling shared headroom', {
  timeout: 8000,
}, async (t) => {
  const cwd = mockNpm(t, 'setTimeout(()=>process.exit(0), 5000)')
  const nativeRead = fs.readFileSync
  let free = 900 * MiB
  t.mock.method(os, 'freemem', () => free)
  t.mock.method(fs, 'readFileSync', (file, ...rest) => {
    if (file === '/proc/self/cgroup' || file === '/proc/self/mountinfo') return ''
    if (file === '/proc/meminfo') return `MemAvailable: ${free / 1024} kB`
    return nativeRead(file, ...rest)
  })
  const notes = []
  const timer = setInterval(() => {
    if (fs.existsSync(path.join(cwd, 'calls')))
      free = notes.some((s) => s.startsWith('Low memory')) ? 120 * MiB : 192 * MiB
  }, 50)
  t.after(() => clearInterval(timer))
  const options = { cwd, plan: memoryPlan({ available: free }), note: (text) => notes.push(text) }
  await assert.rejects(
    runNpmWithMirrorFallback(['ci'], options, { env: { AIVEOS_NPM_MIRROR: 'https://example.test' } }),
    /update_memory_pressure/,
  )
  assert.match(notes[0], /watchdog.*no added cgroup limit/)
  assert.equal(notes.filter((s) => s.startsWith('Low memory')).length, 1)
  assert.equal(fs.readFileSync(path.join(cwd, 'calls'), 'utf8'), 'ci\n')
})
