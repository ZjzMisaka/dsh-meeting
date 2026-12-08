/** Offline diarization on a worker thread so the HTTP server keeps answering. */
import { parentPort, workerData } from 'node:worker_threads'
import { join } from 'node:path'
import { readWav } from './wav.js'
import { setHostModules, loadPackage } from './deps.js'

const { models, wavPath, threshold, numClusters, hostModules } = workerData

setHostModules(hostModules)
const sherpa = loadPackage('sherpa-onnx-node')

const diarizer = new sherpa.OfflineSpeakerDiarization({
  segmentation: {
    pyannote: { model: join(models, 'diarization', 'sherpa-onnx-pyannote-segmentation-3-0', 'model.onnx') },
    numThreads: 2,
    debug: 0,
    provider: 'cpu',
  },
  embedding: {
    model: join(models, 'diarization', '3dspeaker_campplus.onnx'),
    numThreads: 2,
    debug: 0,
    provider: 'cpu',
  },
  clustering: { numClusters: numClusters > 0 ? numClusters : -1, threshold },
  minDurationOn: 0.3,
  minDurationOff: 0.5,
})

const { samples } = readWav(wavPath)
parentPort.postMessage({ type: 'started', seconds: samples.length / 16000 })

try {
  const turns = diarizer.process(samples)
  parentPort.postMessage({ type: 'done', turns })
} catch (error) {
  parentPort.postMessage({ type: 'error', message: String(error && error.message ? error.message : error) })
}
