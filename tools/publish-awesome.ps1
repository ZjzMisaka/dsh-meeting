<#
.SYNOPSIS
  Refresh the awesome-dsh-plugin entry (description + stable tarball) and open/update its PR.

.EXAMPLE
  pwsh tools/publish-awesome.ps1 -Version 0.4.2
  pwsh tools/publish-awesome.ps1 -Version 0.4.2 -DryRun
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Version,
  # Checkout of the awesome-dsh-plugin fork. Resolved after the param block:
  # -Repo, then $env:AWESOME_DSH_REPO, then this maintainer machine's default.
  [string]$Repo,
  [string]$Branch,
  [string]$ForkOwner = 'ZjzMisaka',
  [string]$Upstream = 'awesome-dsh-plugin/awesome-dsh-plugin',
  [string]$Node = $env:DSH_NODE_EXECUTABLE,
  [string]$Gh,
  [switch]$DryRun
)

$ErrorActionPreference = 'Continue'
function Info($message) { Write-Host "[awesome] $message" }

# Maintainer machine default; AWESOME_DSH_REPO keeps the script usable from a
# different checkout without editing it.
if (-not $Repo) {
  $Repo = if ($env:AWESOME_DSH_REPO) { $env:AWESOME_DSH_REPO } else { 'F:\_programming\deepseek\awesome-dsh-plugin' }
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
$Gh = Resolve-Gh $Gh
if (-not $Node) {
  $found = Get-Command node -ErrorAction SilentlyContinue
  if ($found) { $Node = $found.Source }
}
if (-not $Node) { throw 'Cannot find node; pass -Node.' }

# Same fallback as release.ps1: this machine's git does not read the Windows
# (WinINET) proxy setting, and gh needs the proxy in its environment.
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

if (-not (Test-Path (Join-Path $Repo '.git'))) { throw "Not a git repository: $Repo" }
$yml = Join-Path $Repo 'data\plugins\ZjzMisaka__dsh-meeting.yml'
if (-not (Test-Path $yml)) { throw "Entry not found: $yml" }
$tag = "v$Version"
# The canonical entry metadata stays UTF-8 JSON so this PowerShell script remains
# ASCII-only and runs in both Windows PowerShell and PowerShell 7.
$metadataPath = Join-Path $PSScriptRoot 'awesome-entry.json'
$metadata = [System.IO.File]::ReadAllText($metadataPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
$tarball = [string]$metadata.tarball
$descriptionEn = [string]$metadata.description.en
$descriptionZh = [string]$metadata.description.zh
$yamlSingleQuoted = { param([string]$value) "'" + $value.Replace("'", "''") + "'" }
$descriptionPattern = '(?ms)^description:\r?\n  en:[^\r\n]*\r?\n  zh:[^\r\n]*'

# Reuse an open dsh-meeting PR when there is one; only create a branch/PR
# otherwise. The search is retried because a flaky proxy once turned a failed
# lookup into a duplicate PR.
$existing = $null
$query = "repo:$Upstream+is:pr+is:open+author:$ForkOwner+dsh-meeting"
$search = $null
for ($i = 1; $i -le 3; $i++) {
  $raw = (& $Gh api "search/issues?q=$query&per_page=20" 2>$null) -join "`n"
  if ($LASTEXITCODE -eq 0 -and $raw) {
    try { $search = $raw | ConvertFrom-Json; break } catch { }
  }
  Info "open-PR search attempt $i failed"
  Start-Sleep -Seconds 3
}
if (-not $search) {
  throw 'Could not search open PRs after 3 attempts; refusing to open a duplicate. Retry when GitHub is reachable.'
}
foreach ($item in @($search.items)) {
  $candidate = $null
  $raw = (& $Gh api "repos/$Upstream/pulls/$($item.number)" 2>$null) -join "`n"
  if ($LASTEXITCODE -eq 0 -and $raw) {
    try { $candidate = $raw | ConvertFrom-Json } catch { $candidate = $null }
  }
  if ($candidate -and $candidate.head.ref -like 'update-dsh-meeting-*' -and $candidate.head.repo.owner.login -eq $ForkOwner) {
    $existing = $candidate
    break
  }
}
if (-not $Branch) {
  if ($existing) {
    $Branch = $existing.head.ref
  } else {
    $digits = ($Version -replace '[^0-9]', '')
    $Branch = "update-dsh-meeting-$digits"
  }
}
$number = if ($existing -and $existing.head.ref -eq $Branch) { $existing.number } else { $null }
$updating = [bool]$number
if ($updating) { Info "will update open PR #$number (branch $Branch)" }
else { Info "will open a new PR on branch $Branch" }

if ($DryRun) {
  if ($updating) { Info "dry run: would refresh PR #$number with the current description and stable tarball" }
  else { Info "dry run: would update $yml (description + stable tarball) and open a PR on $Branch when the entry differs" }
  return
}
Set-Location $Repo
Info "fetching upstream"
& git @gitProxy fetch upstream main
if ($LASTEXITCODE -ne 0) { throw 'git fetch failed.' }

Info "branch $Branch from upstream/main"
& git checkout -B $Branch upstream/main | Out-Null
$text = [System.IO.File]::ReadAllText($yml)
$newline = if ($text.Contains("`r`n")) { "`r`n" } else { "`n" }
$descriptionBlock = "description:$newline  en: $(& $yamlSingleQuoted $descriptionEn)$newline  zh: $(& $yamlSingleQuoted $descriptionZh)"
$updated = [regex]::Replace($text, 'releases/(?:download/v[^/]+|latest/download)/[^/]+\.tgz', 'releases/latest/download/dsh-meeting-plugin.tgz')
if ($updated -eq $text -and $text -notmatch [regex]::Escape($tarball)) {
  throw 'Could not find the tarball line to update.'
}
if (-not [regex]::IsMatch($updated, $descriptionPattern)) {
  throw 'Could not find the description block to update.'
}
$updated = [regex]::Replace($updated, $descriptionPattern, { param($match) $descriptionBlock })
if ($updated -eq $text) {
  Info 'entry already matches the current description and stable tarball; no Awesome PR is needed.'
  return
}
[System.IO.File]::WriteAllText($yml, $updated, (New-Object System.Text.UTF8Encoding($false)))

Info "regenerating README"
& $Node (Join-Path $Repo 'scripts\generate-readme.mjs')
if ($LASTEXITCODE -ne 0) { throw 'README generation failed.' }
# Upstream regenerates these after merge; keep only the entry file in the PR.
& git checkout -- README.md README.zh.md

& git add data/plugins/ZjzMisaka__dsh-meeting.yml
& git commit -m "Refresh ZjzMisaka/dsh-meeting marketplace entry" | Out-Null



$token = & $Gh auth token
$remote = "https://x-access-token:$token@github.com/$ForkOwner/awesome-dsh-plugin.git"
$pushed = $false
for ($i = 1; $i -le 5; $i++) {
  if ($updating) {
    & git @gitProxy push --force $remote "${Branch}:${Branch}"
  } else {
    & git @gitProxy push $remote "${Branch}:${Branch}"
  }
  if ($LASTEXITCODE -eq 0) { $pushed = $true; break }
  Start-Sleep -Seconds 8
}
if (-not $pushed) { throw 'git push failed.' }

$title = "Refresh ZjzMisaka/dsh-meeting marketplace entry"
# Single-quoted here-string: backticks are markdown code fences here, and a
# double-quoted string would turn `r into a carriage return in the PR body.
$body = @'
Updates the English and Chinese description to reflect the current feature set and Windows/macOS support. The install tarball continues to use the stable `releases/latest/download/dsh-meeting-plugin.tgz` asset. Only this plugin's entry is changed.
'@
if ($updating) {
  Info "updating PR #$number"
  $payload = @{ title = $title; body = $body } | ConvertTo-Json
  $file = Join-Path $env:TEMP "awesome-pr-$number.json"
  [System.IO.File]::WriteAllText($file, $payload, (New-Object System.Text.UTF8Encoding($false)))
  & $Gh api "repos/$Upstream/pulls/$number" -X PATCH --input $file | Out-Null
  Remove-Item $file -Force
  Info "https://github.com/$Upstream/pull/$number"
} else {
  Info 'opening a new PR'
  $payload = @{ title = $title; head = "${ForkOwner}:$Branch"; base = 'main'; body = $body } | ConvertTo-Json
  $file = Join-Path $env:TEMP "awesome-pr-new.json"
  [System.IO.File]::WriteAllText($file, $payload, (New-Object System.Text.UTF8Encoding($false)))
  $result = & $Gh api "repos/$Upstream/pulls" -X POST --input $file | ConvertFrom-Json
  Remove-Item $file -Force
  Info $result.html_url
}

exit 0
