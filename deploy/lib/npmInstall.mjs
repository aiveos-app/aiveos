/** npm installation and mirror retries for the standalone manager. */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { fail, isWindows, npmCliPath, runNpm } from './common.mjs'
import { readMirrorHealth, recordNpmRegistrySuccess, resolveNpmRegistries } from './mirrors.mjs'
import { childEnv } from './pm2.mjs'
import { MEMORY_DEFERRED, MiB, memoryGroups, memorySnapshot, reserveGuard } from './updateMemory.mjs'

// Use only an already delegated controller. No sudo, changes to the parent,
// systemd service, or moves of the manager/Hub into a restricted group.
function npmGroup(groups, plan) {
  if (plan.isolated) return
  for (const { dir, v2, leaf } of groups) {
    if (!v2 || !leaf) continue
    let child
    try {
      if (!fs.readFileSync(path.join(dir, 'cgroup.subtree_control'), 'utf8').split(/\s+/).includes('memory')) continue
      // Namespace-relative /../ paths and bind mounts can map to an ancestor.
      // Only an exact membership match permits creating a nested cgroup.
      if (!fs.readFileSync(path.join(dir, 'cgroup.procs'), 'utf8').split(/\s+/).includes(String(process.pid))) continue
      child = fs.mkdtempSync(path.join(dir, 'aiveos-npm-'))
      fs.writeFileSync(path.join(child, 'memory.high'), String(plan.high))
      fs.writeFileSync(path.join(child, 'memory.max'), String(plan.max))
      return child
    } catch {
      removeGroup(child)
    }
  }
}

function removeGroup(dir) {
  if (!dir) return
  try {
    fs.rmdirSync(dir)
  } catch {
    // A kernel may still account for exiting tasks here. Never remove a parent.
  }
}

const OOM = /ENOMEM|out of memory|allocation failed|cannot allocate memory|signal SIGKILL|code 137/i

export async function installNpm(args, options) {
  const cli = npmCliPath()
  const timeout = 40 * 60_000
  const guarded = options.plan?.mode === 'serial'
  const groups = guarded && process.platform === 'linux' ? memoryGroups() : []
  const low = guarded
    ? reserveGuard(options.note, () => memorySnapshot({ groups, isolated: options.plan.isolated }))
    : () => false
  if (low()) fail(MEMORY_DEFERRED)
  if (!cli && isWindows) {
    // A standalone npm.cmd (no adjacent npm-cli.js) needs cmd.exe quoting.
    if (guarded) options.note?.('npm.cmd: serial install, preflight memory check only')
    try {
      return runNpm(args, { ...options, timeout })
    } catch (error) {
      if (error.status === 137 || OOM.test(error.message) || low()) fail(MEMORY_DEFERRED)
      throw Object.assign(new Error('npm failed'), { retry: Boolean(error.status) })
    }
  }
  const group = guarded && npmGroup(groups, options.plan)
  let command = cli ? [process.execPath, cli, ...args] : ['npm', ...args]
  if (group) {
    // The shell joins before exec. Paths and npm arguments are never shell text.
    // If migration itself is denied, keep the inherited group and watchdog.
    const join = 'if echo $$ > "$1/cgroup.procs"; then echo joined >&3; fi; exec 3>&-; shift; exec "$@"'
    command = ['/bin/sh', '-c', join, 'npm', group, ...command]
  }
  let child
  let timer
  let monitor
  let reason
  function stop(message) {
    reason ??= message
    if (!child?.pid) return
    try {
      if (guarded && !isWindows) process.kill(-child.pid, 'SIGKILL')
      else child.kill('SIGKILL')
    } catch {
      // The process may have already exited.
    }
  }
  const cancel = () => stop('npm installation cancelled')
  try {
    child = spawn(command[0], command.slice(1), {
      cwd: options.cwd,
      env: childEnv(options),
      windowsHide: true,
      detached: guarded && !isWindows,
      stdio: group ? ['ignore', 'inherit', 'pipe', 'pipe'] : ['ignore', 'inherit', 'pipe'],
    })
    let tail = ''
    let oom = false
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => {
      process.stderr.write(chunk)
      oom ||= OOM.test(tail + chunk)
      tail = chunk.slice(-128)
    })
    timer = setTimeout(() => stop('npm installation timed out'), timeout)
    if (guarded) {
      const log = (protection) =>
        options.note?.(`npm ${args[0]}: 250 ms memory watchdog (128 MiB reserve), ${protection}`)
      if (group) {
        let joined = false
        child.stdio[3].once('data', () => {
          joined = true
        })
        child.stdio[3].once('end', () =>
          log(
            joined
              ? `nested cgroup v2 high/max ${options.plan.high / MiB}/${options.plan.max / MiB} MiB`
              : 'no added cgroup limit',
          ),
        )
      } else log(options.plan.isolated ? 'existing isolated cgroup' : 'no added cgroup limit')
      // Also watch the enclosing service/host when there is no delegation
      // (typical for containers and user services) or another workload grows.
      monitor = setInterval(() => {
        if (low()) stop(MEMORY_DEFERRED)
      }, 250)
    }
    process.once('SIGINT', cancel)
    process.once('SIGTERM', cancel)
    const [code, signal] = await once(child, 'close')
    if (reason) fail(reason)
    if (code === 0) return
    if (oom || code === 137 || code === 134 || signal === 'SIGKILL' || signal === 'SIGABRT' || low())
      fail(MEMORY_DEFERRED)
    if (signal) fail(`npm interrupted: ${signal}`)
    throw Object.assign(new Error(`npm ${args[0]} exited with ${code}`), { retry: true })
  } catch (error) {
    if (error.code === 'ENOMEM' || error.signal === 'SIGKILL' || error.status === 137) fail(MEMORY_DEFERRED)
    throw error
  } finally {
    clearTimeout(timer)
    clearInterval(monitor)
    process.off('SIGINT', cancel)
    process.off('SIGTERM', cancel)
    removeGroup(group)
  }
}

export async function runNpmWithMirrorFallback(npmArgs, options = {}, { stateDir, env = {}, note } = {}) {
  const mergedEnv = { ...process.env, ...env }
  const registries = resolveNpmRegistries({ env: mergedEnv, health: readMirrorHealth(stateDir) })
  for (const [index, registry] of registries.entries()) {
    const isDefaultRegistry =
      registry === 'https://registry.npmjs.org' &&
      index === 0 &&
      !mergedEnv.AIVEOS_NPM_REGISTRY &&
      !mergedEnv.npm_config_registry
    const args = isDefaultRegistry ? npmArgs : [...npmArgs, `--registry=${registry}`]
    const opts = isDefaultRegistry ? options : { ...options, env: { ...options.env, npm_config_registry: registry } }
    try {
      await installNpm(args, opts)
      if (registries.length > 1 && !/[@?#]/.test(registry)) recordNpmRegistrySuccess(stateDir, registry)
      if (index > 0) note?.('npm succeeded via fallback registry')
      return
    } catch (error) {
      if (!error.retry || !registries[index + 1]) throw error
      note?.(`npm ${npmArgs[0]} failed; retrying via fallback registry`)
    }
  }
}
