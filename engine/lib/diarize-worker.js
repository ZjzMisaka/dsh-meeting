/** Offline diarization on a worker thread so the HTTP server keeps answering. */
import { parentPort, workerData } from 'node:worker_threads'
import { setHostModules } from './deps.js'
import { runDiarization } from './diarize-core.js'

const { models, wavPath, captions, maxSpeakers, forceSpeakers, minShare, hostModules } = workerData

setHostModules(hostModules)

try {
  const result = runDiarization({
    models,
    wavPath,
    captions,
    maxSpeakers,
    forceSpeakers,
    minShare,
    onProgress: (done, total) => parentPort.postMessage({ type: 'progress', done, total }),
  })
  parentPort.postMessage({ type: 'done', ...result })
} catch (error) {
  parentPort.postMessage({ type: 'error', message: String(error && error.message ? error.message : error) })
}
