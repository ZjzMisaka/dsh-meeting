/**
 * Re-cut one meeting into its `<meeting>/recut` child, without touching the
 * original's transcript or the recording.
 *
 * Usage: node tools/run-recut.js <meeting-dir> <models>
 *
 * Writes <meeting-dir>/recut/ with its own transcript and meta.json pointing
 * back at the original; the recording is reused from the parent directory.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join, basename, resolve } from 'node:path'
import { readWav } from '../engine/lib/wav.js'
import { loadOrt } from '../engine/lib/ort-runtime.js'
import {
  speechRegions,
  findChangePoints,
  buildSegments,
  transcribeSegments,
  RECUT_DEFAULTS,
} from '../engine/lib/recut.js'

const [, , meetingDir, models = 'models'] = process.argv
if (!meetingDir) {
  console.error('usage: run-recut.js <meeting-dir> <models>')
  process.exit(2)
}

// onnxruntime has to be loaded before sherpa: whichever of the two bundles its
// ONNX Runtime first wins, and the other fails to bind in the same process.
// ORT lives in the cache root; `dirname(models)` keeps the old standalone layout working.
const cacheRoot = process.env.DSH_MEETING_CACHE || dirname(resolve(models))
loadOrt(cacheRoot)

const meetingId = basename(meetingDir)
const outDir = join(meetingDir, 'recut')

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
  cacheRoot,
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
const captions = await transcribeSegments({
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
