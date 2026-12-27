import type { UpdateChannel } from '@aiveos/protocol'

export type RunnerInstallPlatform = 'windows' | 'linux'

export function runnerHubAddress(value: string): string | undefined {
  try {
    const url = new URL(value.trim())
    if (
      ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash
    ) {
      return url.origin
    }
  } catch {
    // An incomplete address is expected while the user edits it.
  }
}

function shellQuote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'"
}

function powerShellQuote(value: string) {
  return "'" + value.replace(/['‘’‚‛]/g, (quote) => quote.repeat(2)) + "'"
}

export function runnerInstallCommand({
  platform,
  hubAddress,
  credential,
  channel,
  caPath,
}: {
  platform: RunnerInstallPlatform
  hubAddress: string
  credential: string
  channel: UpdateChannel
  caPath?: string
}) {
  const release = channel === 'latest' ? 'download/latest' : 'latest/download'
  const installer = 'https://github.com/aiveos-app/aiveos/releases/' + release + '/runner-install'
  const fallbackInstaller =
    channel === 'latest' ? 'https://gitee.com/aiveos-app/aiveos/releases/download/latest/runner-install' : undefined
  const args = ['--hub-url=' + hubAddress, '--non-interactive']
  if (caPath) args.push('--hub-ca=' + caPath)
  return runnerInstallScript({ platform, credential, installer, fallbackInstaller, args })
}

export function runnerInstallScript({
  platform,
  credential,
  installer,
  fallbackInstaller,
  args,
}: {
  platform: RunnerInstallPlatform
  credential: string
  installer: string
  fallbackInstaller?: string
  args: string[]
}) {
  if (platform === 'windows') {
    const fetchLines = fallbackInstaller
      ? [
          '    try {',
          '      $aiveosInstaller = Invoke-WebRequest -UseBasicParsing -TimeoutSec 20 -Uri ' +
            powerShellQuote(installer + '.ps1'),
          '    } catch {',
          '      $aiveosInstaller = Invoke-WebRequest -UseBasicParsing -TimeoutSec 30 -Uri ' +
            powerShellQuote(fallbackInstaller + '.ps1'),
          '    }',
        ]
      : ['    $aiveosInstaller = Invoke-WebRequest -UseBasicParsing -Uri ' + powerShellQuote(installer + '.ps1')]
    return [
      '& {',
      "  $ErrorActionPreference = 'Stop'",
      "  $aiveosTemp = Join-Path ([IO.Path]::GetTempPath()) ('aiveos-runner-' + [guid]::NewGuid().ToString('N'))",
      '  New-Item -ItemType Directory -Path $aiveosTemp | Out-Null',
      "  $aiveosToken = Join-Path $aiveosTemp 'connection-token'",
      '  try {',
      '    [IO.File]::WriteAllText($aiveosToken, ' + powerShellQuote(credential) + ')',
      ...fetchLines,
      '    $aiveosScript = [ScriptBlock]::Create([Text.Encoding]::UTF8.GetString($aiveosInstaller.RawContentStream.ToArray()))',
      '    & $aiveosScript ' + args.map(powerShellQuote).join(' ') + ' "--runner-token-file=$aiveosToken"',
      '  } finally {',
      '    if (Test-Path -LiteralPath $aiveosToken) { Remove-Item -LiteralPath $aiveosToken -Force }',
      '    Remove-Item -LiteralPath $aiveosTemp -Force',
      '  }',
      '}',
    ].join('\n')
  }

  const downloadLine = fallbackInstaller
    ? '  curl -fLsS --connect-timeout 10 --max-time 30 -o "$aiveos_temp/runner-install.sh" ' +
      shellQuote(installer + '.sh') +
      ' || curl -fLsS --retry 2 --connect-timeout 10 --max-time 60 -o "$aiveos_temp/runner-install.sh" ' +
      shellQuote(fallbackInstaller + '.sh')
    : '  curl -fLsS --retry 3 --connect-timeout 15 -o "$aiveos_temp/runner-install.sh" ' + shellQuote(installer + '.sh')

  return [
    '(',
    '  set -eu',
    '  umask 077',
    '  aiveos_temp=$(mktemp -d "${TMPDIR:-/tmp}/aiveos-runner.XXXXXX")',
    '  trap \'rm -f -- "$aiveos_temp/connection-token" "$aiveos_temp/runner-install.sh"; rmdir -- "$aiveos_temp"\' 0',
    "  trap 'exit 130' INT",
    "  trap 'exit 143' TERM",
    "  printf '%s\\n' " + shellQuote(credential) + ' > "$aiveos_temp/connection-token"',
    downloadLine,
    '  sh "$aiveos_temp/runner-install.sh" ' +
      args.map(shellQuote).join(' ') +
      ' "--runner-token-file=$aiveos_temp/connection-token"',
    ')',
  ].join('\n')
}
