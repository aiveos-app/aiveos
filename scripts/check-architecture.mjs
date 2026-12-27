/**
 * Repository architecture & maintainability gate.
 *
 * Enforces:
 * 1. Single-file line limits (production <= 500 lines, tests <= 800 lines).
 * 2. Zero circular dependencies across server, web, and deploy modules.
 * 3. Layer boundaries:
 *    - apps/server/src/{routes,ws,distributed}/** must not import concrete provider directories.
 *    - apps/web/src/components/** must not import apps/web/src/pages/**.
 *    - packages/protocol/** must not import apps/**.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const PROD_MAX_LINES = 500
const TEST_MAX_LINES = 800
const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage', 'generated', '.git', '.playwright-cli'])
const CODE_EXT_RE = /\.(ts|tsx|js|mjs|cjs)$/
const TEST_FILE_RE = /\.test\.(ts|tsx|js|mjs|cjs)$/
const CONCRETE_PROVIDERS = /^(claude|codex|opencode|antigravity)\//

function collectFiles(rootDir) {
  const results = []
  function walk(dir) {
    if (!fs.existsSync(dir)) return
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(ent.name)) continue
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) walk(full)
      else if (CODE_EXT_RE.test(ent.name)) results.push(full)
    }
  }
  walk(rootDir)
  return results
}

function relFrom(base, file) {
  return path.relative(base, file).replace(/\\/g, '/')
}

function extractRelativeImports(src) {
  const staticRe = /^\s*(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"](\.[^'"]+)['"]/gm
  const dynamicRe = /\bimport\(\s*['"](\.[^'"]+)['"]\s*\)/g
  return [...Array.from(src.matchAll(staticRe), (m) => m[1]), ...Array.from(src.matchAll(dynamicRe), (m) => m[1])]
}

function checkLineCounts() {
  const violations = []
  for (const dir of ['apps', 'packages', 'deploy', 'scripts']) {
    for (const file of collectFiles(path.join(ROOT, dir))) {
      const rel = relFrom(ROOT, file)
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).length
      const isTest = TEST_FILE_RE.test(rel)
      const limit = isTest ? TEST_MAX_LINES : PROD_MAX_LINES
      if (lines > limit) {
        violations.push({ rel, lines, limit, kind: isTest ? 'test' : 'prod' })
      }
    }
  }
  violations.sort((a, b) => b.lines - a.lines)
  return violations
}

function analyzeGraph(
  baseRel,
  { checkServerLayers = false, checkWebLayers = false, checkProtocolLayers = false } = {},
) {
  const baseDir = path.join(ROOT, baseRel)
  const files = collectFiles(baseDir).filter((f) => !TEST_FILE_RE.test(f))
  const fileSet = new Set(files.map((f) => relFrom(baseDir, f)))
  const edges = new Map()
  const layerViolations = []

  for (const file of files) {
    const r = relFrom(baseDir, file)
    const src = fs.readFileSync(file, 'utf8')
    const targets = new Set()
    for (const spec of extractRelativeImports(src)) {
      if (checkProtocolLayers && /(?:^|\/)apps\//.test(spec)) {
        layerViolations.push(`${baseRel}/${r} -> ${spec} (protocol must not import apps)`)
      }
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(r), spec))
      const candidates = [
        resolved,
        resolved.replace(/\.js$/, '.ts'),
        resolved.replace(/\.js$/, '.tsx'),
        `${resolved}.ts`,
        `${resolved}.tsx`,
        `${resolved}.mjs`,
        `${resolved}/index.ts`,
        `${resolved}/index.tsx`,
      ]
      const hit = candidates.find((c) => fileSet.has(c))
      if (!hit || hit === r) continue
      targets.add(hit)
      if (checkServerLayers && /^(routes|ws|distributed)\//.test(r) && CONCRETE_PROVIDERS.test(hit)) {
        layerViolations.push(
          `${baseRel}/${r} -> ${baseRel}/${hit} (routes/ws/distributed must not import concrete provider)`,
        )
      }
      if (checkWebLayers && r.startsWith('components/') && hit.startsWith('pages/')) {
        layerViolations.push(`${baseRel}/${r} -> ${baseRel}/${hit} (component must not import page)`)
      }
    }
    edges.set(r, [...targets])
  }

  // Detect cycles using DFS with normalized cycle deduplication.
  const state = new Map() // 0/undef=unvisited, 1=visiting, 2=done
  const seenCycles = new Set()
  const cycles = []
  function dfs(node, stack) {
    state.set(node, 1)
    for (const next of edges.get(node) ?? []) {
      const nextState = state.get(next) ?? 0
      if (nextState === 0) {
        dfs(next, [...stack, next])
      } else if (nextState === 1) {
        const idx = stack.indexOf(next)
        if (idx >= 0) {
          const cycleNodes = stack.slice(idx)
          const minIdx = cycleNodes.reduce((best, cur, i) => (cur < cycleNodes[best] ? i : best), 0)
          const normalized = [...cycleNodes.slice(minIdx), ...cycleNodes.slice(0, minIdx)]
          const key = normalized.join(' -> ')
          if (!seenCycles.has(key)) {
            seenCycles.add(key)
            cycles.push(`${baseRel}: ${normalized.concat(normalized[0]).join(' -> ')}`)
          }
        }
      }
    }
    state.set(node, 2)
  }
  for (const node of edges.keys()) {
    if ((state.get(node) ?? 0) === 0) dfs(node, [node])
  }

  return { cycles, layerViolations }
}

const lineViolations = checkLineCounts()
const graphs = [
  analyzeGraph('apps/server/src', { checkServerLayers: true }),
  analyzeGraph('apps/web/src', { checkWebLayers: true }),
  analyzeGraph('packages/protocol/src', { checkProtocolLayers: true }),
  analyzeGraph('deploy'),
]

const cycles = graphs.flatMap((g) => g.cycles)
const layerViolations = graphs.flatMap((g) => g.layerViolations)

if (lineViolations.length === 0 && cycles.length === 0 && layerViolations.length === 0) {
  console.log('Architecture check passed: 0 oversized files, 0 circular dependencies, 0 layer violations.')
  process.exit(0)
}

if (lineViolations.length > 0) {
  console.error(`\nOversized files (${lineViolations.length}):`)
  for (const v of lineViolations) {
    console.error(`  [${v.kind}] ${v.lines}/${v.limit}  ${v.rel}`)
  }
}
if (cycles.length > 0) {
  console.error(`\nCircular dependencies (${cycles.length}):`)
  for (const c of cycles) console.error(`  ${c}`)
}
if (layerViolations.length > 0) {
  console.error(`\nLayer violations (${layerViolations.length}):`)
  for (const l of layerViolations) console.error(`  ${l}`)
}
process.exit(1)
