<#
  GlyphReel - first-run tool setup (Windows, PowerShell 5.1+)

  Checks for Node.js and FFmpeg. If either is missing, downloads a portable
  copy into the project's tools/ folder (no admin rights, no installer).
  Writes tools/env.bat with the paths the launcher should use.

  Safe to run any number of times: already-installed tools are skipped.
#>

$ErrorActionPreference = 'Stop'
# PowerShell 5.1 needs -UseBasicParsing for web requests; it also avoids
# trying to launch the legacy Internet Explorer parsing engine.
$ProgressPreference = 'Continue'

# ---- Pinned versions / sources ---------------------------------------------
$NODE_VERSION = 'v26.13.1'
$NODE_URL     = "https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-win-x64.zip"
$FFMPEG_URL   = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip'

# ---- Paths -----------------------------------------------------------------
$scriptsDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$root       = Split-Path -Parent $scriptsDir
$toolsDir   = Join-Path $root 'tools'
New-Item -ItemType Directory -Force -Path $toolsDir | Out-Null

$envFile = Join-Path $toolsDir 'env.bat'
$pathsFile = Join-Path $toolsDir 'paths.json'

function Write-Step($message) {
  Write-Host ''
  Write-Host "==> $message" -ForegroundColor Cyan
}

function Download-WithProgress([string]$url, [string]$destination) {
  Write-Host "    Downloading: $url" -ForegroundColor DarkGray
  Write-Host '    (this can take a few minutes on a slow connection)' -ForegroundColor DarkGray
  Invoke-WebRequest -Uri $url -OutFile $destination -UseBasicParsing -TimeoutSec 1800
  if (-not (Test-Path $destination) -or (Get-Item $destination).Length -lt 1000) {
    throw "Download failed or file was empty: $destination"
  }
}

# ---- 1. Node.js -------------------------------------------------------------
Write-Step 'Checking for Node.js'

$nodeExe = $null
$onPath = Get-Command node -ErrorAction SilentlyContinue
if ($onPath) {
  $nodeExe = $onPath.Source
  Write-Host "    Found Node.js on PATH: $nodeExe" -ForegroundColor Green
}

$bundledNode = Join-Path $toolsDir 'node\node.exe'
if (-not $nodeExe -and (Test-Path $bundledNode)) {
  $nodeExe = $bundledNode
  Write-Host "    Found portable Node.js: $nodeExe" -ForegroundColor Green
}

if (-not $nodeExe) {
  Write-Host '    Node.js not found - installing a portable copy...' -ForegroundColor Yellow
  $zip = Join-Path $toolsDir 'node-download.zip'
  $extractDir = Join-Path $toolsDir 'node-extract'
  try {
    if (Test-Path $zip) { Remove-Item $zip -Force }
    if (Test-Path $extractDir) { Remove-Item $extractDir -Recurse -Force }
    if (Test-Path (Join-Path $toolsDir 'node')) { Remove-Item (Join-Path $toolsDir 'node') -Recurse -Force }

    Download-WithProgress $NODE_URL $zip
    Write-Host '    Extracting Node.js...' -ForegroundColor DarkGray
    Expand-Archive -Path $zip -DestinationPath $extractDir -Force

    $found = Get-ChildItem -Path $extractDir -Filter 'node.exe' -Recurse -File | Select-Object -First 1
    if (-not $found) { throw 'Could not find node.exe inside the downloaded archive.' }

    # The zip contains one folder (node-vXX-win-x64). Rename it to tools\node.
    Move-Item -Path $found.Directory.FullName -Destination (Join-Path $toolsDir 'node') -Force
    $nodeExe = $bundledNode
    Write-Host "    Portable Node.js installed: $nodeExe" -ForegroundColor Green
  }
  finally {
    if (Test-Path $zip) { Remove-Item $zip -Force -ErrorAction SilentlyContinue }
    if (Test-Path $extractDir) { Remove-Item $extractDir -Recurse -Force -ErrorAction SilentlyContinue }
  }
}

# Verify Node actually runs.
$nodeVersion = & $nodeExe --version 2>&1
Write-Host "    Node version: $nodeVersion" -ForegroundColor DarkGray

# ---- 2. FFmpeg --------------------------------------------------------------
Write-Step 'Checking for FFmpeg'

$ffmpegExe = $null
$onPath = Get-Command ffmpeg -ErrorAction SilentlyContinue
if ($onPath) {
  $ffmpegExe = $onPath.Source
  Write-Host "    Found FFmpeg on PATH: $ffmpegExe" -ForegroundColor Green
}

$bundledFfmpeg = Join-Path $toolsDir 'ffmpeg\bin\ffmpeg.exe'
$bundledProbe  = Join-Path $toolsDir 'ffmpeg\bin\ffprobe.exe'
if (-not $ffmpegExe -and (Test-Path $bundledFfmpeg)) {
  $ffmpegExe = $bundledFfmpeg
  Write-Host "    Found portable FFmpeg: $ffmpegExe" -ForegroundColor Green
}

if (-not $ffmpegExe) {
  Write-Host '    FFmpeg not found - installing a portable copy...' -ForegroundColor Yellow
  $zip = Join-Path $toolsDir 'ffmpeg-download.zip'
  $extractDir = Join-Path $toolsDir 'ffmpeg-extract'
  $binDir = Join-Path $toolsDir 'ffmpeg\bin'
  try {
    if (Test-Path $zip) { Remove-Item $zip -Force }
    if (Test-Path $extractDir) { Remove-Item $extractDir -Recurse -Force }
    if (Test-Path $binDir) { Remove-Item $binDir -Recurse -Force }

    Download-WithProgress $FFMPEG_URL $zip
    Write-Host '    Extracting FFmpeg...' -ForegroundColor DarkGray
    Expand-Archive -Path $zip -DestinationPath $extractDir -Force

    $foundFfmpeg = Get-ChildItem -Path $extractDir -Filter 'ffmpeg.exe' -Recurse -File | Select-Object -First 1
    $foundProbe  = Get-ChildItem -Path $extractDir -Filter 'ffprobe.exe' -Recurse -File | Select-Object -First 1
    if (-not $foundFfmpeg) { throw 'Could not find ffmpeg.exe inside the downloaded archive.' }

    New-Item -ItemType Directory -Force -Path $binDir | Out-Null
    Copy-Item -Path $foundFfmpeg.FullName -Destination $bundledFfmpeg -Force
    if ($foundProbe) { Copy-Item -Path $foundProbe.FullName -Destination $bundledProbe -Force }
    $ffmpegExe = $bundledFfmpeg
    Write-Host "    Portable FFmpeg installed: $ffmpegExe" -ForegroundColor Green
  }
  finally {
    if (Test-Path $zip) { Remove-Item $zip -Force -ErrorAction SilentlyContinue }
    if (Test-Path $extractDir) { Remove-Item $extractDir -Recurse -Force -ErrorAction SilentlyContinue }
  }
}

# ---- 3. Save paths for run.bat ---------------------------------------------
# Escape % so batch expansion cannot mangle unusual folder names.
$batchNode = $nodeExe.Replace('%', '%%')
$batchFfmpeg = $ffmpegExe.Replace('%', '%%')
$lines = @(
  '@echo off'
  "set `"NODE_EXE=$batchNode`""
  "set `"FFMPEG_EXE=$batchFfmpeg`""
)
Set-Content -Path $envFile -Value $lines -Encoding ASCII

# The Node server reads this file to locate FFmpeg (batch files are awkward
# to parse from Node).
$pathsJson = @{ node = $nodeExe; ffmpeg = $ffmpegExe } | ConvertTo-Json -Compress
Set-Content -Path $pathsFile -Value $pathsJson -Encoding UTF8

Write-Step 'Setup complete'
Write-Host "    Node:   $nodeExe" -ForegroundColor DarkGray
Write-Host "    FFmpeg: $ffmpegExe" -ForegroundColor DarkGray
