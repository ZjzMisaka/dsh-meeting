/** Offline check: diarize a WAV with the accuracy-first pipeline and print the result. */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { captionId } from '../engine/lib/caption.js'
import { readWav } from '../engine/lib/wav.js'
import { diarizationAvailable } from '../engine/lib/diarize-model.js'
import { runPreciseDiarization } from '../engine/lib/diarize-precise.js'
import { loadOrt } from '../engine/lib/ort-runtime.js'

const [, , wavPath, modelsArg, meetingDir, expectedArg] = process.argv
if (!wavPath || !modelsArg) {
  console.error('usage: node test-diarize.js <wav> <models-dir> [meeting-dir] [expected-speakers]')
  process.exit(2)
}
const models = resolve(modelsArg)
const cacheRoot = process.env.DSH_MEETING_CACHE ?? dirname(models)
if (!diarizationAvailable(models)) {
  console.error('community-1 diarization models missing under', models)
  process.exit(2)
}
// sherpa-onnx-node and onnxruntime-node bundle different ONNX Runtime builds
// which cannot both load in one process. Load ORT first; the worker does the
// same by never importing the ASR package at all.
loadOrt(cacheRoot)
const { createSegmenter, SAMPLE_RATE } = await import('../engine/lib/asr.js')

const { samples } = readWav(wavPath)
const duration = samples.length / SAMPLE_RATE
console.log(`audio ${duration.toFixed(1)}s`)

/** Reuse the meeting's captions when given, otherwise segment with the production VAD. */
function loadCaptions() {
  if (meetingDir) {
    const file = `${meetingDir}/transcript.jsonl`
    const captions = readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line, index) => {
        const caption = JSON.parse(line)
        return { id: caption.id ?? captionId(index + 1), t0: caption.t0, t1: caption.t1 }
      })
    if (captions.length > 0) return captions
  }
  const segmenter = createSegmenter({ models })
  const captions = []
  for (let offset = 0; offset < samples.length; offset += SAMPLE_RATE) {
    for (const segment of segmenter.feed(samples.subarray(offset, Math.min(samples.length, offset + SAMPLE_RATE)))) {
      captions.push({ id: captionId(captions.length + 1), t0: segment.t0, t1: segment.t1 })
    }
  }
  for (const segment of segmenter.flush()) {
    captions.push({ id: captionId(captions.length + 1), t0: segment.t0, t1: segment.t1 })
  }
  return captions
}

const captions = loadCaptions()
console.log(`captions ${captions.length}`)
const expected = Number(expectedArg ?? 0)
const started = performance.now()
const result = await runPreciseDiarization({
  models,
  cacheRoot,
  wavPath,
  captions,
  requestedSpeakers: expected > 0 ? expected : 0,
  onProgress: (done, total) => {
    if (done === total) console.log(`progress ${done}/${total}`)
  },
})
const elapsed = (performance.now() - started) / 1000

console.log(`engine ${result.engine} metrics ${JSON.stringify(result.metrics)} in ${elapsed.toFixed(1)}s`)
console.log(`quality ${JSON.stringify(result.quality)}`)
console.log('groups', JSON.stringify(result.groups))
const counts = new Map()
for (const item of result.assignments) {
  const key = item.speaker ?? 'unknown'
  counts.set(key, (counts.get(key) ?? 0) + 1)
}
console.log(
  'caption counts',
  JSON.stringify([...counts.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0])))),
)
for (const item of result.assignments.slice(0, 12)) {
  console.log(`  ${item.id} speaker=${item.speaker ?? '-'} confidence=${item.confidence.toFixed(2)}`)
}
if (result.quality.lowConfidence) console.log('LOW CONFIDENCE: the engine would refuse to store this split')
// sherpa's recognizer and the ONNX Runtime keep native worker threads alive;
// this one-shot CLI has printed everything it needs, so end it explicitly.
process.exit(0)
