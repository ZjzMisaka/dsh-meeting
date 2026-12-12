/** Offline check: diarize a WAV (optionally using a meeting's own captions) and print the result. */
import { readFileSync } from 'node:fs'
import { readWav } from '../engine/lib/wav.js'
import { diarizationAvailable } from '../engine/lib/diarize.js'
import { runDiarization } from '../engine/lib/diarize-core.js'
import { createSegmenter, SAMPLE_RATE } from '../engine/lib/asr.js'

const [, , wavPath, models, meetingDir, expectedArg] = process.argv
if (!wavPath || !models) {
  console.error('usage: node test-diarize.js <wav> <models-dir> [meeting-dir] [expected-speakers]')
  process.exit(2)
}
if (!diarizationAvailable(models)) {
  console.error('diarization models missing under', models)
  process.exit(2)
}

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
        return { id: caption.id ?? `s${String(index + 1).padStart(4, '0')}`, t0: caption.t0, t1: caption.t1 }
      })
    if (captions.length > 0) return captions
  }
  const segmenter = createSegmenter({ models })
  const captions = []
  for (let offset = 0; offset < samples.length; offset += SAMPLE_RATE) {
    for (const segment of segmenter.feed(samples.subarray(offset, Math.min(samples.length, offset + SAMPLE_RATE)))) {
      captions.push({ id: `s${String(captions.length + 1).padStart(4, '0')}`, t0: segment.t0, t1: segment.t1 })
    }
  }
  for (const segment of segmenter.flush()) {
    captions.push({ id: `s${String(captions.length + 1).padStart(4, '0')}`, t0: segment.t0, t1: segment.t1 })
  }
  return captions
}

const captions = loadCaptions()
console.log(`captions ${captions.length}`)
const expected = Number(expectedArg ?? 0)
const started = performance.now()
const result = runDiarization({
  models,
  wavPath,
  captions,
  forceSpeakers: expected > 0 ? expected : 0,
  onProgress: (done, total) => {
    if (done === total) console.log(`embedded ${done}/${total}`)
  },
})
const elapsed = (performance.now() - started) / 1000

console.log(`quality ${JSON.stringify(result.quality)} in ${elapsed.toFixed(1)}s`)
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
