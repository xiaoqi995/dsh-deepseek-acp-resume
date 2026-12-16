#requires -Version 5.1
<#
Runs the dependency-free DSH relay test suite using the Node runtime embedded in
DeepSeek Harness (Electron with ELECTRON_RUN_AS_NODE=1). No model calls or
network access are used by these tests.
#>
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$work = Join-Path $root '.dsh-work'
New-Item -ItemType Directory -Force -Path $work | Out-Null

$runtime = $env:DSH_BRIDGE_RUNTIME
if (-not $runtime -and $env:DSH_NODE_EXECUTABLE -and (Test-Path -LiteralPath $env:DSH_NODE_EXECUTABLE)) {
    $runtime = $env:DSH_NODE_EXECUTABLE
}
if (-not $runtime) {
    $candidates = @()
    if ($env:LOCALAPPDATA) {
        $candidates += (Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\DeepSeek Harness.exe')
        $candidates += (Join-Path $env:LOCALAPPDATA 'DeepSeek\DeepSeek Harness.exe')
    }
    foreach ($drive in @('C','D','E','F','G','H')) {
        $candidates += "${drive}:\deepseek\DeepSeek Harness.exe"
    }
    $runtime = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}
if (-not $runtime) {
    $node = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($node) { $runtime = $node.Source }
}
if (-not $runtime) {
    throw 'DeepSeek Harness runtime was not found. Set DSH_BRIDGE_RUNTIME to "DeepSeek Harness.exe" or a Node 22.15+ executable.'
}

$stdout = Join-Path $work 'dsh-relay-test-output.txt'
$stderr = Join-Path $work 'dsh-relay-test-error.txt'
$env:ELECTRON_RUN_AS_NODE = '1'
$process = Start-Process -FilePath $runtime -ArgumentList 'relay.test.cjs' -WorkingDirectory $PSScriptRoot -Wait -PassThru -NoNewWindow -RedirectStandardOutput $stdout -RedirectStandardError $stderr
if (Test-Path -LiteralPath $stdout) { Get-Content -LiteralPath $stdout -Encoding utf8 }
if ((Test-Path -LiteralPath $stderr) -and (Get-Item -LiteralPath $stderr).Length -gt 0) {
    [Console]::Error.WriteLine((Get-Content -LiteralPath $stderr -Raw -Encoding utf8))
}
exit $process.ExitCode
