/** Read-only memory accounting for the independent installer. Values are bytes. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const MiB = 1024 * 1024
export const MEMORY_DEFERRED = 'update_memory_pressure'
const posix = path.posix

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim()
  } catch {
    return ''
  }
}

function number(text) {
  return /^\d+$/.test(text) ? Number(text) : undefined
}

function stat(text, key) {
  return number(text.match(new RegExp(`^${key}\\s+(\\d+)`, 'm'))?.[1])
}

function unescapePath(value) {
  return value.replace(/\\(040|011|012|134)/g, (_, octal) => String.fromCharCode(Number.parseInt(octal, 8)))
}

// Map membership to the actual mount, including bind-mounted subtrees and
// namespace-relative paths. Never walk out of the visible controller mount.
export function memoryGroups(read = readText) {
  const membership = {}
  for (const entry of read('/proc/self/cgroup').split('\n')) {
    const match = entry.match(/^\d+:([^:]*):(\/.*)$/)
    if (!match) continue
    if (!match[1]) membership[2] = match[2]
    else if (match[1].split(',').includes('memory')) membership[1] = match[2]
  }
  const groups = []
  const mounts = read('/proc/self/mountinfo')
  for (const line of mounts.split('\n')) {
    const [fields, info] = line.split(' - ')
    const [fsType, , options] = info?.split(' ') ?? []
    const v2 = fsType === 'cgroup2'
    if (!v2 && !(fsType === 'cgroup' && options?.split(',').includes('memory'))) continue
    const member = membership[v2 ? 2 : 1]
    const [, , , root, mount] = fields.split(' ')
    if (!member || !mount?.startsWith('/') || !root?.startsWith('/')) continue
    const base = posix.resolve(unescapePath(mount))
    const relative = posix.relative(unescapePath(root), member)
    const suffix = relative === '..' || relative.startsWith('../') ? member : relative
    // Some cgroup namespaces hide the prefix or report "/../..." at the root.
    const leaf = member.split('/').includes('..') ? base : posix.join(base, suffix)
    addHierarchy(leaf, base, v2)
  }
  if (!groups.length) {
    for (const [version, member] of Object.entries(membership)) {
      const base = version === '2' ? '/sys/fs/cgroup' : '/sys/fs/cgroup/memory'
      addHierarchy(member.split('/').includes('..') ? base : posix.join(base, member), base, version === '2')
    }
  }
  function addHierarchy(member, base, v2) {
    const leaf = posix.resolve(member)
    for (let dir = leaf; ; dir = posix.dirname(dir)) {
      groups.push({ dir, v2, leaf: dir === leaf })
      if (dir === base || dir === '/') break
    }
  }
  return groups
}

function groupMemory({ dir, v2 }, read) {
  const get = (key) => read(posix.join(dir, `memory.${key}`))
  const limit = number(get(v2 ? 'max' : 'limit_in_bytes'))
  const high = number(get(v2 ? 'high' : 'soft_limit_in_bytes'))
  const usage = number(get(v2 ? 'current' : 'usage_in_bytes'))
  if (limit === undefined && high === undefined) {
    if (usage === undefined && get('max') !== 'max' && get('high') !== 'max') return null
    return { available: Infinity, soft: Infinity }
  }
  // v1 uses a huge sentinel instead of "max". Subtract inactive file pages
  // only, not all "file"/"cache" (these can include tmpfs and active pages).
  const stats = get('stat')
  const inactive = (!v2 ? stat(stats, 'total_inactive_file') : undefined) ?? stat(stats, 'inactive_file') ?? 0
  const used = usage === undefined ? 0 : Math.max(0, usage - inactive)
  return {
    limit,
    available: Math.max(0, (limit ?? Infinity) - used),
    soft: Math.max(0, (high ?? Infinity) - used),
    incomplete: usage === undefined,
  }
}

export function memorySnapshot({
  platform = process.platform,
  read = readText,
  groups = platform === 'linux' ? memoryGroups(read) : [],
  free = os.freemem(),
  isolated,
  fallback,
} = {}) {
  const kib = platform === 'linux' ? stat(read('/proc/meminfo'), 'MemAvailable:') : undefined
  let available = kib !== undefined ? kib * 1024 : free
  let soft = Infinity
  let outer = available
  let bounded
  let observed = false
  let uncertain = platform === 'linux' && kib === undefined
  for (const group of groups) {
    const memory = groupMemory(group, read)
    if (!memory) continue
    observed = true
    available = Math.min(available, memory.available)
    soft = Math.min(soft, memory.soft)
    uncertain ||= Boolean(memory.incomplete)
    // A supervisor may have already isolated *only* the manager in a
    // 448-768 MiB group. Keep the service reserve in the enclosing groups.
    if (group.leaf && memory.limit <= 768 * MiB && memory.limit >= 448 * MiB) {
      const procs = read(posix.join(group.dir, 'cgroup.procs')).trim().split(/\s+/)
      const descendants = stat(read(posix.join(group.dir, 'cgroup.stat')), 'nr_descendants')
      if (
        isolated === group.dir ||
        (group.v2 && descendants === 0 && procs.length === 1 && procs[0] === String(process.pid))
      ) {
        bounded = group.dir
        continue
      }
    }
    outer = Math.min(outer, memory.available)
  }
  if (platform === 'linux' && ((!observed && groups.length) || uncertain)) {
    fallback ??= process.availableMemory?.()
    uncertain ||= groups.length > 0 && !observed && !Number.isFinite(fallback)
    if (Number.isFinite(fallback)) {
      available = Math.min(available, fallback)
      outer = Math.min(outer, fallback)
    }
  }
  return { available, soft, outer, bounded, uncertain }
}

// A watchdog is a best-effort early abort, never a kernel-enforced limit.
// Sample the actual shared headroom, including ancestors, as other workloads
// can grow independently of npm. Warn once per command, then preserve 128 MiB.
export function reserveGuard(note, snapshot) {
  let warned = false
  return () => {
    const { outer } = snapshot()
    if (!warned && outer < 256 * MiB) {
      warned = true
      note?.(`Low memory: ${Math.floor(outer / MiB)} MiB shared headroom`)
    }
    return outer < 128 * MiB
  }
}

// Hot npm caches reached 2166 MiB in Linux tests. Leave ~900 MiB for
// other work on the fast path. The serial install ran inside 320/448 MiB.
export function memoryPlan(snapshot = memorySnapshot()) {
  const { available, soft = Infinity, outer = available, bounded, uncertain } = snapshot
  if (!Number.isFinite(available) || outer < 640 * MiB || available < (bounded ? 320 : 640) * MiB)
    return { mode: 'defer' }
  const budget = Math.min(available, soft)
  if (!uncertain && budget >= 3072 * MiB) return { mode: 'normal' }
  const [high, max] = budget < 1024 * MiB ? [320, 448] : budget < 2048 * MiB ? [448, 640] : [512, 768]
  return { mode: 'serial', high: high * MiB, max: max * MiB, isolated: bounded }
}
