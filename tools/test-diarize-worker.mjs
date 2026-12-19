/**
 * Longer synthetic recording through the real diarization worker.
 *
 * Repeats the two-speaker sample four times (~116 s) so window aggregation and
 * clustering run over many chunks. While the worker is busy, the parent event
 * loop must keep ticking and progress messages must arrive.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { createDiarization } from '../engine/diarization.js'
import { ortInstalled } from '../engine/lib/ort-runtime.js'
import { readWav, WavWriter } from '../engine/lib/wav.js'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const models = resolve(process.cwd(), process.argv[2] ?? join(ROOT, 'models'))
const cacheRoot = process.env.DSH_MEETING_CACHE ?? ROOT
if (!ortInstalled(cacheRoot)) {
  console.log('diarization worker: skipped (no ONNX Runtime in this checkout)')
  process.exit(0)
}

const samplePath = join(ROOT, 'samples', 'test-two-speakers.wav')
const base = readWav(samplePath).samples
const baseSeconds = base.length / 16000
// The seven production-VAD boundaries of the bundled sample, relative to its
// start. Repeating the same audio keeps each caption well inside its original
// speaker turn while giving the worker hundreds of seconds to process.
const baseCaptions = [
  [0.134, 3.39],
  [4.198, 4.798],
  [5.574, 8.51],
  [9.318, 14.398],
  [15.174, 18.494],
  [20.006, 24.254],
  [25.062, 28.414],
]
const repeats = 4
const totalSeconds = baseSeconds * repeats
const captions = []
for (let repetition = 0; repetition < repeats; repetition++) {
  for (const [t0, t1] of baseCaptions) {
    captions.push({
      id: `s${String(captions.length + 1).padStart(4, '0')}`,
      t0: Number((t0 + repetition * baseSeconds).toFixed(3)),
      t1: Number((t1 + repetition * baseSeconds).toFixed(3)),
    })
  }
}

const sandbox = mkdtempSync(join(tmpdir(), 'dsh-diarize-worker-'))
const wavPath = join(sandbox, 'long.wav')
const writer = new WavWriter(wavPath)
for (let i = 0; i < repeats; i++) writer.write(base)
writer.close()

let worker
let timer
let timeout
try {
  let active = true
  let ticks = 0
  let maxLagMs = 0
  let lastTick = performance.now()
  let sawDoneProgress = false
  const stages = new Set()
  const clusteringProgress = []
  timer = setInterval(() => {
    const now = performance.now()
    maxLagMs = Math.max(maxLagMs, now - lastTick - 50)
    lastTick = now
    if (active) ticks += 1
  }, 50)

  const result = await new Promise((resolveResult, reject) => {
    timeout = setTimeout(() => reject(new Error('diarization worker timed out')), 240000)
    worker = new Worker(new URL('../engine/lib/diarize-worker.js', import.meta.url), {
      workerData: { models, cacheRoot, wavPath, captions, requestedSpeakers: 0, hostModules: '' },
    })
    worker.on('message', message => {
      if (message?.type === 'progress') {
        if (message.done === 1000 && message.total === 1000) sawDoneProgress = true
        stages.add(message.stage)
        if (message.stage === 'clustering') clusteringProgress.push(message.done)
        return
      }
      if (message?.type === 'done') {
        active = false
        resolveResult(message)
        return
      }
      if (message?.type === 'error') {
        active = false
        reject(new Error(message.message))
      }
    })
    worker.on('error', error => {
      active = false
      reject(error)
    })
    worker.on('exit', code => {
      if (code !== 0) {
        active = false
        reject(new Error(`diarization worker exited (${code}) without a result`))
      }
    })
  })

  assert(ticks > 0, `the engine event loop kept running (${ticks} ticks)`)
  assert.ok(sawDoneProgress, 'the worker reported final progress')
  for (const stage of ['segmentation', 'features', 'embedding', 'clustering', 'reconstruction', 'done']) {
    assert.ok(stages.has(stage), `the worker reported the ${stage} stage`)
  }
  assert.ok(
    clusteringProgress.some(done => done > 940 && done < 970),
    'AHC reports progress before the clustering range ends',
  )
  assert.ok(result.metrics.audioDurationSec >= totalSeconds - 0.2, 'the longer track was processed end to end')
  assert.ok(result.metrics.processingMs > 0)
  assert.equal(result.quality.units, captions.length)
  assert.equal(result.quality.assigned, captions.length, 'repeated known turns all align')
  assert.equal(result.quality.speakers, 2, 'the repeated two-speaker audio still resolves to two speakers')
  assert.equal(result.quality.lowConfidence, false)
  console.log(
    `diarization worker: ${result.metrics.audioDurationSec.toFixed(1)}s audio, ` +
      `RTF ${result.metrics.rtf}, ${result.quality.speakers} speakers, ` +
      `${ticks} responsive ticks (worst lag ${Math.round(maxLagMs)}ms)`,
  )

  // A worker that stops reporting progress must not leave the Promise pending.
  const guards = createDiarization({
    root: ROOT,
    models,
    cacheRoot,
    state: { status: 'idle', dir: null, captions: [] },
    settings: {},
    broadcast() {},
  })
  const savedIdle = process.env.DSH_MEETING_DIARIZE_IDLE_TIMEOUT_MS
  try {
    process.env.DSH_MEETING_DIARIZE_IDLE_TIMEOUT_MS = '5'
    await assert.rejects(
      guards.runWorker(sandbox, captions, { wavPath, requestedSpeakers: 0 }),
      /diarization-timeout/,
      'an idle worker times out',
    )
  } finally {
    if (savedIdle === undefined) delete process.env.DSH_MEETING_DIARIZE_IDLE_TIMEOUT_MS
    else process.env.DSH_MEETING_DIARIZE_IDLE_TIMEOUT_MS = savedIdle
  }

  const cancelled = guards.runWorker(sandbox, captions, { wavPath, requestedSpeakers: 0 }, () => {
    assert.equal(guards.cancel(), true, 'the running worker can be cancelled')
  })
  await assert.rejects(cancelled, /diarization-cancelled/, 'cancelling rejects the worker pass')
  assert.equal(guards.cancel(), false, 'cancelling again is a no-op')
  console.log('diarization worker guards: idle timeout and cancellation reject cleanly')
} finally {
  clearInterval(timer)
  clearTimeout(timeout)
  if (worker) await worker.terminate().catch(() => {})
  rmSync(sandbox, { recursive: true, force: true })
}
