/** Run a re-cut's CPU-heavy work on a worker thread so the HTTP server keeps answering. */
import { parentPort, workerData } from 'node:worker_threads'
import { setHostModules } from './deps.js'
import { loadOrt } from './ort-runtime.js'

const { models, cacheRoot, tracks, audioPath, language, pinLanguage, hostModules } = workerData

setHostModules(hostModules)

// onnxruntime must load before sherpa (which is pulled in by speechRegions);
// whichever bundles its own ONNX Runtime second can fail to bind in the process.
let lastPhase = ''
let lastPercent = -1
try {
  loadOrt(cacheRoot)
  const { runRecutCore } = await import('./recut-core.js')
  const result = await runRecutCore({
    models,
    cacheRoot,
    tracks,
    audioPath,
    language,
    pinLanguage,
    onProgress: (phase, fraction) => {
      const percent = Math.max(1, Math.min(99, Math.round(fraction * 100)))
      if (phase === lastPhase && percent === lastPercent) return
      lastPhase = phase
      lastPercent = percent
      parentPort.postMessage({ type: 'progress', phase, fraction })
    },
  })
  parentPort.postMessage({ type: 'done', result })
} catch (error) {
  parentPort.postMessage({
    type: 'error',
    message: String(error && error.message ? error.message : error),
    stack: error && error.stack ? String(error.stack) : undefined,
  })
}
