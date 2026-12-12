<#
.SYNOPSIS
  Build the C# sidecars: the caption overlay and the system-audio capture host.

.DESCRIPTION
  The one place the csc invocation lives, so tools/release.ps1 and the READMEs
  cannot drift apart. Uses the .NET Framework 4.8 compiler that ships with
  Windows, so no SDK is needed.

  /codepage:65001 is required, not cosmetic: sidecar/Overlay.cs is UTF-8
  *without* a BOM and holds non-ASCII display literals, so a build without it
  silently produces mojibake in the overlay's language tags.

.PARAMETER OutDir
  Where the .exe files are written. Defaults to sidecar/. A relative path is
  resolved against the repository root.

.PARAMETER Only
  overlay      just MeetingOverlay.exe
  system-audio just SystemAudio.exe
  all          both (default)

.EXAMPLE
  pwsh scripts/build-sidecar.ps1

.EXAMPLE
  pwsh scripts/build-sidecar.ps1 -OutDir $env:TEMP\sidecar-check

.EXAMPLE
  pwsh scripts/build-sidecar.ps1 -Only overlay
#>
[CmdletBinding()]
param(
  [string]$OutDir,
  [ValidateSet('overlay', 'system-audio', 'all')][string]$Only = 'all'
)

$ErrorActionPreference = 'Stop'

$root = Split-Path $PSScriptRoot -Parent
$sources = Join-Path $root 'sidecar'

$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$ref = 'C:\Program Files (x86)\Reference Assemblies\Microsoft\Framework\.NETFramework\v4.8'
if (-not (Test-Path $csc)) { throw "csc.exe not found at $csc" }
if (-not (Test-Path $ref)) { throw "Reference assemblies not found at $ref" }

if (-not $OutDir) {
  $OutDir = Join-Path $root 'sidecar'
} elseif (-not [System.IO.Path]::IsPathRooted($OutDir)) {
  $OutDir = Join-Path $root $OutDir
}
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$OutDir = (Resolve-Path -LiteralPath $OutDir).Path

# The two builds differ only in their source file and the references they need.
$builds = @(
  @{
    Name       = 'overlay'
    Source     = 'Overlay.cs'
    Output     = 'MeetingOverlay.exe'
    References = @('System.dll', 'System.Core.dll', 'System.Net.Http.dll', 'PresentationFramework.dll',
      'PresentationCore.dll', 'WindowsBase.dll', 'System.Xaml.dll', 'System.Web.Extensions.dll')
  },
  @{
    Name       = 'system-audio'
    Source     = 'SystemAudio.cs'
    Output     = 'SystemAudio.exe'
    References = @('System.dll', 'System.Core.dll')
  }
)

$selected = if ($Only -eq 'all') { $builds } else { @($builds | Where-Object { $_.Name -eq $Only }) }

foreach ($build in $selected) {
  $source = Join-Path $sources $build.Source
  if (-not (Test-Path $source)) { throw "Source not found: $source" }
  $out = Join-Path $OutDir $build.Output
  $refArgs = @($build.References | ForEach-Object { '/r:' + (Join-Path $ref $_) })
  $cscArgs = @('/nologo', '/noconfig', '/target:winexe', '/codepage:65001', "/out:$out") + $refArgs + @($source)

  Write-Host "compiling $($build.Source) -> $out"
  & $csc @cscArgs
  if ($LASTEXITCODE -ne 0) { throw "$($build.Name) build failed (csc exit $LASTEXITCODE)." }
  if (-not (Test-Path $out)) { throw "$($build.Name) build reported success but wrote no $out" }

  $size = (Get-Item $out).Length
  if ($size -lt 4096) { throw "$($build.Name) build wrote a suspiciously small $out ($size bytes)." }
  Write-Host ("  ok  {0}  {1:N0} bytes" -f $out, $size)
}

Write-Host "sidecar build complete: $OutDir"
