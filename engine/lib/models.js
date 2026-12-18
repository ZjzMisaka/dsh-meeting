/** Model files: availability checks and downloads that go through the system proxy. */
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { downloadFile, downloadProblem, runCommand } from './download.js'
import { diarizationAvailable, PRECISE_DIARIZATION_FILES } from './diarize.js'
import { installOrt } from './ort-runtime.js'
import { whisperAvailable, whisperSupported } from './whisper.js'

/**
 * The one place the download locations live. `scripts/download-models.ps1` reads
 * the same file, so a moved or re-pinned model cannot drift between the panel
 * download and the script download.
 *
 * @type {{senseVoice: string, vad: string, diarization: {segmentation: string, embedding: string, plda: string},
 *         whisperBin: string, whisperModel: string, segmentation: string,
 *         onnxRuntime: {version: string, node: string, common: string}}}
 */
const URLS = JSON.parse(readFileSync(new URL('./model-urls.json', import.meta.url), 'utf8'))
// pyannote segmentation-3.0, exported to ONNX by the sherpa-onnx project. The
// model file itself records csukuangfj/pyannote-models as its origin, but that
// repository only holds the PyTorch weights; the .onnx lives in this export.
const SENSE_VOICE = URLS.senseVoice
const VAD = URLS.vad
const DIARIZATION = URLS.diarization
const WHISPER_BIN = URLS.whisperBin
const WHISPER_MODEL = URLS.whisperModel
const SEGMENTATION = URLS.segmentation

/** @param {string} models */
export function modelStatus(models) {
  const core =
    existsSync(join(models, 'sensevoice', 'model.int8.onnx')) &&
    existsSync(join(models, 'sensevoice', 'tokens.txt')) &&
    existsSync(join(models, 'vad', 'silero_vad.onnx'))
  const diarization = diarizationAvailable(models)
  const whisper = whisperAvailable(models)
  const segmentation = existsSync(join(models, 'segmentation', 'model.onnx'))
  return { core, diarization, whisper, segmentation }
}

/**
 * @param {{models: string, cacheRoot: string,
 *          want: {core?: boolean, diarization?: boolean, whisper?: boolean, segmentation?: boolean},
 *          onProgress?: (progress: {label: string, received: number, total: number}) => void}} options
 */
export async function downloadModels({ models, cacheRoot, want, onProgress = () => {} }) {
  const files = []

  if (want.core) {
    files.push([`${SENSE_VOICE}/model.int8.onnx`, join(models, 'sensevoice', 'model.int8.onnx')])
    files.push([`${SENSE_VOICE}/tokens.txt`, join(models, 'sensevoice', 'tokens.txt')])
    files.push([VAD, join(models, 'vad', 'silero_vad.onnx')])
  }
  if (want.diarization) {
    files.push([DIARIZATION.segmentation, join(models, PRECISE_DIARIZATION_FILES.segmentation)])
    files.push([DIARIZATION.embedding, join(models, PRECISE_DIARIZATION_FILES.embedding)])
    files.push([DIARIZATION.plda, join(models, PRECISE_DIARIZATION_FILES.plda)])
  }
  if (want.segmentation) {
    files.push([SEGMENTATION, join(models, 'segmentation', 'model.onnx')])
  }
  if (want.whisper) {
    if (!whisperSupported()) throw new Error('Whisper refinement is not available on this platform')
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
      await runCommand(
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

  // The accuracy-first speaker pipeline and the re-cut both need the generic
  // ONNX runtime, which is not an install-time dependency. Install it with
  // either optional feature; sharing the cache means it downloads only once.
  if (want.diarization || want.segmentation) await installOrt({ cacheRoot, onProgress })

  return modelStatus(models)
}
