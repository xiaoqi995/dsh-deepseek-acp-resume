#requires -Version 5.1
<#
.SYNOPSIS
Installs DeepSeek ACP Resume into an ACP stdio profile and registers the visible switch row in the DSH desktop profile.

.DESCRIPTION
The ACP profile executes the relay. The desktop profile shows the normal DSH Plugins page switch.
Both are linked to the same package; persisted desktop switch state controls the relay.

.EXAMPLE
powershell -ExecutionPolicy Bypass -File .\Install-DeepSeekAcpResume.ps1
powershell -ExecutionPolicy Bypass -File .\Install-DeepSeekAcpResume.ps1 -Profile acp -DesktopProfile desktop -DshCommand "<DeepSeek root>\resources\runtime\cli\bin\dsh.cmd"
#>
param(
    [string]$Profile = 'acp',
    [string]$DesktopProfile = 'desktop',
    [string]$DshCommand = ''
)

$ErrorActionPreference = 'Stop'
$package = Join-Path $PSScriptRoot 'DeepSeekAcpResume'
if (-not (Test-Path -LiteralPath (Join-Path $package 'package.json'))) {
    throw "Plugin package not found beside installer: $package"
}
if (-not $DshCommand) {
    $candidates = @()
    if ($env:DSH_BRIDGE_DSH_CMD) { $candidates += $env:DSH_BRIDGE_DSH_CMD }
    foreach ($drive in @('C','D','E','F','G','H')) {
        $candidates += "${drive}:\deepseek\resources\runtime\cli\bin\dsh.cmd"
    }
    if ($env:LOCALAPPDATA) {
        $candidates += (Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd')
        $candidates += (Join-Path $env:LOCALAPPDATA 'DeepSeek\resources\runtime\cli\bin\dsh.cmd')
    }
    $DshCommand = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}
if (-not $DshCommand -or -not (Test-Path -LiteralPath $DshCommand)) {
    throw 'DeepSeek Harness dsh.cmd was not found. Pass -DshCommand with its full path.'
}
$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$profilesRoot = Join-Path $dshHome 'profiles'
$profileDir = Join-Path $profilesRoot $Profile
if (-not (Test-Path -LiteralPath (Join-Path $profileDir 'package.json'))) {
    throw "DSH profile '$Profile' does not exist at $profileDir. Create it or use -Profile acp."
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
function Backup-Profile([string]$Name) {
    $dir = Join-Path $profilesRoot $Name
    if (-not (Test-Path -LiteralPath (Join-Path $dir 'package.json'))) { return }
    $backupDir = Join-Path $env:LOCALAPPDATA "DeepSeekAcpResume\backups\$Name-$stamp"
    New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
    foreach ($file in @('package.json','cordis.patch.yml','cordis.yml','pnpm-workspace.yaml')) {
        $source = Join-Path $dir $file
        if (Test-Path -LiteralPath $source) { Copy-Item -LiteralPath $source -Destination (Join-Path $backupDir $file) }
    }
    Write-Host "[DeepSeek ACP Resume] Backup $Name -> $backupDir"
}

$linkSpec = 'link:' + ($package -replace '\\','/')

# 1. ACP execution profile: the backend that Unreal Assistant starts.
Backup-Profile $Profile
Write-Host "[DeepSeek ACP Resume] Installing relay into ACP profile '$Profile' ..."
& $DshCommand plugin --profile $Profile add $linkSpec
if ($LASTEXITCODE -ne 0) { throw "dsh plugin add failed for profile '$Profile' (exit $LASTEXITCODE)" }
$dump = & $DshCommand --profile $Profile --dump-config 2>&1 | Out-String
if ($dump -notmatch 'dsh-plugin-deepseek-acp-resume' -or $dump -notmatch 'acpResumeBridgeReady') {
    throw "Composition check failed for ACP profile '$Profile'."
}

# 2. Desktop profile: the ordinary DSH Plugins page row and its persisted switch.
if ($DesktopProfile) {
    $desktopDir = Join-Path $profilesRoot $DesktopProfile
    if (-not (Test-Path -LiteralPath (Join-Path $desktopDir 'package.json'))) {
        throw "Desktop profile '$DesktopProfile' does not exist at $desktopDir. Keep the desktop app closed while running this installer, or install it later with plugin_manager install_bundle."
    }
    Backup-Profile $DesktopProfile
    Write-Host "[DeepSeek ACP Resume] Registering visible switch row in desktop profile '$DesktopProfile' ..."
    Write-Host '[DeepSeek ACP Resume] If the DSH desktop app is open, close/reopen it after this command so the page reloads.'
    & $DshCommand plugin --profile $DesktopProfile add $linkSpec
    if ($LASTEXITCODE -ne 0) { throw "dsh plugin add failed for desktop profile '$DesktopProfile' (exit $LASTEXITCODE)" }
    $desktopPkg = Get-Content -LiteralPath (Join-Path $desktopDir 'package.json') -Raw -Encoding utf8 | ConvertFrom-Json
    if ($desktopPkg.dsh.profile.bundles -notcontains 'dsh-plugin-deepseek-acp-resume') {
        throw "Desktop bundle registration check failed for '$DesktopProfile'."
    }
}

Write-Host ''
Write-Host "[DeepSeek ACP Resume] Installed. ACP relay profile: '$Profile'; visible switch profile: '$DesktopProfile'."
Write-Host 'In DSH -> Plugins find "DeepSeek ACP Resume" (中文界面：DeepSeek ACP 会话续接). Use its ordinary switch:'
Write-Host '  ON  = session/load + transcript replay enabled for new and already-running ACP backends.'
Write-Host '  OFF = transparent stock ACP behavior (Method not found: session/load).'
Write-Host 'Keep Unreal Assistant Custom Agent as dsh.cmd with --profile acp. Restart Unreal Editor once after installation.'
