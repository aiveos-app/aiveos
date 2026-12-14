# Substituted by scripts/release.mjs when publishing a release.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$role = @ROLE@
$channel = @CHANNEL@
$repository = @REPOSITORY@
$manifestUrl = @MANIFEST_URL@
$managerUrl = @MANAGER_URL@
$managerSha256 = @MANAGER_SHA256@
$publicKey = @MANIFEST_PUBLIC_KEY@
$nodeVersion = @NODE_VERSION@

if ($args.Count -gt 0 -and $args[0] -eq '--help') {
    Write-Output @"
AiveOS $role installer
  --target=<directory>       Installation directory
  --workspace=<directory>    Workspace (default: service user's home directory)
  --yes                      Approve upgrades without prompting
  --non-interactive          Install without prompts; use --hub-ca for a private CA
  --pm2-name=<name>          PM2 application name
  --port=<port>              Hub HTTP port (default: 24770)
  --runner-port=<port>       Private runner service port (Hub: 24771, Runner: 24780)
  --codex-port=<port>        Codex sidecar port (Hub: 24772, Runner: 24781)
  --opencode-port=<port>     OpenCode sidecar port (Hub: 24773, Runner: 24782)
  --tls                      Enable native Hub HTTPS
  --public-origin=<origins>  Allowed browser origins for Hub (comma-separated, first install)
  --no-start                 Prepare the deployment without starting PM2
  --hub-url=<url>             Hub address for a runner
  --runner-id=<id>            Runner ID
  --runner-token-file=<file>  Read runner credentials from a private file
  --hub-ca=<file>             CA certificate for a private Hub CA

Unspecified occupied ports are replaced with available ports in 24770-24999.
Explicit ports must be available and distinct. Upgrades retain configured ports.
"@
    return
}

function Receive-File($Url, $Destination) {
    try {
        Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $Destination -TimeoutSec 180
    } catch {
        & curl.exe -fLsS --retry 2 --connect-timeout 15 --max-time 180 -o $Destination $Url
        if ($LASTEXITCODE -ne 0) { throw 'Download failed.' }
    }
}

function Assert-Checksum($File, $Hash) {
    if ((Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash -ine $Hash) {
        throw "SHA-256 verification failed: $File"
    }
}

function Find-Node {
    $installed = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($installed -and (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
        $version = & $installed.Source --version
        if ($LASTEXITCODE -eq 0 -and $version -match '^v(\d+)\.(\d+)\.' -and
            ([int]$Matches[1] -gt 22 -or ([int]$Matches[1] -eq 22 -and [int]$Matches[2] -ge 13))) {
            return $installed.Source
        }
    }

    # PSReadLine 2.0.0 can shadow the framework type in Windows PowerShell.
    $osArchitecture = if ($PSVersionTable.PSEdition -eq 'Desktop') {
        [System.Runtime.InteropServices.RuntimeInformation, mscorlib]::OSArchitecture
    } else {
        [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture
    }
    $arch = switch ([string]$osArchitecture) {
        'X64' { 'x64' }
        'Arm64' { 'arm64' }
        default { throw 'Install Node.js 22.13 or newer with npm first on this architecture.' }
    }
    $dist = "node-$nodeVersion-win-$arch"
    $runtime = Join-Path $env:LOCALAPPDATA 'aiveos\runtime'
    $nodeDir = Join-Path $runtime $dist
    $nodeExe = Join-Path $nodeDir 'node.exe'
    if (-not (Test-Path -LiteralPath $nodeExe)) {
        Write-Host "Installing Node.js $nodeVersion for the current user..."
        $nodeUrl = "https://nodejs.org/dist/$nodeVersion"
        $checksumFile = Join-Path $tempInstall 'node-checksums'
        $zip = Join-Path $tempInstall 'node.zip'
        Receive-File "$nodeUrl/SHASUMS256.txt" $checksumFile
        $entry = Get-Content -LiteralPath $checksumFile | Where-Object { $_ -match "\s+$([regex]::Escape($dist)).zip$" } | Select-Object -First 1
        if (-not $entry) { throw "Node.js distribution is unavailable: $dist" }
        Receive-File "$nodeUrl/$dist.zip" $zip
        Assert-Checksum $zip (($entry -split '\s+')[0])
        & tar.exe -xf $zip -C $tempInstall
        if ($LASTEXITCODE -ne 0) { throw 'Could not extract Node.js.' }
        New-Item -ItemType Directory -Force -Path $runtime | Out-Null
        if (-not (Test-Path -LiteralPath $nodeDir)) {
            Move-Item -LiteralPath (Join-Path $tempInstall $dist) -Destination $runtime
        }
    }
    $env:Path = "$nodeDir;$env:Path"
    return $nodeExe
}

$tempInstall = Join-Path ([System.IO.Path]::GetTempPath()) ("aiveos-install-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tempInstall | Out-Null
try {
    Write-Host "Downloading AiveOS $role manager ($channel)..."
    $archive = Join-Path $tempInstall 'manager.tar.gz'
    $package = Join-Path $tempInstall 'manager'
    Receive-File $managerUrl $archive
    Assert-Checksum $archive $managerSha256
    New-Item -ItemType Directory -Path $package | Out-Null
    & tar.exe -xzf $archive -C $package
    if ($LASTEXITCODE -ne 0) { throw 'Could not extract the manager package.' }
    $manager = Join-Path $package 'manager.mjs'
    if (-not (Test-Path -LiteralPath $manager)) { throw 'Invalid manager package.' }

    $node = Find-Node
    $source = $manifestUrl -replace '/releases/download/.*$', ''
    if ($source -eq $manifestUrl) { $source = $manifestUrl -replace '/manifest\.json$', '' }
    $env:NODE_USE_ENV_PROXY = '1'
    & $node $manager install @args "--role=$role" "--channel=$channel" "--source=$source" "--manifest-url=$manifestUrl" "--public-key=$publicKey"
    if ($LASTEXITCODE -ne 0) { throw 'AiveOS installation failed.' }
} finally {
    # This path was created above with an unpredictable name under the system temporary directory.
    Remove-Item -LiteralPath $tempInstall -Recurse -Force
}
