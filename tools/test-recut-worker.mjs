/**
 * A re-cut runs its VAD and recognition on a worker, so the engine's event loop
 * keeps ticking while the job is in progress.
 *
 * This uses a silent recording: the job is expected to fail with "no captions",
 * but it still runs the whole VAD pass and recogniser setup. Before the worker
 * split that pass blocked `/state` for its entire duration.
 *
 *   node tools/test-recut-worker.mjs [models]
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'
import { createRecut } from '../engine/recut-job.js'
import { ortInstalled } from '../engine/lib/ort-runtime.js'
import { WavWriter } from '../engine/lib/wav.js'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const models = resolve(process.cwd(), process.argv[2] ?? join(ROOT, 'models'))
const sandbox = mkdtempSync(join(tmpdir(), 'dsh-recut-worker-'))
const root = join(sandbox, 'meetings')
const id = '20260101-000000'
const dir = join(root, id)
mkdirSync(dir, { recursive: true })

try {
  // The runtime must stay outside the sandbox: Windows keeps a loaded native
  // DLL mapped in the process, so the sandbox could not be removed before exit.
  if (!ortInstalled(ROOT)) {
    console.log('re-cut worker: skipped (no ONNX Runtime in this checkout)')
    process.exit(0)
  }

  const samples = new Float32Array(16000 * 60 * 5)
  const writer = new WavWriter(join(dir, 'audio.wav'))
  for (let at = 0; at < samples.length; at += 16000) writer.write(samples.subarray(at, at + 16000))
  writer.close()

  let firstBroadcastMs = null
  let ticksWhileRecutting = 0
  let maxLagMs = 0
  let recutting = false
  const started = performance.now()
  const runtime = {
    root,
    models,
    cacheRoot: ROOT,
    settings: {},
    language: 'auto',
    state: { status: 'idle', dir: null, recutting: false, recutProgress: null },
    broadcast: message => {
      if (message.recutting && firstBroadcastMs === null) {
        firstBroadcastMs = Math.round(performance.now() - started)
      }
      if (typeof message.recutting === 'boolean') recutting = message.recutting
    },
  }
  let last = performance.now()
  const timer = setInterval(() => {
    const now = performance.now()
    maxLagMs = Math.max(maxLagMs, now - last - 50)
    last = now
    if (recutting) ticksWhileRecutting += 1
  }, 50)

  try {
    await assert.rejects(() => createRecut(runtime).run(dir), /the re-cut produced no captions/)
  } finally {
    clearInterval(timer)
  }

  assert.notEqual(firstBroadcastMs, null, 'the job reports that it started')
  assert.ok(firstBroadcastMs < 500, `the first status was immediate (${firstBroadcastMs}ms)`)
  assert.ok(ticksWhileRecutting >= 2, `the event loop kept running while re-cutting (${ticksWhileRecutting} ticks)`)
  assert.ok(maxLagMs < 500, `the event loop did not stall (worst lag ${Math.round(maxLagMs)}ms)`)
  assert.equal(runtime.state.recutting, false, 'the busy flag is cleared on failure')
  assert.equal(runtime.state.recutProgress, null, 'the progress is cleared on failure')
  assert.equal(existsSync(join(dir, 'recut')), false, 'a failed re-cut writes no result')
  assert.equal(existsSync(join(dir, 'recut.tmp')), false, 'a failed re-cut removes its temporary directory')

  console.log(`re-cut worker: responsive for ${ticksWhileRecutting} ticks, worst lag ${Math.round(maxLagMs)}ms`)
} finally {
  rmSync(sandbox, { recursive: true, force: true })
}
