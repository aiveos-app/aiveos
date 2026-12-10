import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import path from 'node:path'

const registerTasks = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$sid = $identity.User.Value
if ($sid -in @('S-1-5-18', 'S-1-5-19', 'S-1-5-20')) {
  @{ mode = 'unavailable'; detail = 'Windows startup registration requires the installation user account.' } | ConvertTo-Json -Compress
  exit 0
}

$taskPath = '\'
$target = $env:AIVEOS_STARTUP_TARGET
$entry = Join-Path $target 'manager\startup.cjs'
$entryArgument = '"' + $entry + '"'
$action = New-ScheduledTaskAction -Execute $env:AIVEOS_STARTUP_NODE -Argument $entryArgument -WorkingDirectory $target
$taskSettings = @{
  AllowStartIfOnBatteries = $true
  DontStopIfGoingOnBatteries = $true
  StartWhenAvailable = $true
  MultipleInstances = 'IgnoreNew'
  ExecutionTimeLimit = (New-TimeSpan -Minutes 2)
  RestartCount = 5
  RestartInterval = (New-TimeSpan -Minutes 1)
}
$settings = New-ScheduledTaskSettingsSet @taskSettings

function Register-AiveStartupTask($suffix, $trigger, $logonType) {
  $taskName = $env:AIVEOS_STARTUP_TASK + '-' + $suffix
  $existing = Get-ScheduledTask -TaskPath $taskPath -TaskName $taskName -ErrorAction SilentlyContinue
  if ($existing) {
    $owner = $existing.Principal.UserId
    if ($owner -and $owner -ne $sid) {
      $owner = ([Security.Principal.NTAccount]::new($owner)).Translate([Security.Principal.SecurityIdentifier]).Value
    }
    if ($owner -ne $sid -or @($existing.Actions).Count -ne 1 -or $existing.Actions[0].Arguments -ne $entryArgument) {
      throw 'The startup task name belongs to another installation or account.'
    }
  }
  $principal = New-ScheduledTaskPrincipal -UserId $sid -LogonType $logonType -RunLevel Limited
  Register-ScheduledTask -TaskName $taskName -TaskPath $taskPath -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description ('Start AiveOS ' + $env:AIVEOS_STARTUP_NAME) -Force | Out-Null
}

try {
  $login = New-ScheduledTaskTrigger -AtLogOn -User $sid
  Register-AiveStartupTask 'SignIn' $login 'Interactive'
  $loginRegistered = $true
} catch {
  $loginError = $_.Exception.Message
}
try {
  if ($target.StartsWith('\\') -or $env:AIVEOS_STARTUP_NODE.StartsWith('\\')) {
    throw 'The Windows startup task requires local paths.'
  }
  $boot = New-ScheduledTaskTrigger -AtStartup
  Register-AiveStartupTask 'Boot' $boot 'S4U'
  $bootRegistered = $true
} catch {
  $bootError = $_.Exception.Message
}

if ($bootRegistered) {
  $result = @{ mode = 'boot' }
  if (!$loginRegistered) { $result.detail = 'Sign-in retry could not be registered. ' + $loginError }
} elseif ($loginRegistered) {
  $result = @{ mode = 'login'; detail = $bootError }
} else {
  $result = @{ mode = 'unavailable'; detail = $loginError + ' ' + $bootError }
}
$result | ConvertTo-Json -Compress
`

export async function registerWindowsStartup({ target, name, node, spawn = spawnSync }) {
  const { win32 } = path
  const install = win32.normalize(target)
  if ([install, node].some((file) => !win32.isAbsolute(file) || win32.parse(file).root === '\\')) {
    return { mode: 'unavailable', detail: 'Windows startup requires absolute installation and Node.js paths.' }
  }
  const taskId = createHash('sha256').update(install.toLowerCase()).digest('hex').slice(0, 16)
  const powershell = win32.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  )
  const result = spawn(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', registerTasks], {
    env: {
      ...process.env,
      AIVEOS_STARTUP_TARGET: install,
      AIVEOS_STARTUP_NODE: node,
      AIVEOS_STARTUP_NAME: name,
      AIVEOS_STARTUP_TASK: `AiveOS-${taskId}`,
    },
    windowsHide: true,
    timeout: 30_000,
    encoding: 'utf8',
  })
  if (result.status === 0) {
    try {
      const registration = JSON.parse(result.stdout)
      if (['boot', 'login', 'unavailable'].includes(registration?.mode)) return registration
    } catch {
      // A malformed response cannot prove a task was registered.
    }
  }
  const detail =
    result.error?.message || result.stderr?.trim() || 'Windows Task Scheduler did not confirm registration.'
  return { mode: 'unavailable', detail }
}
