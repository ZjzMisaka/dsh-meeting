<#
.SYNOPSIS
  Build, tag and publish a dsh-meeting release.

.DESCRIPTION
  Rebuilds both sidecars (scripts/build-sidecar.ps1), bumps package.json,
  commits, pushes, packs the tarball, publishes the same version to npm, creates
  the GitHub release and verifies both the registry tarball and the release
  asset are reachable.

  Needs NPM_TOKEN in the environment: an npm publish token for `dsh-meeting-plugin`.

.EXAMPLE
  pwsh tools/release.ps1 -Version 0.4.2 -Notes "Fixes ..."
  pwsh tools/release.ps1            # bumps the patch version
  pwsh tools/release.ps1 -DryRun    # prints the steps, changes nothing
#>
[CmdletBinding()]
param(
  [string]$Version,
  [string]$Notes,
  [switch]$DryRun,
  [switch]$SkipBump,
  # Ad-hoc macOS sidecars are the default publication path (no paid Apple
  # Developer account needed). -AllowAdHocMac / -AllowUnsignedMac are accepted
  # for compatibility and keep that default; pass -RequireSignedMac to refuse
  # anything that is not both signed and notarized.
  [Alias('AllowUnsignedMac')]
  [switch]$AllowAdHocMac,
  # Require a Developer ID signature and a notarization ticket.
  [switch]$RequireSignedMac,
  [string]$MacRunId,
  [string]$Node,
  [string]$Pnpm,
  [string]$Gh,
  # Checkout of the awesome-dsh-plugin fork used for the listing PR.
  [string]$AwesomeRepo,
  [switch]$SkipAwesome
)

$ErrorActionPreference = 'Continue'
$homeDir = if ($env:USERPROFILE) { $env:USERPROFILE } else { [Environment]::GetFolderPath('UserProfile') }
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root

function Info($message) { Write-Host "[release] $message" }

function Get-BinarySha256([string]$path) {
  return (Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash.ToLowerInvariant()
}

function Assert-MacManifest([object]$manifest, [string]$stage) {
  if (-not $manifest.signed -or -not $manifest.notarized) {
    if ($RequireSignedMac) {
      throw "macOS sidecars in $stage are not both signed and notarized; -RequireSignedMac refuses to publish them."
    }
    Info "warning: $stage macOS sidecars are ad-hoc or not notarized; publishing as ad-hoc (use -RequireSignedMac to refuse)"
  }
  $hashes = $manifest.sha256
  if (-not $hashes) { throw "macOS sidecars in $stage have no binary hashes; rebuild them with the macOS workflow." }
  foreach ($bundle in @('MeetingOverlay.app', 'SystemAudio.app')) {
    $binaryName = $bundle.Substring(0, $bundle.Length - 4)
    $binary = Join-Path $root "sidecar\macos\$bundle\Contents\MacOS\$binaryName"
    if (-not (Test-Path -LiteralPath $binary)) { throw "macOS sidecar binary is missing: $binary" }
    $hashProperty = $hashes.PSObject.Properties[$bundle]
    $want = if ($hashProperty) { [string]$hashProperty.Value } else { '' }
    if (-not $want) { throw "macOS manifest in $stage has no hash for $bundle." }
    $got = Get-BinarySha256 $binary
    if ($got -ne $want.ToLowerInvariant()) {
      throw "macOS sidecar $bundle in $stage does not match the manifest hash; the artifact was modified or is stale."
    }
  }
}

function Assert-MacSourceCommit([object]$manifest, [string]$stage) {
  $commit = [string]$manifest.commit
  if (-not $commit) { throw "macOS manifest in $stage has no source commit." }
  & git cat-file -e "$commit^{commit}" 2>$null
  if ($LASTEXITCODE -ne 0) { throw "macOS manifest commit $commit in $stage is not in this repository." }
  & git merge-base --is-ancestor $commit HEAD
  if ($LASTEXITCODE -ne 0) { throw "macOS sidecars in $stage were built from $commit, which is not an ancestor of HEAD." }
  $sources = @(
    'sidecar/macos/MeetingOverlay/MeetingOverlay.swift',
    'sidecar/macos/SystemAudio/SystemAudio.swift',
    'sidecar/macos/MeetingOverlay/Info.plist',
    'sidecar/macos/SystemAudio/Info.plist',
    'scripts/build-macos-sidecars.sh',
    '.github/workflows/macos-sidecars.yml'
  )
  $changed = @(& git diff --name-only $commit HEAD -- @sources)
  if ($LASTEXITCODE -ne 0) { throw "could not compare macOS sidecar sources against manifest commit $commit." }
  if ($changed.Count -gt 0) {
    throw "macOS sidecar sources changed since build commit $commit ($stage): $($changed -join ', '). Rebuild the macOS sidecars."
  }
}

function Resolve-Tool($name, $candidate, $fallback) {
  if ($candidate -and (Test-Path $candidate)) { return $candidate }
  $found = Get-Command $name -ErrorAction SilentlyContinue
  if ($found -and $found.Source) { return $found.Source }
  if ($fallback -and (Test-Path $fallback)) { return $fallback }
  throw "Cannot find $name; pass it explicitly."
}

# gh sits in a different place on each machine: an explicit -Gh wins, then PATH,
# then $env:GH_PATH, then the path this maintainer machine happens to use.
function Resolve-Gh([string]$explicit) {
  if ($explicit -and (Test-Path $explicit)) { return $explicit }
  $found = Get-Command gh -ErrorAction SilentlyContinue
  if ($found -and $found.Source) { return $found.Source }
  if ($env:GH_PATH -and (Test-Path $env:GH_PATH)) { return $env:GH_PATH }
  $legacy = 'D:\GitHub CLI\gh.exe'
  if (Test-Path $legacy) { return $legacy }
  throw "Cannot find gh. It is not on PATH, GH_PATH ('$($env:GH_PATH)') is not an existing file, and the fallback '$legacy' does not exist. Install the GitHub CLI, set GH_PATH, or pass -Gh <path>."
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
$Gh = Resolve-Gh $Gh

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
if ($SkipBump) {
  # Resume after a failed step: the version in package.json is already the one
  # that was pushed and/or published, so reuse it instead of bumping again.
  $Version = $package.version
} elseif (-not $Version) {
  $parts = ([version]$package.version)
  $Version = '{0}.{1}.{2}' -f $parts.Major, $parts.Minor, ($parts.Build + 1)
}
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "Version must look like 1.2.3 (got '$Version')." }
$tag = "v$Version"
$pkgName = $package.name
if ($SkipBump) { Info "resuming $pkgName@$Version from package.json (no bump, no rebuild)" }
else { Info "version $($package.version) -> $Version" }

if ($DryRun) {
  $awesomeStep = if ($SkipAwesome) { ' (Awesome listing PR skipped)' } else { ', then refresh the Awesome listing PR when needed' }
  if ($SkipBump) { Info "dry run: would use the macOS sidecars already in the tree, pack, publish $pkgName@$Version to npm and release $tag$awesomeStep" }
  else { Info "dry run: would bump to $Version, build the Windows and macOS sidecars, commit, push, pack, publish $pkgName@$Version to npm and release $tag$awesomeStep" }
  return
}
$exists = $false
try { & $Gh release view $tag *> $null; $exists = ($LASTEXITCODE -eq 0) } catch { $exists = $false }
if ($exists) { throw "Release $tag already exists; bump the version." }
$dirty = & git status --porcelain
if ($dirty -and -not $DryRun) { throw "Working tree is dirty; commit or stash first." }

if (-not $SkipBump) {
# 1. Rebuild both sidecars. The csc invocation lives in scripts/build-sidecar.ps1
#    so the release, the READMEs and a plain local build cannot drift apart.
$buildScript = Join-Path $root 'scripts\build-sidecar.ps1'
if (-not (Test-Path $buildScript)) { throw "Sidecar build script not found: $buildScript" }
try {
  & $buildScript
} catch {
  throw "Sidecar build failed: $($_.Exception.Message)"
}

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
}

# 2b. macOS sidecars. They are compiled, signed and notarized on a macOS GitHub
#     runner, never on this Windows machine: Swift/AppKit and codesign/notarytool
#     do not exist here. This script triggers that workflow, waits for the run of
#     the commit it just pushed, downloads the artifact, and commits it. The build
#     is only added here after the native half is ready for publishing.
$macDir = Join-Path $root 'sidecar\macos'
$macManifestPath = Join-Path $macDir 'macos-manifest.json'
$macManifestVersion = ''
if (Test-Path $macManifestPath) {
  try { $macManifestVersion = [string]((Get-Content $macManifestPath -Raw | ConvertFrom-Json).version) } catch {}
}
# A resume before the macOS build finished still has the previous version in
# the manifest; in that case run the workflow rather than refusing to continue.
$expectedMacSourceCommit = ''
if (-not $SkipBump -or $MacRunId -or $macManifestVersion -ne $Version) {
  $runId = $MacRunId
  if (-not $runId) {
    $expectedMacSourceCommit = (& git rev-parse HEAD).Trim()
    Info 'triggering the macOS sidecar build'
    & $Gh workflow run macos-sidecars.yml --ref main -f "version=$Version"
    if ($LASTEXITCODE -ne 0) { throw 'could not trigger macos-sidecars.yml; is the workflow on main?' }
    Start-Sleep -Seconds 4
    $head = (& git rev-parse HEAD).Trim()
    $deadline = (Get-Date).AddMinutes(35)
    while (-not $runId -and (Get-Date) -lt $deadline) {
      $runs = @()
      try {
        $rawRuns = & $Gh run list --workflow macos-sidecars.yml --commit $head --limit 10 --json databaseId,status,conclusion,url 2>$null
        if ($rawRuns) { $runs = @($rawRuns | ConvertFrom-Json) }
      } catch { $runs = @() }
      $latest = $runs | Sort-Object { [long]$_.databaseId } -Descending | Select-Object -First 1
      if ($latest) { $runId = [string]$latest.databaseId } else { Start-Sleep -Seconds 5 }
    }
    if (-not $runId) { throw 'timed out waiting for the macOS sidecar workflow run to appear' }
  }
  Info "waiting for macOS sidecar workflow run $runId"
  $deadline = (Get-Date).AddMinutes(35)
  $conclusion = ''
  while ((Get-Date) -lt $deadline) {
    $view = $null
    try { $view = (& $Gh run view $runId --json status,conclusion,url 2>$null) | ConvertFrom-Json } catch { $view = $null }
    if ($view -and $view.status -eq 'completed') { $conclusion = [string]$view.conclusion; break }
    Start-Sleep -Seconds 10
  }
  if ($conclusion -ne 'success') {
    if ($conclusion) { try { & $Gh run view $runId --log-failed 2>&1 | Select-Object -Last 40 } catch {} }
    throw "macOS sidecar workflow run $runId did not succeed (conclusion '$conclusion')."
  }

  $macTemp = Join-Path $env:TEMP "$pkgName-macos-$Version"
  Remove-Item -Recurse -Force $macTemp -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Force -Path $macTemp | Out-Null
  & $Gh run download $runId --name macos-sidecars --dir $macTemp
  if ($LASTEXITCODE -ne 0) { throw "could not download the macos-sidecars artifact of run $runId." }
  $macArchive = Join-Path $macTemp 'macos-sidecars.tar.gz'
  if (-not (Test-Path $macArchive)) { throw 'the workflow artifact has no macos-sidecars.tar.gz.' }
  # The workflow artifact contains only the two .app bundles and the manifest.
  # The Swift sources live beside them and are needed by the next macOS build,
  # so replace the bundles instead of wiping the whole directory.
  foreach ($bundle in @('MeetingOverlay.app', 'SystemAudio.app')) {
    $bundlePath = Join-Path $macDir $bundle
    if (Test-Path $bundlePath) { Remove-Item -Recurse -Force $bundlePath }
  }
  New-Item -ItemType Directory -Force -Path $macDir | Out-Null
  & tar -xzf $macArchive -C $macDir
  if ($LASTEXITCODE -ne 0) { throw 'could not extract the macOS sidecar artifact.' }
  foreach ($source in @('MeetingOverlay\MeetingOverlay.swift', 'SystemAudio\SystemAudio.swift')) {
    if (-not (Test-Path (Join-Path $macDir $source))) {
      throw "macOS sidecar source is missing after unpacking the artifact: $source"
    }
  }
  $manifest = Get-Content $macManifestPath -Raw | ConvertFrom-Json
  if ([string]$manifest.version -ne $Version) { throw "macOS sidecars are for version $($manifest.version), not $Version." }
  if ($expectedMacSourceCommit -and ([string]$manifest.commit -ne $expectedMacSourceCommit)) {
    throw "macOS artifact manifest names commit $($manifest.commit), expected $expectedMacSourceCommit."
  }
  Assert-MacSourceCommit $manifest 'downloaded artifact'
  Assert-MacManifest $manifest 'downloaded artifact'

  # Windows has no executable bit. Mark the inner binaries executable in git so a
  # source checkout on macOS gets +x; tools/fix-pack-modes.mjs does the same for
  # the npm tarball packed below (pnpm on Windows ignores the git index mode).
  & git add -A -- sidecar/macos
  if ($LASTEXITCODE -ne 0) { throw 'git add sidecar/macos failed.' }
  foreach ($relative in @(
      'sidecar/macos/MeetingOverlay.app/Contents/MacOS/MeetingOverlay',
      'sidecar/macos/SystemAudio.app/Contents/MacOS/SystemAudio'
    )) {
    & git update-index --chmod=+x -- $relative
    if ($LASTEXITCODE -ne 0) { throw "git update-index --chmod=+x failed for $relative." }
  }
  & git diff --cached --quiet
  if ($LASTEXITCODE -ne 0) {
    & git commit -m "chore: macOS sidecars for $tag" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'git commit of the macOS sidecars failed.' }
    for ($i = 1; $i -le 3; $i++) {
      & git @gitProxy push origin main
      if ($LASTEXITCODE -eq 0) { break }
      if ($i -eq 3) { throw 'git push of the macOS sidecars failed.' }
      Start-Sleep -Seconds 6
    }
  }
}

if (-not (Test-Path $macManifestPath)) {
  throw 'sidecar/macos/macos-manifest.json is missing; let the macOS workflow run before releasing.'
}
$macManifest = Get-Content $macManifestPath -Raw | ConvertFrom-Json
if ([string]$macManifest.version -ne $Version) {
  throw "macOS sidecars are for version $($macManifest.version), not $Version; run the workflow for this version first."
}
Assert-MacSourceCommit $macManifest 'release'
Assert-MacManifest $macManifest 'release'
foreach ($relative in @(
    'sidecar\macos\MeetingOverlay.app\Contents\MacOS\MeetingOverlay',
    'sidecar\macos\SystemAudio.app\Contents\MacOS\SystemAudio'
  )) {
  if (-not (Test-Path (Join-Path $root $relative))) { throw "macOS sidecar is missing: $relative" }
}

# 3. Pack the tarball.
$packDir = Join-Path $env:TEMP "$pkgName-pack-$Version"
New-Item -ItemType Directory -Force -Path $packDir | Out-Null
& $Node $Pnpm pack --pack-destination $packDir | Out-Null
$tgz = Join-Path $packDir "$pkgName-$Version.tgz"
if (-not (Test-Path $tgz)) { throw "pnpm pack did not produce $tgz" }
Info "packed $([math]::Round((Get-Item $tgz).Length / 1KB)) KB"

# Windows pnpm writes mode 0644 for every tar entry and ignores the git executable
# bit. Restore 0755 on the macOS binaries in the packed tarball; otherwise the
# .app bundles installed on a Mac cannot start.
& $Node (Join-Path $root 'tools\fix-pack-modes.mjs') $tgz
if ($LASTEXITCODE -ne 0) { throw 'could not restore executable modes in the npm tarball.' }

# A copy under a version-free name, so a storefront can point at
# releases/latest/download/$pkgName.tgz and never follow a stale tag.
$stableTgz = Join-Path $packDir "$pkgName.tgz"
Copy-Item $tgz $stableTgz -Force

# 3b. Refuse to ship a client bundle whose registration id drifted from the
#     package name. The browser loader keys a module by its package name and
#     only accepts a factory registered under that id, so a mismatch leaves the
#     sidebar entry unloadable while the host half keeps running (0.4.1 shipped
#     exactly that). Check the packed bytes, not the working tree.
$checkDir = Join-Path $env:TEMP "$pkgName-identity-$Version"
Remove-Item $checkDir -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $checkDir | Out-Null
try {
  & tar -xzf $tgz -C $checkDir package/package.json package/client.js package/cordis.patch.yml
  $manifestPath = Join-Path $checkDir 'package\package.json'
  if (-not (Test-Path $manifestPath)) { throw 'package.json is missing from the packed tarball.' }
  $packed = Get-Content $manifestPath -Raw | ConvertFrom-Json
  $packedName = $packed.name
  if ($packedName -ne $pkgName) { throw "the tarball packages '$packedName', not '$pkgName'." }
  if ($packed.version -ne $Version) { throw "the tarball is version $($packed.version), not $Version." }

  if ($packed.dsh.client) {
    if (-not $packed.exports.PSObject.Properties['./client']) {
      throw "dsh.client is declared but package.json exports no './client' entry."
    }
    $clientPath = Join-Path $checkDir 'package\client.js'
    if (-not (Test-Path $clientPath)) { throw 'client.js is not in the tarball; `files` drops it.' }
    $clientText = [System.IO.File]::ReadAllText($clientPath)
    $idMatch = [regex]::Match($clientText, "__ModuleLoader__\s*\.\s*load\(\s*\{\s*id:\s*'([^']+)'")
    if (-not $idMatch.Success) { throw 'client.js does not register a browser module id; refusing to release.' }
    $clientId = $idMatch.Groups[1].Value
    if ($clientId -ne $packedName) {
      throw "client.js registers '$clientId' but the package is '$packedName'; the sidebar entry would not load. Fix the id before releasing."
    }
  }

  if ($packed.dsh.bundle -and $packed.dsh.bundle.patch) {
    $patchPath = Join-Path $checkDir 'package\cordis.patch.yml'
    if (-not (Test-Path $patchPath)) { throw 'cordis.patch.yml is not in the tarball; `files` drops it.' }
    $patchText = [System.IO.File]::ReadAllText($patchPath)
    $pattern = '(?m)^\s*name:\s*[''"]?' + [regex]::Escape($packedName) + '[''"]?\s*$'
    if ($patchText -notmatch $pattern) {
      throw "cordis.patch.yml does not load '$packedName'; the inserted row would resolve nothing."
    }
  }

  Info "release identity OK: client id, patch row and package name all say $packedName"
} finally {
  Remove-Item $checkDir -Recurse -Force -ErrorAction SilentlyContinue
}

# 4. Publish to npm. The market prefers the registry copy over the release
#    asset, and npm installs skip the build-approval step a git source needs.
#    A retry must not silently republish a different tarball under a version
#    that is already on the registry, so an existing version is only accepted
#    when its shasum matches the tarball packed here.
$registryUrl = "https://registry.npmjs.org/$([uri]::EscapeDataString($pkgName).ToLowerInvariant())"
$published = $false
$existingShasum = $null
try {
  # A cache-busting query keeps a stale cached response from hiding the version
  # that was just published (and the freshly created tarball URL).
  $metaParams = @{ Uri = "${registryUrl}?verify=$([guid]::NewGuid().ToString('N'))"; UseBasicParsing = $true; TimeoutSec = 30 }
  if ($ProxyUrl) { $metaParams.Proxy = $ProxyUrl }
  $meta = (Invoke-WebRequest @metaParams).Content | ConvertFrom-Json
  if ($meta.versions.PSObject.Properties.Name -contains $Version) {
    $existingShasum = [string]$meta.versions.$Version.dist.shasum
  }
} catch {
  Info 'registry pre-check failed; will try to publish'
}
if ($existingShasum) {
  $wantShasum = (Get-FileHash $tgz -Algorithm SHA1).Hash.ToLowerInvariant()
  if ($wantShasum -eq $existingShasum.ToLowerInvariant()) {
    $published = $true
    Info "npm already has $pkgName@$Version with this exact tarball; skipping publish"
  } else {
    throw "npm already has $pkgName@$Version with a different tarball (registry $existingShasum, local $wantShasum); bump the version."
  }
}

if (-not $published) {
  $npmToken = $env:NPM_TOKEN
  if (-not $npmToken) {
    # Fall back to the user-level npmrc, so a session does not need the token in
    # its environment. This script never writes that file and never reads it from
    # the repository: the token is a machine credential, not part of the project.
    $userNpmrc = Join-Path $homeDir '.npmrc'
    if (Test-Path $userNpmrc) {
      $authLine = Get-Content $userNpmrc |
        Where-Object { $_ -match '^\s*//registry\.npmjs\.org/:_authToken\s*=' } |
        Select-Object -First 1
      if ($authLine) { $npmToken = ($authLine -split '=', 2)[1].Trim() }
    }
  }
  if (-not $npmToken) {
    throw 'no npm publish token: set NPM_TOKEN, or add //registry.npmjs.org/:_authToken=... to ~/.npmrc.'
  }
  $npmrcDir = Join-Path $env:TEMP "$pkgName-npmrc"
  New-Item -ItemType Directory -Force -Path $npmrcDir | Out-Null
  $npmrc = Join-Path $npmrcDir '.npmrc'
  [System.IO.File]::WriteAllText($npmrc, "//registry.npmjs.org/:_authToken=$npmToken`n", (New-Object System.Text.UTF8Encoding($false)))
  $previousUserConfig = $env:npm_config_userconfig
  $env:npm_config_userconfig = $npmrc
  try {
    Info "publishing $pkgName@$Version to npm"
    # Keep pnpm's output: a bare throw hid the registry's own explanation
    # (E403 2FA, E409 already staged) behind "npm publish failed."
    # Publish the already-corrected tarball, not a fresh pack: pnpm would recreate
    # the 0644 modes for the macOS binaries that fix-pack-modes.mjs just repaired.
    $publishOutput = & $Node $Pnpm publish $tgz --no-git-checks 2>&1 | Out-String
    $publishCode = $LASTEXITCODE
    Write-Host $publishOutput.TrimEnd()
    if ($publishCode -ne 0) {
      if ($publishOutput -match 'previously staged version') {
        # npm's staged publishing: the upload was accepted and is waiting for
        # a maintainer's 2FA approval at the package page, so retrying only
        # repeats this conflict. Verification below decides whether it is live.
        Info 'version is already staged on npm; waiting for approval on the package page'
      } else {
        throw "npm publish failed (exit $publishCode); see the registry output above."
      }
    }
  } finally {
    if ($previousUserConfig) { $env:npm_config_userconfig = $previousUserConfig }
    else { Remove-Item Env:npm_config_userconfig -ErrorAction SilentlyContinue }
    Remove-Item $npmrcDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}

# The registry can answer before the version's tarball exists, and a first
# publish of a brand-new name can register only a 0.0.0-stage placeholder
# (measured: dist-tags.latest=0.0.0-stage, the real version absent) -- the
# documented remedy is to publish the same version a second time. Judge by
# the artifacts, not by the publish command's exit code, and give the
# registry time to settle before calling it a failure.
$registryOk = $false
# npm's tarball CDN answers 404 to HEAD even after the tarball is downloadable,
# and proxies can cache that 404 for the bare URL; verify with a normal GET and
# a fresh cache-busting query (the package tarball is about 1 MB).
for ($i = 1; $i -le 30; $i++) {
  try {
    $nonce = [guid]::NewGuid().ToString('N')
    $metaParams = @{ Uri = "${registryUrl}?verify=$nonce"; UseBasicParsing = $true; TimeoutSec = 30 }
    if ($ProxyUrl) { $metaParams.Proxy = $ProxyUrl }
    $meta = (Invoke-WebRequest @metaParams).Content | ConvertFrom-Json
    $latest = [string]$meta.'dist-tags'.latest
    $registered = $meta.versions.PSObject.Properties.Name -contains $Version
    if (-not $registered) {
      if ($latest -eq '0.0.0-stage') {
        Info "npm only has the 0.0.0-stage placeholder for $pkgName; publish $Version again to attach it"
      } else {
        Info "npm has not registered $Version yet (latest=$latest); retrying"
      }
    } else {
      $tarballUrl = $meta.versions.$Version.dist.tarball
      $tarballParams = @{ Uri = "${tarballUrl}?verify=$nonce"; UseBasicParsing = $true; TimeoutSec = 30 }
      if ($ProxyUrl) { $tarballParams.Proxy = $ProxyUrl }
      $tarball = Invoke-WebRequest @tarballParams
      if ($tarball.StatusCode -eq 200) {
        if ($latest -eq $Version) {
          $registryOk = $true
          Info "npm OK: $pkgName@$Version (latest, tarball reachable)"
          break
        }
        Info "npm has $Version but latest is $latest (a 0.0.0-stage placeholder blocks installs by name); publish again"
      }
    }
  } catch {
    Info "npm registry not reachable yet; retrying"
  }
  Start-Sleep -Seconds 8
}
if (-not $registryOk) { throw "npm has not exposed $pkgName@$Version after waiting. If the account uses staged publishing, approve the version at https://www.npmjs.com/package/$pkgName (Staged publishes -> Approve), then rerun with -SkipBump." }

# 5. Create the release (retry through flaky proxies).
if (-not $Notes) { $Notes = "Release $tag." }
$created = $false
for ($i = 1; $i -le 5; $i++) {
  & $Gh release create $tag $tgz $stableTgz --title $tag --target main --notes $Notes
  if ($LASTEXITCODE -eq 0) { $created = $true; break }
  Start-Sleep -Seconds 8
}
if (-not $created) {
  Info "release create failed; trying to upload the asset to an existing release"
  & $Gh release upload $tag $tgz $stableTgz --clobber
  if ($LASTEXITCODE -ne 0) { throw "Could not create the release or upload the asset." }
}

# 6. Verify the public asset URL.
$url = "https://github.com/ZjzMisaka/dsh-meeting/releases/download/$tag/$pkgName-$Version.tgz"
$assetOk = $false
for ($i = 1; $i -le 8; $i++) {
  try {
    $headParams = @{ Uri = $url; Method = 'Head'; UseBasicParsing = $true; TimeoutSec = 30 }
    if ($ProxyUrl) { $headParams.Proxy = $ProxyUrl }
    $head = Invoke-WebRequest @headParams
    if ($head.StatusCode -eq 200) {
      Info "asset OK: $url"
      $assetOk = $true
      break
    }
  } catch {}
  Start-Sleep -Seconds 8
}
if (-not $assetOk) { throw "Release created but the asset URL did not become reachable: $url" }

# 7. Refresh the awesome-dsh-plugin listing. The helper is a no-op when the
# entry already matches, and otherwise updates the stable tarball + description.
if ($SkipAwesome) {
  Info 'Awesome listing PR skipped (-SkipAwesome)'
} else {
  $awesomeScript = Join-Path $root 'tools\publish-awesome.ps1'
  $awesomeArgs = @{ Version = $Version; Node = $Node; Gh = $Gh }
  if ($AwesomeRepo) { $awesomeArgs.Repo = $AwesomeRepo }
  Info 'refreshing the Awesome listing PR'
  try {
    & $awesomeScript @awesomeArgs
  } catch {
    Info "warning: release succeeded, but the Awesome listing PR failed: $($_.Exception.Message)"
    Info "rerun: pwsh tools/publish-awesome.ps1 -Version $Version"
  }
}
Info 'done'
exit 0
