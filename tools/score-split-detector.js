/**
 * Score a "does this caption hold two voices" detector against the human labels.
 *
 * The benchmark is tools/benchmarks/split-judgements.json: captions a person
 * listened to and marked as mixed or not. Two positives is few, so read this as
 * a false-positive measurement with a wide interval on recall — not an accuracy
 * figure.
 *
 * Detector under test: pyannote segmentation around the caption, clustered
 * automatically, counting a second voice when it holds at least 10% of the span
 * and at least 0.5 s. That is the best configuration of the shipped component
 * found so far, so it is the number any new model has to beat.
 *
 * Usage: node tools/score-split-detector.js <meeting-dir> <models> <seg-model> <offset> [threshold]
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readWav } from '../engine/lib/wav.js'
import { loadPackage } from '../engine/lib/deps.js'

const [, , meetingDir, models = 'models', segModel, offsetArg = '0.55', thresholdArg = '0.5'] = process.argv
if (!segModel) {
  console.error('usage: score-split-detector.js <meeting-dir> <models> <seg-model.onnx> <offset> [threshold]')
  process.exit(2)
}
const RATE = 16000
const OFFSET = Number(offsetArg)
const THRESHOLD = Number(thresholdArg)
const CONTEXT = 6

const fixture = JSON.parse(readFileSync('tools/benchmarks/split-judgements.json', 'utf8'))
const { samples } = readWav(join(meetingDir, 'audio.wav'))
const duration = samples.length / RATE

const sherpa = loadPackage('sherpa-onnx-node')
const sd = new sherpa.OfflineSpeakerDiarization({
  segmentation: { pyannote: { model: segModel } },
  embedding: { model: join(models, 'diarization/3dspeaker_campplus.onnx'), numThreads: 4, debug: 0, provider: 'cpu' },
  clustering: { numClusters: -1, threshold: THRESHOLD },
})

/** Best guess at "this caption holds a second voice". */
function detect(t0, t1) {
  const from = Math.max(0, t0 - CONTEXT)
  const to = Math.min(duration, t1 + CONTEXT)
  const segments = sd.process(samples.subarray(Math.round(from * RATE), Math.round(to * RATE)))
    .map(s => ({ start: s.start + from, end: s.end + from, speaker: s.speaker }))
  const span = new Map()
  for (const segment of segments) {
    const a = Math.max(t0, segment.start)
    const b = Math.min(t1, segment.end)
    if (b - a <= 0.05) continue
    span.set(segment.speaker, (span.get(segment.speaker) ?? 0) + (b - a))
  }
  const inside = [...span.entries()].sort((x, y) => y[1] - x[1])
  const total = inside.reduce((sum, [, seconds]) => sum + seconds, 0) || 1
  const minority = inside.length > 1 ? inside[inside.length - 1][1] : 0
  return {
    fired: inside.length > 1 && minority / total >= 0.1 && minority >= 0.5,
    voices: inside.length,
    share: inside.length > 1 ? minority / total : 0,
  }
}

let tp = 0
let fp = 0
let fn = 0
let tn = 0
const rows = []
for (const caption of fixture.captions) {
  const t0 = Math.max(0, caption.t0 - OFFSET)
  const t1 = Math.min(duration, caption.t1 - OFFSET)
  const found = detect(t0, t1)
  const truth = caption.mixed
  if (truth && found.fired) tp += 1
  else if (!truth && found.fired) fp += 1
  else if (truth) fn += 1
  else tn += 1
  rows.push({ id: caption.id, truth, fired: found.fired, voices: found.voices, share: found.share })
}

console.log(`detector: pyannote auto clustering, threshold ${THRESHOLD}, minority >= 10% and >= 0.5 s`)
console.log(`benchmark: ${fixture.captions.length} captions, ${fixture.counts.mixed} mixed\n`)
for (const row of rows) {
  const mark = row.truth === row.fired ? '  ' : 'X '
  console.log(`${mark}${row.id}  truth=${row.truth ? 'mixed' : 'single'}  fired=${row.fired ? 'mixed' : 'single'}  voices=${row.voices}  minority=${(row.share * 100).toFixed(0)}%`)
}
console.log(`\nTP ${tp}  FP ${fp}  FN ${fn}  TN ${tn}`)
console.log(`precision ${(tp / Math.max(1, tp + fp) * 100).toFixed(0)}%  recall ${(tp / Math.max(1, tp + fn) * 100).toFixed(0)}%`)
console.log('(two positives only: treat recall as indicative, precision as the real signal)')
