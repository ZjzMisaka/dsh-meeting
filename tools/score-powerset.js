/**
 * Score the raw pyannote powerset against the human benchmark.
 *
 * sherpa's wrapper clusters first and hides the per-frame decision. Reading the
 * model directly gives, for every 10 s window, which of up to three local voices
 * is active per frame — overlap included. For "does this caption hold two
 * people" the absolute frame time does not matter: what matters is how the
 * speech inside a window covering the caption splits between voices.
 *
 * The window is placed to cover the caption (centred when short, first and last
 * 10 s when long) and the worst split over those windows is kept.
 *
 * Usage: node tools/score-powerset.js <meeting-dir> <seg-model>
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { readWav } from '../engine/lib/wav.js'

const require = createRequire(import.meta.url)
const ort = require('onnxruntime-node')

const [, , meetingDir, segModel] = process.argv
if (!segModel) {
  console.error('usage: score-powerset.js <meeting-dir> <seg-model.onnx>')
  process.exit(2)
}
const RATE = 16000
const WINDOW = 10 * RATE
const OFFSET = 0.55 // this recording predates the timeline fix
const fixture = JSON.parse(readFileSync('tools/benchmarks/split-judgements.json', 'utf8'))
const { samples } = readWav(join(meetingDir, 'audio.wav'))

const session = await ort.InferenceSession.create(segModel, { intraOpNumThreads: 4 })
const inputName = session.inputNames[0]
const outputName = session.outputNames[0]

/** Which local voices are active in each frame, from the powerset argmax. */
const ACTIVE = [[], [0], [1], [2], [0, 1], [0, 2], [1, 2]]

async function voicesIn(startSample) {
  const buffer = new Float32Array(WINDOW)
  const available = Math.max(0, Math.min(WINDOW, samples.length - startSample))
  if (available > 0) buffer.set(samples.subarray(startSample, startSample + available))
  const result = await session.run({ [inputName]: new ort.Tensor('float32', buffer, [1, 1, WINDOW]) })
  const out = result[outputName]
  const frames = out.dims[out.dims.length - 2]
  const classes = out.dims[out.dims.length - 1]
  const counts = [0, 0, 0]
  let speech = 0
  const sequence = []
  for (let f = 0; f < frames; f++) {
    let best = 0
    let bestScore = -Infinity
    for (let c = 0; c < classes; c++) {
      const value = out.data[f * classes + c]
      if (value > bestScore) { bestScore = value; best = c }
    }
    const active = ACTIVE[best] ?? []
    if (active.length === 0) continue
    speech += 1
    for (const voice of active) counts[voice] += 1
    sequence.push(active.length === 1 ? active[0] : 3) // 3 marks overlap
  }
  if (speech === 0) return { speech: 0, share: 0, counts, runs: 0, handover: 0 }

  // A turn change is one sustained handover; over-segmentation is rapid
  // alternation. Runs say which one we are looking at.
  const runs = []
  for (const value of sequence) {
    if (runs.length === 0 || runs[runs.length - 1].voice !== value) runs.push({ voice: value, length: 1 })
    else runs[runs.length - 1].length += 1
  }
  let handover = 0
  for (let i = 1; i < runs.length; i++) {
    const a = runs[i - 1]
    const b = runs[i]
    if (a.voice === 3 || b.voice === 3 || a.voice === b.voice) continue
    handover = Math.max(handover, Math.min(a.length, b.length))
  }

  const total = counts.reduce((sum, n) => sum + n, 0) || 1
  const sorted = [...counts].sort((x, y) => y - x)
  return { speech, share: sorted[1] / total, counts, runs: runs.length, handover }
}

function windowsFor(caption) {
  const t0 = Math.max(0, caption.t0 - OFFSET)
  const t1 = Math.max(t0 + 0.5, caption.t1 - OFFSET)
  const ten = WINDOW / RATE
  const limit = samples.length / RATE - ten
  const clamp = value => Math.max(0, Math.min(limit, value))
  // The model's usable frames start a couple of seconds into a window, so a
  // change close to the caption's start disappears if the window starts there.
  // Offer several offsets and keep the clearest handover of the set.
  const starts = [t0 - 4, t0 - 2, t0, (t0 + t1) / 2 - ten / 2, t1 - ten]
  return [...new Set(starts.map(value => Number(clamp(value).toFixed(2))))]
}

const rows = []
for (const caption of fixture.captions) {
  let best = { share: 0, counts: [0, 0, 0], speech: 0, runs: 0, handover: 0 }
  for (const start of windowsFor(caption)) {
    const found = await voicesIn(Math.round(start * RATE))
    // Keep the window that looks most like a real turn change, not merely the
    // one with the most second-voice time.
    if (found.handover > best.handover || (found.handover === best.handover && found.share > best.share)) best = found
  }
  rows.push({ id: caption.id, truth: caption.mixed, seconds: caption.seconds, ...best })
}

console.log('caption   truth   2nd share  runs  longest handover   voices A/B/C')
for (const row of rows) {
  console.log(`${row.id}  ${row.truth ? 'mixed ' : 'single'}  ${(row.share * 100).toFixed(0).padStart(4)}%  ${String(row.runs).padStart(4)}  ${String(row.handover).padStart(4)} frames (${(row.handover * 0.017).toFixed(1)}s)   ${row.counts.join('/')}`)
}

const evaluate = (label, rule) => {
  let tp = 0; let fp = 0; let fn = 0; let tn = 0
  for (const row of rows) {
    const fired = rule(row)
    if (row.truth && fired) tp += 1
    else if (row.truth) fn += 1
    else if (fired) fp += 1
    else tn += 1
  }
  const precision = tp / Math.max(1, tp + fp)
  const recall = tp / Math.max(1, tp + fn)
  console.log(`  ${label}  TP ${tp} FP ${fp} FN ${fn} TN ${tn}   precision ${(precision * 100).toFixed(0)}%  recall ${(recall * 100).toFixed(0)}%`)
}

console.log('\nsecond-voice share alone:')
for (const threshold of [0.25, 0.3, 0.35, 0.4]) evaluate(`share >= ${threshold}`, row => row.share >= threshold)

console.log('\na sustained handover instead of a share:')
for (const frames of [30, 45, 60, 90]) {
  for (const share of [0.2, 0.25]) {
    evaluate(`handover >= ${(frames * 0.017).toFixed(1)}s and share >= ${share}`,
      row => row.handover >= frames && row.share >= share)
  }
}
