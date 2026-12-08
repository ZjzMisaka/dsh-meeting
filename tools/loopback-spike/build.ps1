<#
.SYNOPSIS
  Build tools/loopback-spike/LoopbackSpike.exe with the Windows C# compiler.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools/loopback-spike/build.ps1
#>
$ErrorActionPreference = 'Stop'

$here = $PSScriptRoot
if (-not $here) { $here = Split-Path -Parent $MyInvocation.MyCommand.Path }
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$ref = 'C:\Program Files (x86)\Reference Assemblies\Microsoft\Framework\.NETFramework\v4.8'
if (-not (Test-Path $csc)) { throw "csc.exe not found: $csc" }
if (-not (Test-Path $ref)) { throw "Reference assemblies not found: $ref" }

$out = Join-Path $here 'LoopbackSpike.exe'
$cscArgs = @(
  '/nologo',
  '/noconfig',
  '/target:exe',
  ('/out:' + $out),
  ('/r:' + (Join-Path $ref 'System.dll')),
  ('/r:' + (Join-Path $ref 'System.Core.dll')),
  (Join-Path $here 'LoopbackSpike.cs')
)

& $csc @cscArgs
if ($LASTEXITCODE -ne 0) { throw 'Loopback spike build failed.' }
Write-Host "built $out"
