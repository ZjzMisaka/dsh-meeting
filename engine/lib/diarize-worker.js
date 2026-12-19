/** Offline diarization on a worker thread so the HTTP server keeps answering. */
import { parentPort, workerData } from 'node:worker_threads'
import { setHostModules } from './deps.js'
import { runPreciseDiarization } from './diarize-precise.js'

const { models, cacheRoot, wavPath, captions, requestedSpeakers, hostModules } = workerData

setHostModules(hostModules)

async function main() {
  try {
    const result = await runPreciseDiarization({
      models,
      cacheRoot,
      wavPath,
      captions,
      requestedSpeakers,
      onProgress: (done, total, stage) => parentPort.postMessage({ type: 'progress', done, total, stage }),
    })
    parentPort.postMessage({ type: 'done', ...result })
  } catch (error) {
    parentPort.postMessage({ type: 'error', message: String(error && error.message ? error.message : error) })
  }
}

void main()
