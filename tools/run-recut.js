/**
 * Re-cut one meeting and write it out as a new one, without touching the source.
 *
 * Usage: node tools/run-recut.js <meeting-dir> <models> [out-id]
 *
 * Writes <meetings-root>/<out-id> with its own transcript, a copy of the audio
 * and a meta.json pointing back at the source.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync, linkSync } from 'node:fs'
import { join, basename, dirname } from 'node:path'
import { readWav } from '../engine/lib/wav.js'
import { loadPackage } from '../engine/lib/deps.js'
import {
  speechRegions,
  findChangePoints,
  buildSegments,
  transcribeSegments,
  RECUT_DEFAULTS,
} from '../engine/lib/recut.js'

// onnxruntime has to be loaded before sherpa: whichever of the two bundles its
// ONNX Runtime first wins, and the other fails to bind in the same process.
loadPackage('onnxruntime-node')

const [, , meetingDir, models = 'models', outArg] = process.argv
if (!meetingDir) {
  console.error('usage: run-recut.js <meeting-dir> <models> [out-id]')
  process.exit(2)
}
const meetingId = basename(meetingDir)
// The meeting id has to be a timestamp: that is the only shape the engine lists
// and resolves, so provenance goes in meta.json instead of the name.
const pad = value => String(value).padStart(2, '0')
const stamp = new Date()
const outId =
  outArg ??
  `${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}`
const outDir = join(dirname(meetingDir), outId)
if (resolve(outDir) === resolve(meetingDir)) {
  console.error('refusing to write over the source meeting')
  process.exit(2)
}

const { samples } = readWav(join(meetingDir, 'audio.wav'))
const source = readFileSync(join(meetingDir, 'transcript.jsonl'), 'utf8')
  .trim()
  .split('\n')
  .filter(Boolean)
  .map(parseSafe)
  .filter(Boolean)
console.log(`${meetingId}: ${(samples.length / 16000 / 60).toFixed(0)} min, ${source.length} lines`)

const started = Date.now()
const regions = speechRegions(models, samples)
console.log(`  speech regions: ${regions.length}`)

process.stderr.write('  scanning change points ')
const points = await findChangePoints({
  models,
  samples,
  onProgress: fraction => {
    if (fraction === 1 || Math.round(fraction * 100) % 20 === 0) process.stderr.write('.')
  },
})
process.stderr.write(` ${points.length} found\n`)

const segments = buildSegments(regions, points)
console.log(
  `  segments after merge: ${segments.length} (from ${regions.length} regions, ${points.length} change points)`,
)

process.stderr.write('  re-transcribing ')
const captions = transcribeSegments({
  models,
  samples,
  segments,
  onProgress: fraction => {
    if (Math.round(fraction * 100) % 20 === 0) process.stderr.write('.')
  },
})
process.stderr.write(' done\n')

mkdirSync(outDir, { recursive: true })
writeFileSync(join(outDir, 'transcript.jsonl'), captions.map(c => JSON.stringify(c)).join('\n') + '\n')
const audioTarget = join(outDir, 'audio.wav')
if (!existsSync(audioTarget)) {
  try {
    linkSync(join(meetingDir, 'audio.wav'), audioTarget)
  } catch {
    copyFileSync(join(meetingDir, 'audio.wav'), audioTarget)
  }
}
writeFileSync(
  join(outDir, 'meta.json'),
  JSON.stringify(
    {
      startedAt: new Date().toISOString(),
      captions: captions.length,
      note: `Re-cut of ${meetingId} with fresh segmentation and recognition.`,
      recutOf: meetingId,
      defaults: RECUT_DEFAULTS,
    },
    null,
    2,
  ) + '\n',
)

const elapsed = (Date.now() - started) / 1000
console.log(`  written to ${outDir} in ${elapsed.toFixed(0)}s`)

// How did the segmentation actually change?
const sourceDuration = source.reduce((sum, c) => sum + Math.max(0, c.t1 - c.t0), 0)
const recutDuration = captions.reduce((sum, c) => sum + Math.max(0, c.t1 - c.t0), 0)
const longer = captions.filter(c => c.t1 - c.t0 >= 9).length
const shorter = captions.filter(c => c.t1 - c.t0 < 1).length
console.log(
  `  lines ${source.length} -> ${captions.length}, >=9 s ${source.filter(c => c.t1 - c.t0 >= 9).length} -> ${longer}, <1 s ${source.filter(c => c.t1 - c.t0 < 1).length} -> ${shorter}`,
)
console.log(`  speech seconds ${sourceDuration.toFixed(0)} -> ${recutDuration.toFixed(0)}`)

function parseSafe(line) {
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}
function resolve(path) {
  return path.replace(/[\\/]+$/, '').toLowerCase()
}
