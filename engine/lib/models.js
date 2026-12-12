/** Model files: availability checks and downloads that go through the system proxy. */
import {
  closeSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'

/**
 * The one place the download locations live. `scripts/download-models.ps1` reads
 * the same file, so a moved or re-pinned model cannot drift between the panel
 * download and the script download.
 *
 * @type {{senseVoice: string, vad: string, embedding: string, whisperBin: string,
 *         whisperModel: string, segmentation: string}}
 */
const URLS = JSON.parse(readFileSync(new URL('./model-urls.json', import.meta.url), 'utf8'))
// pyannote segmentation-3.0, exported to ONNX by the sherpa-onnx project. The
// model file itself records csukuangfj/pyannote-models as its origin, but that
// repository only holds the PyTorch weights; the .onnx lives in this export.
const SENSE_VOICE = URLS.senseVoice
const VAD = URLS.vad
const EMBEDDING = URLS.embedding
const WHISPER_BIN = URLS.whisperBin
const WHISPER_MODEL = URLS.whisperModel
const SEGMENTATION = URLS.segmentation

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
    // A file already in place is skipped only when it looks like a file: the old
    // `size > 0` test kept a saved error page installed forever.
    if (existsSync(target) && !downloadProblem(target, target.split(/[\\/]/).pop())) continue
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
  // Validate before the rename: a file that lands in place is trusted by every
  // later run, so a proxy's error page must never get that far.
  const problem = downloadProblem(temp, name)
  if (problem) throw new Error(problem)
  renameSync(temp, target)
}

/** How much of a downloaded file is read to recognise an error page. */
const SNIFF_BYTES = 512

/**
 * Why this downloaded file is not the model, or null when it looks usable.
 *
 * A proxy, a captive portal or a redirect can answer 200 with an HTML page; the
 * installer used to rename that into place and then count it as installed
 * forever. Contents are not hashed — these URLs are not pinned — so the check is
 * the size and the first bytes: an empty body, or one that opens like markup.
 *
 * @param {string} path
 * @param {string} name
 * @returns {string|null}
 */
function downloadProblem(path, name) {
  let size
  try {
    size = statSync(path).size
  } catch {
    return `下载失败：${name} 写入了空文件`
  }
  if (size === 0) return `下载失败：${name} 写入了空文件`
  const sniff = Buffer.alloc(Math.min(size, SNIFF_BYTES))
  const fd = openSync(path, 'r')
  try {
    readSync(fd, sniff, 0, sniff.length, 0)
  } finally {
    closeSync(fd)
  }
  const head = sniff.toString('utf8').trimStart().toLowerCase()
  if (head.startsWith('<!doctype') || head.startsWith('<html') || head.startsWith('<head')) {
    return `下载失败：${name} 返回的是网页，不是模型文件`
  }
  return null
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
