/** Build the compiled application and independent installer/update manager. */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dependencyFingerprint } from '../deploy/lib/release-format.mjs'

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const args = parseArgs()
const outDir = path.resolve(ROOT, String(args.out ?? 'release'))
const allowDirty = flag('allow-dirty')
const skipVerify = flag('skip-verify')
const force = flag('force')
const buildId = args['build-id']
const defaultRepository = process.env.GITHUB_REPOSITORY ?? 'aiveos-app/aiveos'
const releaseUrl = args['release-url'] ?? `https://github.com/${defaultRepository}/releases/download/latest`
const nodeVersion = process.versions.node
const signingKey = process.env.RELEASE_SIGNING_PRIVATE_KEY
  ? crypto.createPrivateKey(process.env.RELEASE_SIGNING_PRIVATE_KEY)
  : undefined
if (signingKey && signingKey.asymmetricKeyType !== 'ed25519') fail('release signing requires an Ed25519 private key')
const signingPublicKey = signingKey
  ? crypto.createPublicKey(signingKey).export({ format: 'der', type: 'spki' }).toString('base64')
  : ''

if (buildId !== undefined && (typeof buildId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(buildId))) {
  fail('--build-id must contain 1–64 letters, digits, dots, underscores or hyphens')
}

const downloadBase = releaseBase(releaseUrl)
const github = /^\/([^/]+\/[^/]+)\/releases\/download\/([^/]+)\/$/.exec(downloadBase.pathname)
const repository = args.repository ?? github?.[1] ?? defaultRepository
const tag = args.tag ?? github?.[2] ?? 'latest'
const channel = tag === 'latest' ? 'latest' : 'stable'
if (typeof repository !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) fail('invalid repository')
if (typeof tag !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(tag)) fail('invalid release tag')
if (github && (github[1] !== repository || github[2] !== tag)) fail('release URL disagrees with repository or tag')

const primarySource = github ? `${downloadBase.origin}/${repository}` : downloadBase.href.replace(/\/+$/, '')
const mirrors = resolveMirrorUrls({
  raw: args['mirror-urls'] ?? args['mirror-url'] ?? process.env.RELEASE_MIRROR_URLS,
  repository,
  primarySource,
})

const appFiles = [
  'package.json',
  'package-lock.json',
  'apps/server/package.json',
  'apps/web/package.json',
  'packages/protocol/package.json',
  'packages/protocol/src',
  'apps/server/dist',
  'apps/web/dist',
  'LICENSE',
]
const managerFiles = {
  'deploy/manager.mjs': 'manager.mjs',
  'deploy/lib/cliArchive.mjs': 'lib/cliArchive.mjs',
  'deploy/lib/cliPackages.mjs': 'lib/cliPackages.mjs',
  'deploy/lib/common.mjs': 'lib/common.mjs',
  'deploy/lib/npmInstall.mjs': 'lib/npmInstall.mjs',
  'deploy/lib/updateMemory.mjs': 'lib/updateMemory.mjs',
  'deploy/lib/dependencies.mjs': 'lib/dependencies.mjs',
  'deploy/lib/httpDownload.mjs': 'lib/httpDownload.mjs',
  'deploy/lib/installConfig.mjs': 'lib/installConfig.mjs',
  'deploy/lib/job.mjs': 'lib/job.mjs',
  'deploy/lib/manifest.mjs': 'lib/manifest.mjs',
  'deploy/lib/mirrors.mjs': 'lib/mirrors.mjs',
  'deploy/lib/net.mjs': 'lib/net.mjs',
  'deploy/lib/pm2.mjs': 'lib/pm2.mjs',
  'deploy/lib/preparedCache.mjs': 'lib/preparedCache.mjs',
  'deploy/lib/releaseSwitch.mjs': 'lib/releaseSwitch.mjs',
  'deploy/lib/windows-process.mjs': 'lib/windows-process.mjs',
  'deploy/lib/release-format.mjs': 'lib/release-format.mjs',
  'deploy/lib/startup-posix.mjs': 'lib/startup-posix.mjs',
  'deploy/lib/startup-windows.mjs': 'lib/startup-windows.mjs',
  'scripts/generate-hub-certs.mjs': 'scripts/generate-hub-certs.mjs',
  LICENSE: 'LICENSE',
}
const serverVersion = readJson(path.join(ROOT, 'apps/server/package.json')).version
const webVersion = readJson(path.join(ROOT, 'apps/web/package.json')).version

step('Checking the source tree')
const status = git(['status', '--porcelain'])
const dirty = status !== null && status.trim().length > 0
if (dirty && !allowDirty) fail(`working tree is dirty:\n${status}\nCommit first or pass --allow-dirty.`)
const commit = git(['rev-parse', 'HEAD'])
if (!commit || !/^[a-f0-9]{40}$/.test(commit)) fail('a Git commit is required to package a release')
const dirtySuffix = dirty ? `-dirty-${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '')}` : ''
ok(`commit ${commit}${dirty ? ' (dirty)' : ''}`)

if (!skipVerify) {
  step('Running tests and a full build')
  npm(['test'])
  npm(['run', 'build:all'])
} else {
  ok('Using previously built application outputs')
}

const built = readJson(path.join(ROOT, 'apps/server/dist/version.json'))
if (built.version !== serverVersion || typeof built.commit !== 'string' || !commit.startsWith(built.commit)) {
  fail('server build stamp does not match the current Git commit or version')
}
if (!dirty && built.dirty) fail('server build stamp marks the application as dirty')

fs.mkdirSync(outDir, { recursive: true })
const archiveStamp = `${commit.slice(0, 12)}${buildId ? `-b${buildId}` : ''}${dirtySuffix}`
const metadata = {
  format: 2,
  generatedAt: new Date().toISOString(),
  repository,
  tag,
  channel,
  commit,
  ...(buildId ? { buildId } : {}),
  dirty,
  nodeVersion,
  serverVersion,
  webVersion,
}

const stage = fs.mkdtempSync(path.join(outDir, '.stage-app-'))
let fingerprint
let app
try {
  step('Staging the prebuilt application')
  for (const entry of appFiles) copy(entry, path.join(ROOT, entry), path.join(stage, entry))
  promoteRuntimeCodex(stage)
  fingerprint = dependencyFingerprint(stage, nodeVersion)
  // The packaged stamp uses the full source identity for restart reconciliation.
  const stamp = path.join(stage, 'apps/server/dist/version.json')
  writeJson(stamp, { ...readJson(stamp), commit, dirty })
  writeJson(path.join(stage, 'RELEASE.json'), { ...metadata, dependencyFingerprint: fingerprint })
  app = packageArchive(stage, `aiveos-app-${archiveStamp}.tar.gz`, [
    './RELEASE.json',
    './package-lock.json',
    './apps/server/dist/distributed/hub.js',
    './apps/server/dist/distributed/runner.js',
    './apps/web/dist/index.html',
  ])
} finally {
  fs.rmSync(stage, { recursive: true, force: true })
}

const managerStage = fs.mkdtempSync(path.join(outDir, '.stage-manager-'))
let manager
try {
  step('Staging the independent manager')
  for (const [source, target] of Object.entries(managerFiles)) {
    copy(source, path.join(ROOT, source), path.join(managerStage, target))
  }
  manager = packageArchive(managerStage, `aiveos-manager-${archiveStamp}.tar.gz`, ['./manager.mjs'])
} finally {
  fs.rmSync(managerStage, { recursive: true, force: true })
}

const native = {}
if (args['native-dir']) {
  for (const name of fs.readdirSync(path.resolve(ROOT, String(args['native-dir'])))) {
    const match = /^node-pty-([\w.]+)-(linux-(?:x64|arm64))-abi(\d+)\.tar\.gz$/.exec(name)
    if (!match) continue
    const [, nodePtyVersion, platform, nodeAbi] = match
    const lockedVersion = readJson(path.join(ROOT, 'package-lock.json')).packages['node_modules/node-pty']?.version
    if (nodePtyVersion !== lockedVersion || nodeAbi !== process.versions.modules)
      fail(`native package mismatch: ${name}`)
    const destination = path.join(outDir, `aiveos-native-${platform}-${archiveStamp}.tar.gz`)
    ensureNew(destination)
    fs.copyFileSync(path.join(path.resolve(ROOT, String(args['native-dir'])), name), destination)
    validateArchive(destination, ['./node_modules/node-pty/build/Release/pty.node'], true)
    native[platform] = { ...artifact(destination), nodeAbi, nodePtyVersion }
  }
  if (!native['linux-x64'] || !native['linux-arm64'])
    fail('native directory must contain Linux x64 and arm64 node-pty packages')
}

const installers = {}
step('Creating one-line installers')
for (const role of ['hub', 'runner']) {
  const variables = {
    ROLE: role,
    CHANNEL: channel,
    REPOSITORY: repository,
    MANIFEST_URL: new URL('manifest.json', downloadBase).href,
    MANAGER_URL: manager.url,
    MANAGER_SHA256: manager.sha256,
    MIRROR_URLS: mirrors.join(','),
    NODE_VERSION: `v${nodeVersion}`,
    MANIFEST_PUBLIC_KEY: signingPublicKey,
  }
  for (const extension of ['sh', 'ps1']) {
    const template = fs.readFileSync(path.join(ROOT, 'deploy', `bootstrap.${extension}`), 'utf8').replace(/\r\n/g, '\n')
    const source = template.replace(/@([A-Z0-9_]+)@/g, (_, key) => {
      if (!Object.hasOwn(variables, key)) fail(`unknown installer template variable: ${key}`)
      const value = variables[key]
      return extension === 'sh' ? `'${value.replace(/'/g, "'\"'\"'")}'` : `'${value.replace(/'/g, "''")}'`
    })
    const file = `${role}-install.${extension}`
    const destination = path.join(outDir, file)
    fs.writeFileSync(destination, source, { mode: 0o755 })
    installers[file] = artifact(destination)
    ok(file)
  }
}

const manifest = {
  ...metadata,
  ...(mirrors.length ? { mirrors } : {}),
  dependencyFingerprint: fingerprint,
  artifacts: { app, manager, native },
  installers,
}
const manifestPath = path.join(outDir, 'manifest.json')
writeJson(manifestPath, manifest)
const entries = [app, manager, ...Object.values(native), ...Object.values(installers), artifact(manifestPath)]
if (signingKey) {
  const signaturePath = path.join(outDir, 'manifest.sig')
  fs.writeFileSync(
    signaturePath,
    `${crypto.sign(null, fs.readFileSync(manifestPath), signingKey).toString('base64')}\n`,
  )
  entries.push(artifact(signaturePath))
}
fs.writeFileSync(
  path.join(outDir, 'SHA256SUMS'),
  `${entries.map(({ sha256, file }) => `${sha256}  ${file}`).join('\n')}\n`,
)
step('Done')

function parseArgs() {
  const values = {}
  for (const token of process.argv.slice(2)) {
    if (!token.startsWith('--')) fail(`unexpected argument: ${token}`)
    const eq = token.indexOf('=')
    const key = token.slice(2, eq === -1 ? undefined : eq)
    const val = eq === -1 ? true : token.slice(eq + 1)
    if (key === 'mirror-url' && Object.hasOwn(values, key)) {
      values[key] = Array.isArray(values[key]) ? [...values[key], val] : [values[key], val]
    } else {
      values[key] = val
    }
  }
  return values
}

function resolveMirrorUrls({ raw, repository: repo, primarySource: primary }) {
  const tokens = (Array.isArray(raw) ? raw : raw === undefined ? [] : [raw])
    .flatMap((entry) => String(entry).split(/[\s,]+/))
    .map((entry) => entry.trim())
    .filter(Boolean)
  if (tokens.length === 1 && ['none', 'off', 'disabled'].includes(tokens[0].toLowerCase())) return []
  const defaults = repo === 'aiveos-app/aiveos' ? ['https://gitee.com/aiveos-app/aiveos'] : []
  const seen = new Set([primary])
  const resolved = []
  for (const candidate of [...defaults, ...tokens]) {
    const parsed = releaseBase(candidate)
    const normalized = parsed.href.replace(/\/+$/, '')
    if (seen.has(normalized)) continue
    seen.add(normalized)
    resolved.push(normalized)
  }
  return resolved
}

function flag(name) {
  return args[name] === true || args[name] === 'true'
}

function releaseBase(value) {
  const url = new URL(`${String(value).replace(/\/+$/, '')}/`)
  const loopback = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((!loopback && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash) {
    fail('--release-url must point to an HTTPS release asset directory (HTTP is allowed on loopback for testing)')
  }
  return url
}

function promoteRuntimeCodex(root) {
  const pkgPath = path.join(root, 'package.json')
  const lockPath = path.join(root, 'package-lock.json')
  const pkg = readJson(pkgPath)
  const lock = readJson(lockPath)
  // Codex is a dev dependency in the source checkout for type generation. The
  // deployment uses its pinned CLI as a production fallback as well.
  const codex = pkg.devDependencies?.['@openai/codex'] ?? pkg.dependencies?.['@openai/codex']
  if (!codex) fail('the app must declare a pinned Codex runtime')
  pkg.dependencies = { ...pkg.dependencies, '@openai/codex': codex }
  if (pkg.devDependencies) delete pkg.devDependencies['@openai/codex']
  lock.packages[''].dependencies = pkg.dependencies
  if (lock.packages[''].devDependencies) delete lock.packages[''].devDependencies['@openai/codex']
  for (const key of Object.keys(lock.packages)) {
    if (/^node_modules\/@openai\/codex(?:-|$)/.test(key)) delete lock.packages[key].dev
  }
  writeJson(pkgPath, pkg)
  writeJson(lockPath, lock)
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}
function writeJson(file, data) {
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`)
}
function fail(message) {
  console.error(`release: ${message}`)
  process.exit(1)
}
function step(message) {
  console.log(`\n==> ${message}`)
}
function ok(message) {
  console.log(`    ${message}`)
}
function git(gitArgs) {
  const result = spawnSync('git', ['-C', ROOT, ...gitArgs], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  return result.status === 0 ? result.stdout.trim() : null
}
function npm(npmArgs) {
  const cli = [
    process.env.npm_execpath,
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ].find((candidate) => candidate?.endsWith('npm-cli.js') && fs.existsSync(candidate))
  const result = cli
    ? spawnSync(process.execPath, [cli, ...npmArgs], { cwd: ROOT, stdio: 'inherit' })
    : spawnSync('npm', npmArgs, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' })
  if (result.status !== 0) fail(`npm ${npmArgs.join(' ')} exited with ${result.status}`)
}
function artifact(filePath) {
  const file = path.basename(filePath)
  return {
    file,
    url: new URL(encodeURIComponent(file), downloadBase).href,
    bytes: fs.statSync(filePath).size,
    sha256: crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex'),
  }
}
function ensureNew(file) {
  if (fs.existsSync(file) && !force) fail(`${path.relative(ROOT, file)} already exists; pass --force to replace it`)
}

function copy(relative, source, destination) {
  const stat = fs.lstatSync(source)
  if (stat.isSymbolicLink()) fail(`refusing to package a symbolic link: ${relative}`)
  if (stat.isDirectory()) {
    fs.mkdirSync(destination, { recursive: true })
    for (const child of fs.readdirSync(source, { withFileTypes: true })) {
      if (['node_modules', '.git', 'generated', 'fixtures'].includes(child.name)) continue
      if (/\.test\.(ts|tsx|mts|mjs|js)$/.test(child.name)) continue
      copy(path.posix.join(relative, child.name), path.join(source, child.name), path.join(destination, child.name))
    }
  } else if (stat.isFile()) {
    fs.mkdirSync(path.dirname(destination), { recursive: true })
    fs.copyFileSync(source, destination)
  }
}

function tarCommand() {
  const candidates = [
    process.env.TAR,
    process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : null,
    'tar',
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (spawnSync(candidate, ['--version'], { encoding: 'utf8' }).status === 0) return candidate
  }
  fail('tar is required to create release archives')
}

function packageArchive(root, name, required) {
  const destination = path.join(outDir, name)
  ensureNew(destination)
  const result = spawnSync(tarCommand(), ['-czf', destination, '-C', root, '.'], { stdio: 'inherit' })
  if (result.status !== 0) fail(`tar exited with ${result.status}`)
  validateArchive(destination, required)
  const entry = artifact(destination)
  ok(`${name} (${Math.round(entry.bytes / 1024)} KB)`)
  return entry
}

function validateArchive(destination, required, nativeOnly = false) {
  const list = spawnSync(tarCommand(), ['-tzf', destination], { encoding: 'utf8' })
  if (list.status !== 0) fail('the archive cannot be listed')
  const names = list.stdout.split(/\r?\n/).filter(Boolean)
  const forbidden = [
    /(^|\/)\.aiveos\//,
    /(^|\/)\.multi-runner\//,
    /(^|\/)certs\//,
    /(^|\/)\.git\//,
    /(^|\/)\.env(?:$|\.)/,
    /(^|\/)aiveos\.env$/,
    /\.(pem|key|p12|pfx)$/,
    /(^|\/)runner-credentials\.json$/,
  ]
  for (const name of names) {
    if (name.startsWith('/') || name.includes('\\') || name.split('/').includes('..') || /^[A-Za-z]:/.test(name)) {
      fail(`archive contains an unsafe path: ${name}`)
    }
    if (forbidden.some((pattern) => pattern.test(name))) fail(`archive contains a forbidden entry: ${name}`)
    if (nativeOnly) {
      if (
        ![
          './',
          './node_modules/',
          './node_modules/node-pty/',
          './node_modules/node-pty/LICENSE',
          './node_modules/node-pty/build/',
          './node_modules/node-pty/build/Release/',
          './node_modules/node-pty/build/Release/pty.node',
          './node_modules/node-pty/build/Release/spawn-helper',
        ].includes(name)
      )
        fail(`unexpected native asset: ${name}`)
    } else if (/(^|\/)node_modules\//.test(name)) {
      fail(`archive contains dependencies: ${name}`)
    }
  }
  for (const name of required) if (!names.includes(name)) fail(`archive is missing ${name}`)
}
