param(
  [switch]$WithDiarization,
  [switch]$WithWhisper,
  [switch]$WithSegmentation,
  [switch]$All
)
# Download the local models used by dsh-meeting.
#   scripts\download-models.ps1                  core only (recognition + VAD, ~232 MB)
#   scripts\download-models.ps1 -WithDiarization add speaker separation (~34 MB + shared ONNX Runtime)
#   scripts\download-models.ps1 -WithSegmentation add re-cut segmentation + ONNX Runtime (~116 MB)
#   scripts\download-models.ps1 -WithWhisper     add Whisper refinement (~570 MB)
#   scripts\download-models.ps1 -All             everything
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

if ($All) { $WithDiarization = $true; $WithWhisper = $true; $WithSegmentation = $true }

$Root = Split-Path $PSScriptRoot -Parent
$Models = Join-Path $Root 'models'
# Non-meeting state (settings, the downloaded ONNX Runtime) lives beside the models
# unless DSH_MEETING_DATA moves it, exactly where the engine looks for it.
$DataRoot = if ($env:DSH_MEETING_DATA) { $env:DSH_MEETING_DATA } else { Split-Path $Models -Parent }
New-Item -ItemType Directory -Force -Path `
  (Join-Path $Models 'sensevoice'), (Join-Path $Models 'vad') | Out-Null
if ($WithDiarization) { New-Item -ItemType Directory -Force -Path (Join-Path $Models 'diarization') | Out-Null }
if ($WithDiarization) { New-Item -ItemType Directory -Force -Path (Join-Path $Models 'diarization\community1') | Out-Null }
if ($WithSegmentation) { New-Item -ItemType Directory -Force -Path (Join-Path $Models 'segmentation') | Out-Null }
if ($WithWhisper) { New-Item -ItemType Directory -Force -Path (Join-Path $Models 'whisper') | Out-Null }

# The download locations live next to the engine that also uses them, so the
# script and the in-app model panel cannot drift apart.
$Urls = Get-Content (Join-Path $PSScriptRoot '..\engine\lib\model-urls.json') -Raw | ConvertFrom-Json

$SenseVoice = $Urls.senseVoice
$SileroVad = $Urls.vad
$Diarization = $Urls.diarization
$WhisperBin = $Urls.whisperBin
$WhisperModel = $Urls.whisperModel
$Segmentation = $Urls.segmentation

function Get-File([string]$Url, [string]$Path, [string]$Label, [string]$Sha256 = '') {
  if (Test-Path $Path) {
    if (-not $Sha256 -or ((Get-FileHash $Path -Algorithm SHA256).Hash -ieq $Sha256)) {
      $size = [math]::Round((Get-Item $Path).Length / 1MB, 1)
      Write-Host "skip  $Label ($size MB)"
      return
    }
    Write-Host "retry $Label (SHA-256 mismatch)"
    Remove-Item -Force $Path
  }
  Write-Host "fetch $Label"
  Invoke-WebRequest -Uri $Url -OutFile $Path -UseBasicParsing -TimeoutSec 3600
  if ($Sha256 -and ((Get-FileHash $Path -Algorithm SHA256).Hash -ine $Sha256)) {
    Remove-Item -Force $Path
    throw "SHA-256 mismatch for $Label"
  }
  Write-Host "  ok  $([math]::Round((Get-Item $Path).Length / 1MB, 1)) MB"
}

# --- core: speech recognition (required) ---
Get-File "$SenseVoice/model.int8.onnx" (Join-Path $Models 'sensevoice\model.int8.onnx') 'SenseVoice int8'
Get-File "$SenseVoice/tokens.txt" (Join-Path $Models 'sensevoice\tokens.txt') 'SenseVoice tokens'
Get-File $SileroVad (Join-Path $Models 'vad\silero_vad.onnx') 'Silero VAD'

# --- optional: speaker separation ---
if ($WithDiarization) {
  Get-File $Diarization.segmentation.url (Join-Path $Models 'diarization\community1\segmentation-3.0.onnx') 'pyannote community-1 segmentation' $Diarization.segmentation.sha256
  Get-File $Diarization.embedding.url (Join-Path $Models 'diarization\community1\embedding-resnet34.onnx') 'WeSpeaker ResNet34 embedding' $Diarization.embedding.sha256
  Get-File $Diarization.plda.url (Join-Path $Models 'diarization\community1\plda-params-vbx.json') 'community-1 VBx parameters' $Diarization.plda.sha256
}

# --- optional: re-cut segmentation ---
if ($WithSegmentation) {
  Get-File $Segmentation (Join-Path $Models 'segmentation\model.onnx') 'pyannote segmentation-3.0'
}

# --- shared by speaker separation and re-cut: the ONNX Runtime they load ---
if ($WithDiarization -or $WithSegmentation) {
  # The panel downloads the runtime on demand; a script install has to place it too,
  # or an offline machine ends up with the model and no way to run it.
  $OrtRoot = Join-Path $DataRoot ('ort\' + $Urls.onnxRuntime.version)
  New-Item -ItemType Directory -Force -Path (Join-Path $OrtRoot 'node_modules') | Out-Null
  $OrtPackages = @(
    @{ name = 'onnxruntime-node'; url = $Urls.onnxRuntime.node; platform = $true },
    @{ name = 'onnxruntime-common'; url = $Urls.onnxRuntime.common; platform = $false }
  )
  foreach ($package in $OrtPackages) {
    $installed = Join-Path $OrtRoot ('node_modules\' + $package.name)
    $binding = Join-Path $installed 'bin\napi-v6\win32\x64\onnxruntime_binding.node'
    if ((Test-Path (Join-Path $installed 'package.json')) -and (-not $package.platform -or (Test-Path $binding))) {
      Write-Host "skip  $($package.name)"
      continue
    }
    $tgz = Join-Path $OrtRoot ($package.name + '.tgz')
    Get-File $package.url $tgz $package.name
    $stage = Join-Path $OrtRoot ('staging\' + $package.name)
    New-Item -ItemType Directory -Force -Path $stage | Out-Null
    $entries = @()
    if ($package.platform) { $entries = @('package/package.json', 'package/dist', 'package/bin/napi-v6/win32/x64') }
    tar -xzf $tgz -C $stage @entries
    Remove-Item -Recurse -Force $installed -ErrorAction SilentlyContinue
    Move-Item (Join-Path $stage 'package') $installed
    Remove-Item -Recurse -Force $tgz, $stage -ErrorAction SilentlyContinue
  }
}

# --- optional: Whisper refinement ---
if ($WithWhisper) {
  $whisperZip = Join-Path $Models 'whisper\whisper-blas.zip'
  Get-File $WhisperBin $whisperZip 'whisper.cpp BLAS build'
  if (-not (Test-Path (Join-Path $Models 'whisper\Release\whisper-cli.exe'))) {
    Expand-Archive -LiteralPath $whisperZip -DestinationPath (Join-Path $Models 'whisper') -Force
  }
  Remove-Item $whisperZip -Force -ErrorAction SilentlyContinue
  Get-File $WhisperModel (Join-Path $Models 'whisper\ggml-large-v3-turbo-q5_0.bin') 'Whisper large-v3-turbo q5'
}

Write-Host ''
Write-Host "models: $Models"
Write-Host ("  recognition    : " + (Test-Path (Join-Path $Models 'sensevoice\model.int8.onnx')))
Write-Host ("  speaker split  : " + (Test-Path (Join-Path $Models 'diarization\community1\segmentation-3.0.onnx')))
Write-Host ("  re-cut segment : " + (Test-Path (Join-Path $Models 'segmentation\model.onnx')))
Write-Host ("  re-cut runtime : " + (Test-Path (Join-Path $DataRoot ('ort\' + $Urls.onnxRuntime.version + '\node_modules\onnxruntime-node\package.json'))))
Write-Host ("  whisper refine : " + (Test-Path (Join-Path $Models 'whisper\ggml-large-v3-turbo-q5_0.bin')))
