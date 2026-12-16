#requires -Version 5.1
<#
.SYNOPSIS
Removes the DeepSeek ACP Resume relay from the ACP profile and its visible row from the desktop profile.
#>
param(
    [string]$Profile = 'acp',
    [string]$DesktopProfile = 'desktop',
    [string]$DshCommand = ''
)

$ErrorActionPreference = 'Stop'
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

foreach ($name in @($Profile, $DesktopProfile)) {
    if (-not $name) { continue }
    $manifest = Join-Path (Join-Path (Join-Path $dshHome 'profiles') $name) 'package.json'
    if (-not (Test-Path -LiteralPath $manifest)) { continue }
    $pkg = Get-Content -LiteralPath $manifest -Raw -Encoding utf8 | ConvertFrom-Json
    $dependency = $pkg.dependencies.PSObject.Properties.Name -contains 'dsh-plugin-deepseek-acp-resume'
    $selected = $pkg.dsh.profile.bundles -contains 'dsh-plugin-deepseek-acp-resume'
    if (-not $dependency -and -not $selected) { continue }
    & $DshCommand plugin --profile $name remove dsh-plugin-deepseek-acp-resume
    if ($LASTEXITCODE -ne 0) { throw "dsh plugin remove failed for profile '$name' (exit $LASTEXITCODE)" }
    Write-Host "[DeepSeek ACP Resume] Removed from DSH profile '$name'."
}
Write-Host '[DeepSeek ACP Resume] Restart Unreal Editor / DSH desktop to unload old processes.'
Write-Host '[DeepSeek ACP Resume] Optional local cache remains under $DSH_HOME\acp-resume. DeepSeek session logs are untouched.'
