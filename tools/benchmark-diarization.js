/**
 * Longer-run benchmark for the accuracy-first diarizer.
 *
 *   node tools/benchmark-diarization.js [wav] [minutes] [models]
 *
 * Repeats a real two-speaker recording until it reaches the requested length,
 * aligns caption-shaped windows on the original VAD boundaries, and prints the
 * pipeline metrics plus sampled RSS. Manual only: it is not part of the test
 * runner and intentionally has no pass/fail threshold.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { diarizationAvailable } from '../engine/lib/diarize-model.js'
import { runPreciseDiarization } from '../engine/lib/diarize-precise.js'
import { loadOrt } from '../engine/lib/ort-runtime.js'
import { readWav, WavWriter } from '../engine/lib/wav.js'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const source = resolve(process.argv[2] ?? join(ROOT, 'samples', 'test-two-speakers.wav'))
const minutes = Math.max(0.5, Number(process.argv[3]) || 10)
const models = resolve(process.argv[4] ?? join(ROOT, 'models'))
const cacheRoot = process.env.DSH_MEETING_CACHE ?? ROOT
if (!diarizationAvailable(models)) {
  console.error('community-1 models missing under', models)
  process.exit(2)
}
loadOrt(cacheRoot)

const { samples, sampleRate } = readWav(source)
const baseSeconds = samples.length / sampleRate
const repeats = Math.max(1, Math.ceil((minutes * 60) / baseSeconds))
const totalSeconds = baseSeconds * repeats
const baseCaptions = [
  [0.134, 3.39],
  [4.198, 4.798],
  [5.574, 8.51],
  [9.318, 14.398],
  [15.174, 18.494],
  [20.006, 24.254],
  [25.062, 28.414],
]
const captions = []
// Real recordings have arbitrary VAD boundaries; scaling the sample's boundaries
// with its duration keeps the same timing pattern for this performance run.
const ratio = baseSeconds / 29.1
for (let run = 0; run < repeats; run++) {
  for (const [t0, t1] of baseCaptions) {
    captions.push({
      id: `s${String(captions.length + 1).padStart(4, '0')}`,
      t0: Number((t0 * ratio + run * baseSeconds).toFixed(3)),
      t1: Number((t1 * ratio + run * baseSeconds).toFixed(3)),
    })
  }
}

const sandbox = mkdtempSync(join(tmpdir(), 'dsh-diarization-benchmark-'))
const wavPath = join(sandbox, 'long.wav')
const writer = new WavWriter(wavPath)
for (let i = 0; i < repeats; i++) writer.write(samples)
writer.close()

let peakRss = 0
const baselineRss = process.memoryUsage().rss
const memoryTimer = setInterval(() => {
  peakRss = Math.max(peakRss, process.memoryUsage().rss)
}, 100)
const started = performance.now()
try {
  const result = await runPreciseDiarization({ models, cacheRoot, wavPath, captions })
  peakRss = Math.max(peakRss, process.memoryUsage().rss)
  const wallSeconds = (performance.now() - started) / 1000
  console.log(
    JSON.stringify(
      {
        source,
        minutes: Number((totalSeconds / 60).toFixed(1)),
        repetitions: repeats,
        rtf: result.metrics.rtf,
        wallSeconds: Number(wallSeconds.toFixed(1)),
        speakers: result.quality.speakers,
        frameSpeakers: result.metrics.numSpeakers,
        turns: result.metrics.turns,
        coverage: result.quality.coverage,
        ambiguous: result.quality.ambiguous,
        baselineRssMb: Number((baselineRss / 1048576).toFixed(0)),
        peakRssMb: Number((peakRss / 1048576).toFixed(0)),
      },
      null,
      2,
    ),
  )
} finally {
  clearInterval(memoryTimer)
  rmSync(sandbox, { recursive: true, force: true })
}
process.exit(0)
