/** Model files: availability checks and downloads that go through the system proxy. */
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'

const SENSE_VOICE =
  'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07'
const VAD = 'https://huggingface.co/csukuangfj/vad/resolve/fba88cd2e921609e7675c3aaf51e0b9b295da4bc/silero_vad.onnx'
const EMBEDDING =
  'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx'
const WHISPER_BIN = 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-blas-bin-x64.zip'
const WHISPER_MODEL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin'
// pyannote segmentation-3.0, exported to ONNX by the sherpa-onnx project. The
// model file itself records csukuangfj/pyannote-models as its origin, but that
// repository only holds the PyTorch weights; the .onnx lives in this export.
const SEGMENTATION = 'https://huggingface.co/csukuangfj/sherpa-onnx-pyannote-segmentation-3-0/resolve/main/model.onnx'

/** @param {string} models */
export function modelStatus(models) {
  const core =
    existsSync(join(models, 'sensevoice', 'model.int8.onnx')) &&
    existsSync(join(models, 'sensevoice', 'tokens.txt')) &&
    existsSync(join(models, 'vad', 'silero_vad.onnx'))
  const diarization = existsSync(join(models, 'diarization', '3dspeaker_campplus.onnx'))
  const whisper =
    existsSync(join(models, 'whisper', 'Release', 'whisper-cli.exe')) &&
    existsSync(join(models, 'whisper', 'ggml-large-v3-turbo-q5_0.bin'))
  const segmentation = existsSync(join(models, 'segmentation', 'model.onnx'))
  return { core, diarization, whisper, segmentation }
}

/**
 * @param {{models: string, want: {core?: boolean, diarization?: boolean, whisper?: boolean},
 *          onProgress?: (progress: {label: string, received: number, total: number}) => void}} options
 */
export async function downloadModels({ models, want, onProgress = () => {} }) {
  const files = []

  if (want.core) {
    files.push([`${SENSE_VOICE}/model.int8.onnx`, join(models, 'sensevoice', 'model.int8.onnx')])
    files.push([`${SENSE_VOICE}/tokens.txt`, join(models, 'sensevoice', 'tokens.txt')])
    files.push([VAD, join(models, 'vad', 'silero_vad.onnx')])
  }
  if (want.diarization) {
    files.push([EMBEDDING, join(models, 'diarization', '3dspeaker_campplus.onnx')])
  }
  if (want.segmentation) {
    files.push([SEGMENTATION, join(models, 'segmentation', 'model.onnx')])
  }
  if (want.whisper) {
    files.push([WHISPER_BIN, join(models, 'whisper', 'whisper-blas.zip')])
    files.push([WHISPER_MODEL, join(models, 'whisper', 'ggml-large-v3-turbo-q5_0.bin')])
  }

  for (const [url, target] of files) {
    if (existsSync(target) && statSync(target).size > 0) continue
    await downloadFile(url, target, onProgress)
  }

  if (want.whisper) {
    const zip = join(models, 'whisper', 'whisper-blas.zip')
    if (existsSync(zip)) {
      await run(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Expand-Archive -LiteralPath '${zip}' -DestinationPath '${join(models, 'whisper')}' -Force`,
        ],
        '解压 whisper.cpp',
      )
      rmSync(zip, { force: true })
    }
  }

  return modelStatus(models)
}

/**
 * Windows' own HTTP stack honours the system proxy, which Node's fetch does not.
 * Download through PowerShell and report progress by polling the growing file.
 */
async function downloadFile(url, target, report) {
  mkdirSync(dirname(target), { recursive: true })
  const name = url.split('/').pop()
  const temp = `${target}.part`
  rmSync(temp, { force: true })
  report({ label: name, received: 0, total: 0 })

  if (process.platform === 'win32') {
    await downloadWithPowerShell(url, temp, name, report)
  } else {
    await downloadWithFetch(url, temp, name, report)
  }
  renameSync(temp, target)
}

function downloadWithPowerShell(url, temp, name, report) {
  return new Promise((resolve, reject) => {
    const script = [
      "$ProgressPreference='SilentlyContinue'",
      `try { Invoke-WebRequest -Uri '${url}' -OutFile '${temp}' -UseBasicParsing -TimeoutSec 3600 }`,
      'catch { Write-Error $_.Exception.Message; exit 1 }',
    ].join(String.fromCharCode(10))
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true })
    let stderr = ''
    child.stderr.on('data', data => {
      stderr += data.toString()
    })

    let lastSize = -1
    let stalled = 0
    const timer = setInterval(() => {
      let size
      try {
        size = statSync(temp).size
      } catch {
        size = 0
      }
      report({ label: name, received: size, total: 0 })
      if (size === lastSize) stalled += 1
      else {
        stalled = 0
        lastSize = size
      }
      if (stalled > 120) {
        child.kill()
        reject(new Error(`下载停滞：${name}`))
      }
    }, 500)

    child.on('error', error => {
      clearInterval(timer)
      reject(error)
    })
    child.on('exit', code => {
      clearInterval(timer)
      if (code === 0 && existsSync(temp)) resolve()
      else reject(new Error(`下载失败 (${code})：${stderr.slice(-160) || name}`))
    })
  })
}

async function downloadWithFetch(url, temp, name, report) {
  const response = await fetch(url, { redirect: 'follow' })
  if (!response.ok || !response.body) throw new Error(`下载失败 ${response.status}: ${url}`)
  const total = Number(response.headers.get('content-length') ?? 0)
  let received = 0
  const counter = new TransformStream({
    transform(chunk, controller) {
      received += chunk.byteLength
      report({ label: name, received, total })
      controller.enqueue(chunk)
    },
  })
  await pipeline(Readable.fromWeb(response.body.pipeThrough(counter)), createWriteStream(temp))
}

function run(command, args, label) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true })
    let output = ''
    child.stdout.on('data', data => {
      output += data
    })
    child.stderr.on('data', data => {
      output += data
    })
    child.on('error', reject)
    child.on('exit', code => {
      if (code === 0) resolve()
      else reject(new Error(`${label} 失败 (${code}): ${output.slice(-200)}`))
    })
  })
}
