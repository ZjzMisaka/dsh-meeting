/** Availability rules for the accuracy-first speaker pipeline (no models loaded). */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCapabilities } from '../engine/capability-cache.js'
import { diarizationAvailable, PRECISE_DIARIZATION_FILES } from '../engine/lib/diarize-model.js'
import { downloadProblem } from '../engine/lib/download.js'
import { modelStatus } from '../engine/lib/models.js'
import { ORT_VERSION, recutSupported } from '../engine/lib/ort-runtime.js'

const root = mkdtempSync(join(tmpdir(), 'dsh-meeting-diarize-models-'))
try {
  const models = join(root, 'models')
  const cache = join(root, 'cache')
  mkdirSync(join(models, 'diarization'), { recursive: true })
  mkdirSync(cache, { recursive: true })

  // An old CAM++ download must not make the new pipeline look installed.
  writeFileSync(join(models, 'diarization', '3dspeaker_campplus.onnx'), '')
  assert.equal(diarizationAvailable(models), false)
  assert.equal(modelStatus(models).diarization, false)

  // Every community-1 artifact is required: two of three is still incomplete.
  const files = Object.values(PRECISE_DIARIZATION_FILES)
  for (const relative of files.slice(0, 2)) {
    mkdirSync(join(models, relative, '..'), { recursive: true })
    writeFileSync(join(models, relative), '{}')
  }
  assert.equal(diarizationAvailable(models), false)
  mkdirSync(join(models, files[2], '..'), { recursive: true })
  writeFileSync(join(models, files[2]), '{}')
  assert.equal(diarizationAvailable(models), true)
  assert.equal(modelStatus(models).diarization, true)

  // Files alone are not enough. The shared ONNX Runtime has to be installed
  // and supported on this platform before the page offers the feature.
  const beforeRuntime = createCapabilities(models, cache, 0).read()
  assert.equal(beforeRuntime.models.diarization, false)
  assert.equal(beforeRuntime.diarization, false)

  const ort = join(cache, 'ort', ORT_VERSION, 'node_modules', 'onnxruntime-node')
  mkdirSync(join(ort, 'bin', 'napi-v6', process.platform, process.arch), { recursive: true })
  writeFileSync(join(ort, 'package.json'), '{}')
  writeFileSync(join(ort, 'bin', 'napi-v6', process.platform, process.arch, 'onnxruntime_binding.node'), '')

  const afterRuntime = createCapabilities(models, cache, 0).read()
  assert.equal(afterRuntime.models.diarization, recutSupported())
  assert.equal(afterRuntime.diarization, recutSupported())

  // Every pinned artifact has an exact SHA-256 check. The same integrity gate
  // runs when a download completes and when an existing cache file is reused.
  const urls = JSON.parse(readFileSync(new URL('../engine/lib/model-urls.json', import.meta.url), 'utf8'))
  for (const key of Object.keys(PRECISE_DIARIZATION_FILES)) {
    assert.match(
      urls.diarization[key].url,
      /^https:\/\/huggingface\.co\/briox\/diarization-js-community-1\/resolve\/[0-9a-f]{40}\//,
    )
    assert.match(urls.diarization[key].sha256, /^[0-9a-f]{64}$/)
  }
  const sample = join(root, 'abc.bin')
  writeFileSync(sample, 'abc')
  assert.equal(
    downloadProblem(sample, 'abc.bin', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'),
    null,
  )
  assert.match(downloadProblem(sample, 'abc.bin', '0'.repeat(64)), /SHA-256/)

  console.log('diarization model availability: all artifacts and the supported ORT are required')
} finally {
  rmSync(root, { recursive: true, force: true })
}
