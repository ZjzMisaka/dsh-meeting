<#
.SYNOPSIS
  Build, tag and publish a dsh-meeting release.

.DESCRIPTION
  Rebuilds the overlay, bumps package.json, commits, pushes, packs the tarball,
  creates the GitHub release and verifies the asset URL is reachable.

.EXAMPLE
  pwsh tools/release.ps1 -Version 0.1.12 -Notes "Fixes ..."
  pwsh tools/release.ps1            # bumps the patch version
  pwsh tools/release.ps1 -DryRun    # prints the steps, changes nothing
#>
[CmdletBinding()]
param(
  [string]$Version,
  [string]$Notes,
  [switch]$DryRun,
  [string]$Node,
  [string]$Pnpm,
  [string]$Gh
)

$ErrorActionPreference = 'Continue'
$homeDir = if ($env:USERPROFILE) { $env:USERPROFILE } else { [Environment]::GetFolderPath('UserProfile') }
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root

function Info($message) { Write-Host "[release] $message" }

function Resolve-Tool($name, $candidate, $fallback) {
  if ($candidate -and (Test-Path $candidate)) { return $candidate }
  $found = Get-Command $name -ErrorAction SilentlyContinue
  if ($found -and $found.Source) { return $found.Source }
  if ($fallback -and (Test-Path $fallback)) { return $fallback }
  throw "Cannot find $name; pass it explicitly."
}

if (-not $Node) {
  $runtime = Join-Path $homeDir '.dsh\dsh-runtimes\dsh-primary-runtime\dependencies'
  $candidate = Join-Path $runtime 'node\bin\node.exe'
  if (Test-Path $candidate) { $Node = $candidate }
}
$Node = Resolve-Tool 'node' $Node $null

if (-not $Pnpm) {
  $deps = Split-Path (Split-Path (Split-Path $Node -Parent) -Parent) -Parent
  $candidate = Join-Path $deps 'pnpm\bin\pnpm.mjs'
  if (Test-Path $candidate) { $Pnpm = $candidate }
}
if (-not $Pnpm) {
  $runtime = Join-Path $homeDir '.dsh\dsh-runtimes\dsh-primary-runtime\dependencies'
  $candidate = Join-Path $runtime 'pnpm\bin\pnpm.mjs'
  if (Test-Path $candidate) { $Pnpm = $candidate }
}
$Pnpm = Resolve-Tool 'pnpm' $Pnpm $null
$Gh = Resolve-Tool 'gh' $Gh 'D:\GitHub CLI\gh.exe'

if (-not (Test-Path (Join-Path $root 'package.json'))) { throw "Run from the plugin repository (package.json missing)." }

# This machine's git does not read the Windows (WinINET) proxy setting, so a
# configured system proxy has to be passed explicitly. Prefer the environment,
# then fall back to the current user's Internet Settings.
function Get-ProxyUrl {
  foreach ($name in @('HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy')) {
    $value = [Environment]::GetEnvironmentVariable($name)
    if ($value) { return $value.Trim() }
  }
  try {
    $settings = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -ErrorAction Stop
    if ($settings.ProxyEnable -ne 1 -or -not $settings.ProxyServer) { return $null }
    $server = [string]$settings.ProxyServer
    if ($server -match '=') {
      $map = @{}
      foreach ($part in $server -split ';') {
        if ($part -match '^\s*([^=]+)\s*=\s*(.+?)\s*$') { $map[$Matches[1].ToLowerInvariant()] = $Matches[2] }
      }
      $server = if ($map.ContainsKey('https')) { $map['https'] } elseif ($map.ContainsKey('http')) { $map['http'] } else { $null }
    }
    if (-not $server) { return $null }
    if ($server -notmatch '^[a-z][a-z0-9+.-]*://') { $server = 'http://' + $server }
    return $server
  } catch {
    return $null
  }
}

$ProxyUrl = Get-ProxyUrl
if ($ProxyUrl) {
  Info "using proxy $ProxyUrl"
  $env:HTTPS_PROXY = $ProxyUrl
  $env:HTTP_PROXY = $ProxyUrl
}
$gitProxy = if ($ProxyUrl) { @('-c', "http.proxy=$ProxyUrl", '-c', 'http.version=HTTP/1.1') } else { @() }

$packagePath = Join-Path $root 'package.json'
$package = Get-Content $packagePath -Raw | ConvertFrom-Json
if (-not $Version) {
  $parts = ([version]$package.version)
  $Version = '{0}.{1}.{2}' -f $parts.Major, $parts.Minor, ($parts.Build + 1)
}
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "Version must look like 1.2.3 (got '$Version')." }
$tag = "v$Version"
Info "version $($package.version) -> $Version"

if ($DryRun) { Info "dry run: would bump to $Version, build the overlay, commit, push, pack and release $tag"; return }
$exists = $false
try { & $Gh release view $tag *> $null; $exists = ($LASTEXITCODE -eq 0) } catch { $exists = $false }
if ($exists) { throw "Release $tag already exists; bump the version." }
$dirty = & git status --porcelain
if ($dirty -and -not $DryRun) { throw "Working tree is dirty; commit or stash first." }

# 1. Rebuild the overlay from source.
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$ref = 'C:\Program Files (x86)\Reference Assemblies\Microsoft\Framework\.NETFramework\v4.8'
if (-not (Test-Path $csc)) { throw "csc.exe not found at $csc" }
if (-not (Test-Path $ref)) { throw "Reference assemblies not found at $ref" }
$sources = @(
  Join-Path $root 'sidecar\Overlay.cs'
)
$references = @('System.dll', 'System.Core.dll', 'System.Net.Http.dll', 'PresentationFramework.dll',
  'PresentationCore.dll', 'WindowsBase.dll', 'System.Xaml.dll', 'System.Web.Extensions.dll') |
  ForEach-Object { '/r:' + (Join-Path $ref $_) }
$outExe = Join-Path $root 'sidecar\MeetingOverlay.exe'
$cscArgs = @('/nologo', '/noconfig', '/target:winexe', '/codepage:65001', "/out:$outExe") + $references + $sources
Info "compiling overlay"
& $csc @cscArgs
if ($LASTEXITCODE -ne 0) { throw "Overlay build failed." }

# Remote-meeting sidecar; compiled with the same compiler and codepage.
$sysExe = Join-Path $root 'sidecar\SystemAudio.exe'
$sysArgs = @('/nologo', '/noconfig', '/target:winexe', '/codepage:65001', "/out:$sysExe",
  ('/r:' + (Join-Path $ref 'System.dll')),
  ('/r:' + (Join-Path $ref 'System.Core.dll')),
  (Join-Path $root 'sidecar\SystemAudio.cs'))
Info "compiling system audio sidecar"
& $csc @sysArgs
if ($LASTEXITCODE -ne 0) { throw "System audio build failed." }

# 2. Bump package.json without touching formatting or adding a BOM.
$text = [System.IO.File]::ReadAllText($packagePath)
$updated = [regex]::Replace($text, '"version"\s*:\s*"[^"]+"', '"version": "' + $Version + '"', 1)
[System.IO.File]::WriteAllText($packagePath, $updated, (New-Object System.Text.UTF8Encoding($false)))



& git add package.json sidecar/MeetingOverlay.exe sidecar/Overlay.cs sidecar/SystemAudio.exe sidecar/SystemAudio.cs
if ($LASTEXITCODE -ne 0) { throw 'git add failed.' }
& git commit -m "chore: release $tag" | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'git commit failed.' }
for ($i = 1; $i -le 3; $i++) {
  & git @gitProxy push origin main
  if ($LASTEXITCODE -eq 0) { break }
  if ($i -eq 3) { throw "git push failed." }
  Start-Sleep -Seconds 6
}

# 3. Pack the tarball.
$packDir = Join-Path $env:TEMP "dsh-meeting-pack-$Version"
New-Item -ItemType Directory -Force -Path $packDir | Out-Null
& $Node $Pnpm pack --pack-destination $packDir | Out-Null
$tgz = Join-Path $packDir "dsh-meeting-$Version.tgz"
if (-not (Test-Path $tgz)) { throw "pnpm pack did not produce $tgz" }
Info "packed $([math]::Round((Get-Item $tgz).Length / 1KB)) KB"

# 4. Create the release (retry through flaky proxies).
if (-not $Notes) { $Notes = "Release $tag." }
$created = $false
for ($i = 1; $i -le 5; $i++) {
  & $Gh release create $tag $tgz --title $tag --target main --notes $Notes
  if ($LASTEXITCODE -eq 0) { $created = $true; break }
  Start-Sleep -Seconds 8
}
if (-not $created) {
  Info "release create failed; trying to upload the asset to an existing release"
  & $Gh release upload $tag $tgz --clobber
  if ($LASTEXITCODE -ne 0) { throw "Could not create the release or upload the asset." }
}

# 5. Verify the public asset URL.
$url = "https://github.com/ZjzMisaka/dsh-meeting/releases/download/$tag/dsh-meeting-$Version.tgz"
for ($i = 1; $i -le 8; $i++) {
  try {
    $headParams = @{ Uri = $url; Method = 'Head'; UseBasicParsing = $true; TimeoutSec = 30 }
    if ($ProxyUrl) { $headParams.Proxy = $ProxyUrl }
    $head = Invoke-WebRequest @headParams
    if ($head.StatusCode -eq 200) { Info "asset OK: $url"; Info "done"; exit 0 }
  } catch {}
  Start-Sleep -Seconds 8
}
throw "Release created but the asset URL did not become reachable: $url"
