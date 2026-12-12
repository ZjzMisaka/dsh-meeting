param(
  [switch]$WithDiarization,
  [switch]$WithWhisper,
  [switch]$WithSegmentation,
  [switch]$All
)
# Download the local models used by dsh-meeting.
#   scripts\download-models.ps1                  core only (recognition + VAD, ~232 MB)
#   scripts\download-models.ps1 -WithDiarization add speaker separation (~27 MB)
#   scripts\download-models.ps1 -WithSegmentation add re-cut segmentation (~6 MB)
#   scripts\download-models.ps1 -WithWhisper     add Whisper refinement (~570 MB)
#   scripts\download-models.ps1 -All             everything
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

if ($All) { $WithDiarization = $true; $WithWhisper = $true; $WithSegmentation = $true }

$Root = Split-Path $PSScriptRoot -Parent
$Models = Join-Path $Root 'models'
New-Item -ItemType Directory -Force -Path `
  (Join-Path $Models 'sensevoice'), (Join-Path $Models 'vad') | Out-Null
if ($WithDiarization) { New-Item -ItemType Directory -Force -Path (Join-Path $Models 'diarization') | Out-Null }
if ($WithSegmentation) { New-Item -ItemType Directory -Force -Path (Join-Path $Models 'segmentation') | Out-Null }
if ($WithWhisper) { New-Item -ItemType Directory -Force -Path (Join-Path $Models 'whisper') | Out-Null }

$SenseVoice = 'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07'
$SileroVad = 'https://huggingface.co/csukuangfj/vad/resolve/fba88cd2e921609e7675c3aaf51e0b9b295da4bc/silero_vad.onnx'
$Embedding = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx'
$WhisperBin = 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-blas-bin-x64.zip'
$WhisperModel = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin'
$Segmentation = 'https://huggingface.co/csukuangfj/sherpa-onnx-pyannote-segmentation-3-0/resolve/main/model.onnx'

function Get-File([string]$Url, [string]$Path, [string]$Label) {
  if (Test-Path $Path) {
    $size = [math]::Round((Get-Item $Path).Length / 1MB, 1)
    Write-Host "skip  $Label ($size MB)"
    return
  }
  Write-Host "fetch $Label"
  Invoke-WebRequest -Uri $Url -OutFile $Path -UseBasicParsing -TimeoutSec 3600
  Write-Host "  ok  $([math]::Round((Get-Item $Path).Length / 1MB, 1)) MB"
}

# --- core: speech recognition (required) ---
Get-File "$SenseVoice/model.int8.onnx" (Join-Path $Models 'sensevoice\model.int8.onnx') 'SenseVoice int8'
Get-File "$SenseVoice/tokens.txt" (Join-Path $Models 'sensevoice\tokens.txt') 'SenseVoice tokens'
Get-File $SileroVad (Join-Path $Models 'vad\silero_vad.onnx') 'Silero VAD'

# --- optional: speaker separation ---
if ($WithDiarization) {
  Get-File $Embedding (Join-Path $Models 'diarization\3dspeaker_campplus.onnx') 'CAM++ speaker embedding'
}

# --- optional: re-cut segmentation ---
if ($WithSegmentation) {
  Get-File $Segmentation (Join-Path $Models 'segmentation\model.onnx') 'pyannote segmentation-3.0'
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
Write-Host ("  speaker split  : " + (Test-Path (Join-Path $Models 'diarization\3dspeaker_campplus.onnx')))
Write-Host ("  re-cut segment : " + (Test-Path (Join-Path $Models 'segmentation\model.onnx')))
Write-Host ("  whisper refine : " + (Test-Path (Join-Path $Models 'whisper\ggml-large-v3-turbo-q5_0.bin')))
