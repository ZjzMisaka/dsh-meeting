/**
 * Score the raw pyannote powerset against every human-labelled benchmark.
 *
 * sherpa's wrapper clusters first and hides the per-frame decision. Reading the
 * model directly gives, for each 10 s window, which of up to three local voices
 * is active per frame — overlap included. For "does this caption hold two
 * people" the absolute frame time does not matter; what matters is the temporal
 * shape of the speech in a window covering the caption.
 *
 * Two rules are compared:
 *   share    — the second voice's share of all voice-time in the window
 *   handover — the longest clean A-then-B switch, i.e. a turn change rather than
 *              the rapid alternation produced by over-segmentation
 *
 * Fixtures live in tools/benchmarks/split-judgements*.json; each names its
 * meeting and the time offset its stored captions need.
 *
 * Usage: node tools/score-powerset.js <meetings-root> <seg-model>
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { readWav } from '../engine/lib/wav.js'

const require = createRequire(import.meta.url)
const ort = require('onnxruntime-node')

const [, , meetingsRoot = 'meetings', segModel] = process.argv
if (!segModel) {
  console.error('usage: score-powerset.js <meetings-root[,root2]> <seg-model.onnx>')
  process.exit(2)
}
// Meetings can live in more than one store (current and archived); the first
// root that actually holds a fixture's audio wins.
const roots = meetingsRoot.split(',').map(value => value.trim()).filter(Boolean)
const findAudio = meeting => {
  for (const root of roots) {
    const path = join(root, meeting, 'audio.wav')
    if (existsSync(path)) return path
  }
  return null
}
const RATE = 16000
const WINDOW = 10 * RATE
const FRAME_SECONDS = 10 / 589 // calibrated: 589 frames cover the 10 s window
const ACTIVE = [[], [0], [1], [2], [0, 1], [0, 2], [1, 2]]

const fixtures = readdirSync('tools/benchmarks')
  .filter(name => /^split-judgements.*\.json$/.test(name))
  .map(name => JSON.parse(readFileSync(join('tools/benchmarks', name), 'utf8')))

const session = await ort.InferenceSession.create(segModel, { intraOpNumThreads: 4 })
const inputName = session.inputNames[0]
const outputName = session.outputNames[0]

async function voicesIn(samples, startSample, from, to) {
  const buffer = new Float32Array(WINDOW)
  const available = Math.max(0, Math.min(WINDOW, samples.length - startSample))
  if (available > 0) buffer.set(samples.subarray(startSample, startSample + available))
  const result = await session.run({ [inputName]: new ort.Tensor('float32', buffer, [1, 1, WINDOW]) })
  const out = result[outputName]
  const frames = out.dims[out.dims.length - 2]
  const classes = out.dims[out.dims.length - 1]
  const counts = [0, 0, 0]
  const sequence = []
  const frameTimes = []
  for (let f = 0; f < frames; f++) {
    let best = 0
    let bestScore = -Infinity
    for (let c = 0; c < classes; c++) {
      const value = out.data[f * classes + c]
      if (value > bestScore) { bestScore = value; best = c }
    }
    const active = ACTIVE[best] ?? []
    if (active.length === 0) continue
    for (const voice of active) counts[voice] += 1
    sequence.push(active.length === 1 ? active[0] : 3)
    // 589 frames over the 10 s window, calibrated against a known boundary.
    frameTimes.push(startSample / RATE + f * FRAME_SECONDS)
  }
  if (sequence.length === 0) return { speech: 0, share: 0, counts, handover: 0 }

  const runs = []
  for (let i = 0; i < sequence.length; i++) {
    const value = sequence[i]
    if (runs.length === 0 || runs[runs.length - 1].voice !== value) runs.push({ voice: value, length: 1, start: i })
    else runs[runs.length - 1].length += 1
  }
  let handover = 0
  for (let i = 1; i < runs.length; i++) {
    const a = runs[i - 1]
    const b = runs[i]
    if (a.voice === 3 || b.voice === 3 || a.voice === b.voice) continue
    // The boundary has to fall inside the caption: a change in the neighbouring
    // caption is not evidence about this one, and counting it inflated recall.
    const at = frameTimes[b.start]
    if (at < from || at > to) continue
    handover = Math.max(handover, Math.min(a.length, b.length))
  }
  const total = counts.reduce((sum, n) => sum + n, 0) || 1
  const sorted = [...counts].sort((x, y) => y - x)
  return { speech: sequence.length, share: sorted[1] / total, counts, handover }
}

function windowsFor(samples, t0, t1, offset) {
  const from = Math.max(0, t0 - offset)
  const to = Math.max(from + 0.5, t1 - offset)
  const ten = WINDOW / RATE
  const limit = Math.max(0, samples.length / RATE - ten)
  const clamp = value => Math.max(0, Math.min(limit, value))
  const starts = [from - 4, from - 2, from, (from + to) / 2 - ten / 2, to - ten]
  return [...new Set(starts.map(value => Number(clamp(value).toFixed(2))))]
}

const rows = []
let usedFixtures = 0
for (const fixture of fixtures) {
  const wavPath = findAudio(fixture.meeting)
  if (!wavPath) {
    console.log(`skipping ${fixture.meeting}: audio not in any store`)
    continue
  }
  usedFixtures += 1
  const { samples } = readWav(wavPath)
  for (const caption of fixture.captions) {
    const offset = fixture.offset ?? 0
    const from = Math.max(0, caption.t0 - offset)
    const to = Math.max(from + 0.5, caption.t1 - offset)
    // Start from null so a caption whose windows all look like one voice still
    // reports that window's real counts instead of an untouched initialiser.
    let best = null
    for (const start of windowsFor(samples, caption.t0, caption.t1, offset)) {
      const found = await voicesIn(samples, Math.round(start * RATE), from, to)
      if (!best || found.handover > best.handover || (found.handover === best.handover && found.share > best.share)) best = found
    }
    rows.push({ meeting: fixture.meeting, id: caption.id, seconds: caption.seconds, truth: caption.mixed, ...best })
    if (rows.length % 10 === 0) process.stderr.write(`  scored ${rows.length}\n`)
  }
}

console.log(`${fixtures.length} meetings, ${rows.length} captions, ${rows.filter(r => r.truth).length} mixed\n`)
for (const row of rows) {
  const flag = row.truth === (row.handover >= 45) ? ' ' : 'X'
  console.log(`${flag} ${row.meeting.slice(-6)} ${row.id}  ${row.truth ? 'mixed ' : 'single'}  share ${(row.share * 100).toFixed(0).padStart(4)}%  handover ${(row.handover * FRAME_SECONDS).toFixed(1).padStart(4)}s  ${row.counts.join('/')}`)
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
  console.log(`  ${label.padEnd(34)} TP ${tp} FP ${fp} FN ${fn} TN ${tn}   precision ${(precision * 100).toFixed(0)}%  recall ${(recall * 100).toFixed(0)}%`)
}

console.log('\nshare only:')
for (const threshold of [0.3, 0.4, 0.5]) evaluate(`share >= ${threshold}`, row => row.share >= threshold)
console.log('\nsustained handover:')
for (const seconds of [0.5, 1.0, 1.5, 2.0]) {
  evaluate(`handover >= ${seconds}s`, row => row.handover * FRAME_SECONDS >= seconds)
}
console.log('\nhandover plus a second-voice share:')
for (const seconds of [1.0, 1.5]) {
  evaluate(`handover >= ${seconds}s and share >= 0.2`, row => row.handover * FRAME_SECONDS >= seconds && row.share >= 0.2)
}

// Where do the mistakes live? A rule that is accurate on long captions but
// noisy on short ones can still be useful if it only nominates the long ones.
const bands = [[0, 3, '0-3s'], [3, 6, '3-6s'], [6, 9, '6-9s'], [9, 12, '9-12s'], [12, 1e9, '12s+']]
console.log('\nper duration band, at handover >= 1s:')
for (const [lo, hi, label] of bands) {
  const list = rows.filter(row => row.seconds >= lo && row.seconds < hi)
  if (!list.length) continue
  let tp = 0; let fp = 0; let fn = 0; let tn = 0
  for (const row of list) {
    const fired = row.handover * FRAME_SECONDS >= 1
    if (row.truth && fired) tp += 1
    else if (row.truth) fn += 1
    else if (fired) fp += 1
    else tn += 1
  }
  const precision = tp / Math.max(1, tp + fp)
  const recall = tp / Math.max(1, tp + fn)
  console.log(`  ${label.padEnd(7)} n ${String(list.length).padStart(3)}  mixed ${String(list.filter(r => r.truth).length).padStart(2)}   precision ${(precision * 100).toFixed(0).padStart(3)}%  recall ${(recall * 100).toFixed(0).padStart(3)}%`)
}
