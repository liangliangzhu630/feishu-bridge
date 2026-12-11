param(
    [ValidatePattern('^\d+\.\d+\.\d+$')]
    [string]$NodeVersion = '24.24.0',
    [string]$OutputDirectory
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ($env:OS -ne 'Windows_NT') {
    throw 'Run this packager on Windows.'
}

$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$manifest = Get-Content -LiteralPath (Join-Path $repo 'package.json') -Raw -Encoding utf8 | ConvertFrom-Json
if (-not $OutputDirectory) {
    $OutputDirectory = Join-Path $repo 'artifacts'
}
New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
$output = (Resolve-Path -LiteralPath $OutputDirectory).Path
$zipPath = Join-Path $output "feishu-bridge-$($manifest.version)-win-x64-test.zip"
if (Test-Path -LiteralPath $zipPath) {
    throw "A package already exists at $zipPath. Move it aside or choose -OutputDirectory."
}

$tempRoot = (Resolve-Path -LiteralPath ([System.IO.Path]::GetTempPath())).Path
$stage = Join-Path $tempRoot ('fcb-zip-' + [guid]::NewGuid().ToString('N').Substring(0, 10))
New-Item -ItemType Directory -Path $stage | Out-Null
$stage = (Resolve-Path -LiteralPath $stage).Path
$tempPrefix = $tempRoot.TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
if (-not $stage.StartsWith($tempPrefix, [System.StringComparison]::OrdinalIgnoreCase) -or
    -not (Split-Path -Leaf $stage).StartsWith('fcb-zip-')) {
    throw 'Staging directory is outside the intended temporary directory.'
}

function Run-Checked($program, $arguments) {
    & $program @arguments
    if ($LASTEXITCODE -ne 0) { throw "$program failed with exit code $LASTEXITCODE." }
}

$partialZip = Join-Path $output ('.' + [guid]::NewGuid().ToString('N') + '.zip.partial')
try {
    Push-Location -LiteralPath $repo
    try {
        Run-Checked 'npm.cmd' @('run', 'build')
        $priorApiBase = $env:VITE_API_BASE_URL
        try {
            # The packaged browser always reaches the backend at the same origin.
            $env:VITE_API_BASE_URL = '/api'
            Run-Checked 'npm.cmd' @('run', 'build:web')
        }
        finally {
            $env:VITE_API_BASE_URL = $priorApiBase
        }
    }
    finally { Pop-Location }

    $portable = Join-Path $stage 'FeishuBridge'
    $app = Join-Path $portable 'app'
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'portable') -Recurse -Destination $portable
    New-Item -ItemType Directory -Path $app | Out-Null

    $nodeFilename = "node-v$NodeVersion-win-x64.zip"
    $nodeUrl = "https://nodejs.org/dist/v$NodeVersion"
    $nodeZip = Join-Path $stage $nodeFilename
    Write-Host "Downloading official Node.js v$NodeVersion for Windows x64..."
    $sums = (Invoke-WebRequest -Uri "$nodeUrl/SHASUMS256.txt" -TimeoutSec 60 -UseBasicParsing).Content
    $match = [regex]::Match($sums, '(?m)^([0-9a-f]{64})\s+' + [regex]::Escape($nodeFilename) + '\r?$')
    if (-not $match.Success) { throw 'The Node.js checksum list does not contain the selected archive.' }
    Invoke-WebRequest -Uri "$nodeUrl/$nodeFilename" -OutFile $nodeZip -TimeoutSec 180 -UseBasicParsing
    if ((Get-FileHash -LiteralPath $nodeZip -Algorithm SHA256).Hash -ne $match.Groups[1].Value) {
        throw 'The Node.js archive did not match its published SHA-256.'
    }
    Expand-Archive -LiteralPath $nodeZip -DestinationPath (Join-Path $stage 'node')
    Copy-Item -LiteralPath (Join-Path $stage "node/node-v$NodeVersion-win-x64") -Recurse -Destination (Join-Path $portable 'runtime')

    Copy-Item -LiteralPath (Join-Path $repo 'package.json'), (Join-Path $repo 'pnpm-lock.yaml') -Destination $app
    Copy-Item -LiteralPath (Join-Path $repo 'bin') -Recurse -Destination $app
    Copy-Item -LiteralPath (Join-Path $repo 'dist') -Recurse -Destination $app
    Copy-Item -LiteralPath (Join-Path $repo 'frontend/dist') -Recurse -Destination (Join-Path $portable 'web')
    Copy-Item -LiteralPath (Join-Path $repo 'LICENSE') -Destination $portable

    Push-Location -LiteralPath $app
    try {
        # A flat, production-only install can be copied to another computer.
        # The repository's pnpm lock pins the SDK used by QR registration and WS.
        Run-Checked 'pnpm.cmd' @('install', '--prod', '--frozen-lockfile', '--ignore-scripts', '--node-linker=hoisted')
    }
    finally { Pop-Location }

    $nodeExe = Join-Path $portable 'runtime/node.exe'
    Run-Checked $nodeExe @('--version')
    Run-Checked $nodeExe @((Join-Path $app 'bin/feishu-codex-bridge.mjs'), '--version')

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::CreateFromDirectory(
        $portable, $partialZip, [System.IO.Compression.CompressionLevel]::Optimal, $true
    )
    Move-Item -LiteralPath $partialZip -Destination $zipPath
    Get-Item -LiteralPath $zipPath | Select-Object FullName, Length
    Get-FileHash -LiteralPath $zipPath -Algorithm SHA256
}
finally {
    if (Test-Path -LiteralPath $partialZip) { Remove-Item -LiteralPath $partialZip -Force }
    Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
}
