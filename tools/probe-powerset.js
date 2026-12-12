/**
 * Read pyannote's raw powerset through onnxruntime, instead of using the
 * clustered result sherpa hands back.
 *
 * OfflineSpeakerDiarization returns finished segments; the trained per-frame
 * decision — which of up to three local voices is active, overlap included — is
 * the signal a split decision actually needs. This probe opens the same ONNX
 * file directly and prints that signal, so we can see whether it separates a
 * caption that really holds two speakers from one that does not.
 *
 * Everything here is exploratory: offsets and class order are printed rather
 * than assumed, so the numbers can be checked against the audio.
 *
 * Usage: node tools/probe-powerset.js <meeting-dir> <seg-model> <startSeconds> <endSeconds>
 */
import { join } from 'node:path'
import { readWav } from '../engine/lib/wav.js'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ort = require('onnxruntime-node')

const [, , meetingDir, segModel, startArg, endArg] = process.argv
if (!segModel || startArg === undefined || endArg === undefined) {
  console.error('usage: probe-powerset.js <meeting-dir> <seg-model.onnx> <start> <end>')
  process.exit(2)
}
const RATE = 16000
const WINDOW = 10 * RATE
const { samples } = readWav(join(meetingDir, 'audio.wav'))

const session = await ort.InferenceSession.create(segModel, { intraOpNumThreads: 4 })
console.log('inputs ', session.inputNames.join(', '))
console.log('outputs', session.outputNames.join(', '))
for (const name of session.inputNames) console.log('  in ', name, JSON.stringify(session.inputMetadata?.[name]?.dims ?? 'n/a'), session.inputMetadata?.[name]?.type ?? '')
for (const name of session.outputNames) console.log('  out', name, JSON.stringify(session.outputMetadata?.[name]?.dims ?? 'n/a'), session.outputMetadata?.[name]?.type ?? '')

/** Run one 10 s window starting at `from` samples; returns per-frame class ids. */
async function runWindow(from) {
  const buffer = new Float32Array(WINDOW)
  const available = Math.max(0, Math.min(WINDOW, samples.length - from))
  if (available > 0) buffer.set(samples.subarray(from, from + available))
  const tensor = new ort.Tensor('float32', buffer, [1, 1, WINDOW])
  const result = await session.run({ [session.inputNames[0]]: tensor })
  const out = result[session.outputNames[0]]
  const dims = out.dims
  const data = out.data
  const frames = dims[dims.length - 2]
  const classes = dims[dims.length - 1]
  const ids = new Int32Array(frames)
  for (let f = 0; f < frames; f++) {
    let best = 0
    let bestScore = -Infinity
    for (let c = 0; c < classes; c++) {
      const value = data[f * classes + c]
      if (value > bestScore) { bestScore = value; best = c }
    }
    ids[f] = best
  }
  return { ids, frames, classes }
}

const start = Number(startArg)
const end = Number(endArg)
const probe = await runWindow(Math.round(start * RATE))
console.log(`\nframes ${probe.frames}, classes ${probe.classes} for a ${(WINDOW / RATE).toFixed(0)} s window`)

const names = ['.', 'A', 'B', 'C', 'AB', 'AC', 'BC']
const counts = new Array(probe.classes).fill(0)
for (const id of probe.ids) counts[id] += 1
console.log('class histogram:', counts.map((n, i) => `${i}:${names[i]}=${n}`).join('  '))

// Print the timeline at 0.1 s per character, showing the frame index too, so the
// mapping from frames to seconds can be read off the audio rather than assumed.
const step = 10
let line = ''
for (let f = 0; f < probe.frames; f += step) {
  const name = names[probe.ids[f]] ?? '?'
  line += name.length === 1 ? name : name[0]
}
console.log(`\ntimeline over ${start.toFixed(2)}s.. (1 char = ${(step * 0.01).toFixed(2)} s of frames):`)
for (let i = 0; i < line.length; i += 100) console.log('  ' + line.slice(i, i + 100))
